import * as THREE from 'three';
import { normalizeClipName } from '../../combat/combatMath';
import { makeLoopMatch, sampleAuthoredClipAtFrame, slerpQuatTuple, isRootTranslatableBone } from '../../animator/KeyframeStore';
import type { AuthoredClip, PoseSnapshotMap, PoseMapEntry } from '../../animator/types';
import { thinAuthoredClipKeys, type SequencedSegmentSpan } from '../../ai-anim/ClipSequencer';
import { threeClipToAuthoredClip } from '../../ai-anim/EditPlan';
import { validatePoseScript } from '../../ai-anim/PoseScript';
import { solvePoseScriptToAuthoredClip } from '../../ai-anim/PoseSolver';
import type { BoneRoleMap, PoseScript } from '../../ai-anim/types';
import { SkillRegistry } from './SkillRegistry';
import type { AnimSkill, AnimSkillBodyMask } from './types';
import type { AnimSkillPlan, AnimSkillPlanItem } from './SkillPlan';

interface CompiledPlanItem {
  item: AnimSkillPlanItem;
  skill: AnimSkill;
  clip: AuthoredClip;
  bones: Set<string>;
}

export interface BakeSkillPlanResult {
  clip: AuthoredClip | null;
  spans: SequencedSegmentSpan[];
  warnings: string[];
}

export function bakeAnimSkillPlan(params: {
  plan: AnimSkillPlan;
  registry: SkillRegistry;
  libraryClips: THREE.AnimationClip[];
  bindPose: PoseSnapshotMap;
  skeleton: THREE.Skeleton | null;
  roleMap: BoneRoleMap | null;
  name?: string;
}): BakeSkillPlanResult {
  const warnings: string[] = [];
  const compiled: Array<CompiledPlanItem & { layer: 'base' | 'overlay' }> = [];
  const sourceItems = params.plan.tracks.flatMap((track) =>
    track.items.map((item) => ({ item, layer: track.layer }))
  );

  for (const { item, layer } of sourceItems) {
    const skill = params.registry.findById(item.skill);
    if (!skill) {
      warnings.push(`Đã bỏ skill không còn trong catalog: ${item.skill}.`);
      continue;
    }
    try {
      const clip = buildSkillClip(skill, params);
      const bones = resolveBodyMaskBones(skill.bodyMask, params.skeleton, params.roleMap, params.bindPose);
      if (bones.size === 0) {
        warnings.push(`Không tìm thấy xương phù hợp cho skill "${skill.name}" (${skill.bodyMask}).`);
        continue;
      }
      compiled.push({ item, skill, clip, bones, layer });
    } catch (error) {
      warnings.push(error instanceof Error ? error.message : `Không dựng được skill "${skill.name}".`);
    }
  }

  const baseItems = compiled.filter((entry) => entry.layer === 'base');
  if (baseItems.length === 0) return { clip: null, spans: [], warnings };

  const totalFrames = Math.max(
    1,
    Math.min(600, Math.ceil(Math.max(...compiled.map((entry) => entry.item.start + entry.item.duration)) * 30))
  );
  const spans = compiled
    .map(({ item, skill, layer }) => ({
      clip: skill.name,
      startFrame: Math.round(item.start * 30),
      endFrame: Math.min(totalFrames, Math.ceil((item.start + item.duration) * 30)),
      blendFrames: Math.round(Math.min(skill.blendIn, skill.blendOut) * 30),
      layer,
    }))
    .sort((a, b) => a.startFrame - b.startFrame);

  const bones: AuthoredClip['bones'] = {};
  for (const boneName of Object.keys(params.bindPose)) {
    bones[boneName] = { rot: [], ...(isRootTranslatableBone(boneName) ? { pos: [] } : {}) };
  }

  for (let frame = 0; frame <= totalFrames; frame++) {
    const timeSec = frame / 30;
    const baseItems = compiled.filter((entry) => entry.layer === 'base');
    const pose = sampleBaseLayer(baseItems, timeSec, params.bindPose);

    for (const entry of compiled) {
      if (entry.layer !== 'overlay') continue;
      const elapsed = timeSec - entry.item.start;
      if (elapsed < -1e-5 || elapsed > entry.item.duration + 1e-5) continue;
      const weight = itemWeight(entry, timeSec);
      if (weight <= 1e-4) continue;
      const overlayPose = sampleItem(entry, timeSec);
      for (const boneName of entry.bones) {
        const overlay = overlayPose[boneName];
        if (!overlay) continue;
        const current = pose[boneName] ?? params.bindPose[boneName] ?? identityPose();
        pose[boneName] = blendPoseEntry(current, overlay, weight);
      }
    }

    for (const [boneName, entry] of Object.entries(pose)) {
      if (!bones[boneName]) {
        bones[boneName] = { rot: [], ...(isRootTranslatableBone(boneName) ? { pos: [] } : {}) };
      }
      bones[boneName].rot.push({ frame, q: entry.q });
      if (entry.p && bones[boneName].pos) bones[boneName].pos!.push({ frame, v: entry.p });
    }
  }

  let clip: AuthoredClip = {
    name: normalizeClipName(params.name ?? 'AI_Skill_Plan') || 'AI_Skill_Plan',
    fps: 30,
    lengthFrames: totalFrames,
    interpolation: 'linear',
    bones,
  };
  if (params.plan.loop) clip = makeLoopMatch(clip);
  clip = thinAuthoredClipKeys(clip, 0.45);
  return { clip, spans, warnings };
}

function buildSkillClip(
  skill: AnimSkill,
  params: {
    libraryClips: THREE.AnimationClip[];
    bindPose: PoseSnapshotMap;
    skeleton: THREE.Skeleton | null;
    roleMap: BoneRoleMap | null;
  }
): AuthoredClip {
  const sourceDefinition = skill.source;
  if (sourceDefinition.type === 'clip') {
    const source = params.libraryClips.find(
      (candidate) => normalizeClipName(candidate.name) === normalizeClipName(sourceDefinition.clipId)
    );
    if (!source) throw new Error(`Không tìm thấy clip "${sourceDefinition.clipId}" của skill "${skill.name}".`);
    const clip = threeClipToAuthoredClip(source, params.bindPose);
    return skill.rootMotion ? clip : stripRootMotion(clip, skill, params.roleMap);
  }

  if (!params.skeleton || !params.roleMap) {
    throw new Error(`Skill "${skill.name}" cần skeleton humanoid để dựng pose.`);
  }
  const lengthFrames = Math.max(12, Math.min(600, Math.round(skill.duration * 30)));
  const keys = sourceDefinition.keys
    .filter((key) => key.frame <= lengthFrames)
    .map((key) => structuredClone(key));
  if (keys.length === 0) throw new Error(`Skill "${skill.name}" không có pose key hợp lệ.`);
  if (keys[0].frame !== 0) keys.unshift({ ...structuredClone(keys[0]), frame: 0 });
  if (keys[keys.length - 1].frame < lengthFrames) {
    keys.push({ ...structuredClone(keys[keys.length - 1]), frame: lengthFrames });
  }

  const checked = validatePoseScript({
    version: 1,
    name: skill.id,
    lengthFrames,
    loop: skill.loop,
    inPlace: !skill.rootMotion,
    keys,
  });
  if (!checked.valid || !checked.value) {
    throw new Error(`Pose của skill "${skill.name}" không hợp lệ: ${checked.errors.join(' ')}`);
  }
  const solved = solvePoseScriptToAuthoredClip({
    script: checked.value,
    skeleton: params.skeleton,
    roleMap: params.roleMap,
    bindPose: params.bindPose,
  });
  return skill.rootMotion ? solved.clip : stripRootMotion(solved.clip, skill, params.roleMap);
}

function stripRootMotion(clip: AuthoredClip, skill: AnimSkill, roleMap: BoneRoleMap | null): AuthoredClip {
  const result = structuredClone(clip);
  const hipsName = roleMap?.hips;
  for (const [boneName, channel] of Object.entries(result.bones)) {
    if (!channel.pos?.length) continue;
    if (/^root$/i.test(boneName) && boneName !== hipsName) {
      const first = channel.pos[0].v;
      channel.pos = channel.pos.map((key) => ({ ...key, v: [...first] as [number, number, number] }));
    } else if (skill.category === 'locomotion' && boneName === hipsName) {
      const first = channel.pos[0].v;
      channel.pos = channel.pos.map((key) => ({
        ...key,
        v: [first[0], key.v[1], first[2]],
      }));
    }
  }
  return result;
}

function resolveBodyMaskBones(
  mask: AnimSkillBodyMask,
  skeleton: THREE.Skeleton | null,
  roleMap: BoneRoleMap | null,
  bindPose: PoseSnapshotMap
): Set<string> {
  if (mask === 'full') return new Set(Object.keys(bindPose));
  if (!skeleton || !roleMap) return new Set();

  let roots: Array<string | null>;
  switch (mask) {
    case 'arm_r':
      roots = [roleMap.shoulder_r, roleMap.upperarm_r, roleMap.forearm_r, roleMap.hand_r];
      break;
    case 'arm_l':
      roots = [roleMap.shoulder_l, roleMap.upperarm_l, roleMap.forearm_l, roleMap.hand_l];
      break;
    case 'upper':
      roots = [
        ...roleMap.spine,
        roleMap.chest,
        roleMap.neck,
        roleMap.head,
        roleMap.shoulder_l,
        roleMap.upperarm_l,
        roleMap.forearm_l,
        roleMap.hand_l,
        roleMap.shoulder_r,
        roleMap.upperarm_r,
        roleMap.forearm_r,
        roleMap.hand_r,
      ];
      break;
    case 'lower':
      roots = [roleMap.hips, roleMap.thigh_l, roleMap.shin_l, roleMap.foot_l, roleMap.thigh_r, roleMap.shin_r, roleMap.foot_r];
      break;
  }

  const rootNames = new Set(roots.filter((name): name is string => Boolean(name)));
  const included = new Set<string>();
  for (const bone of skeleton.bones) {
    let parent: THREE.Object3D | null = bone;
    while (parent) {
      if (rootNames.has(parent.name)) {
        included.add(bone.name);
        break;
      }
      parent = parent.parent;
    }
  }
  return included;
}

function sampleItem(entry: CompiledPlanItem, timeSec: number): PoseSnapshotMap {
  const elapsed = Math.max(0, Math.min(entry.item.duration, timeSec - entry.item.start));
  let sourceFrame: number;
  if (entry.skill.loop && entry.clip.lengthFrames > 0) {
    sourceFrame = (elapsed * 30) % entry.clip.lengthFrames;
  } else {
    sourceFrame = (elapsed / Math.max(1e-5, entry.item.duration)) * entry.clip.lengthFrames;
  }
  return sampleAuthoredClipAtFrame(entry.clip, sourceFrame);
}

function itemWeight(entry: CompiledPlanItem, timeSec: number): number {
  const elapsed = Math.max(0, timeSec - entry.item.start);
  const remaining = Math.max(0, entry.item.start + entry.item.duration - timeSec);
  const inWeight = entry.skill.blendIn <= 0 ? 1 : Math.min(1, elapsed / entry.skill.blendIn);
  const outWeight = entry.skill.blendOut <= 0 ? 1 : Math.min(1, remaining / entry.skill.blendOut);
  return Math.max(0, Math.min(1, inWeight, outWeight));
}

function sampleBaseLayer(
  entries: CompiledPlanItem[],
  timeSec: number,
  bindPose: PoseSnapshotMap
): PoseSnapshotMap {
  const sorted = [...entries].sort((a, b) => a.item.start - b.item.start);
  if (sorted.length === 0) return structuredClone(bindPose);

  for (let index = 0; index < sorted.length - 1; index++) {
    const previous = sorted[index];
    const next = sorted[index + 1];
    const transitionSec = Math.min(
      previous.skill.blendOut,
      next.skill.blendIn,
      previous.item.duration * 0.45,
      next.item.duration * 0.45
    );
    if (transitionSec <= 1e-4) continue;
    const boundary = next.item.start;
    const transitionStart = boundary - transitionSec * 0.5;
    const transitionEnd = boundary + transitionSec * 0.5;
    if (timeSec < transitionStart || timeSec > transitionEnd) continue;

    const alpha = Math.max(0, Math.min(1, (timeSec - transitionStart) / transitionSec));
    return blendWeightedPoses(bindPose, [
      { pose: sampleItem(previous, timeSec), weight: 1 - alpha },
      { pose: sampleItem(next, timeSec), weight: alpha },
    ]);
  }

  if (timeSec < sorted[0].item.start) {
    const first = sorted[0];
    const elapsed = timeSec - first.item.start;
    if (elapsed >= -first.skill.blendIn && first.skill.blendIn > 0) {
      const weight = Math.max(0, Math.min(1, 1 + elapsed / first.skill.blendIn));
      return blendWeightedPoses(bindPose, [{ pose: sampleItem(first, timeSec), weight }]);
    }
    return structuredClone(bindPose);
  }

  let selected = sorted[0];
  for (const entry of sorted) {
    if (timeSec >= entry.item.start) selected = entry;
    else break;
  }
  return sampleItem(selected, timeSec);
}

function blendWeightedPoses(
  bindPose: PoseSnapshotMap,
  entries: Array<{ pose: PoseSnapshotMap; weight: number }>
): PoseSnapshotMap {
  const totalWeight = entries.reduce((sum, entry) => sum + entry.weight, 0);
  const scale = totalWeight > 1 ? 1 / totalWeight : 1;
  const bindWeight = Math.max(0, 1 - totalWeight * scale);
  const names = new Set([
    ...Object.keys(bindPose),
    ...entries.flatMap((entry) => Object.keys(entry.pose)),
  ]);
  const result: PoseSnapshotMap = {};

  for (const name of names) {
    const base = bindPose[name] ?? identityPose();
    let current = { q: [...base.q] as PoseMapEntry['q'], ...(base.p ? { p: [...base.p] as PoseMapEntry['p'] } : {}) };
    let accumulated = bindWeight;
    for (const entry of entries) {
      const source = entry.pose[name];
      if (!source) continue;
      const weight = entry.weight * scale;
      const nextTotal = accumulated + weight;
      const alpha = nextTotal > 1e-8 ? weight / nextTotal : 0;
      current = blendPoseEntry(current, source, alpha);
      accumulated = nextTotal;
    }
    result[name] = current;
  }
  return result;
}

function blendPoseEntry(a: PoseMapEntry, b: PoseMapEntry, alpha: number): PoseMapEntry {
  const t = Math.max(0, Math.min(1, alpha));
  const q = slerpQuatTuple(a.q, b.q, t);
  if (a.p && b.p) {
    return {
      q,
      p: [
        a.p[0] + (b.p[0] - a.p[0]) * t,
        a.p[1] + (b.p[1] - a.p[1]) * t,
        a.p[2] + (b.p[2] - a.p[2]) * t,
      ],
    };
  }
  if (b.p && t >= 0.5) return { q, p: [...b.p] };
  return { q, ...(a.p ? { p: [...a.p] } : {}) };
}

function identityPose(): PoseMapEntry {
  return { q: [0, 0, 0, 1] };
}

