import * as THREE from 'three';
import { sampleAuthoredClipAtFrame } from '../../animator/KeyframeStore';
import type { AuthoredClip, PoseSnapshotMap } from '../../animator/types';
import type { BoneRoleMap } from '../../ai-anim/types';
import type { PoseScript, PoseScriptKey } from '../../ai-anim/types';
import { validatePoseScript } from '../../ai-anim/PoseScript';
import { normalizeSkillText } from './SkillRegistry';
import type { AnimSkill, AnimSkillBodyMask, AnimSkillCategory } from './types';

const POSE_GROUPS: Record<AnimSkillBodyMask, Array<keyof Omit<PoseScriptKey, 'frame'>>> = {
  full: ['hips', 'spine', 'head', 'arm_l', 'arm_r', 'leg_l', 'leg_r'],
  upper: ['spine', 'head', 'arm_l', 'arm_r'],
  lower: ['hips', 'leg_l', 'leg_r'],
  arm_r: ['arm_r'],
  arm_l: ['arm_l'],
};

export interface InferredSkillMetadata {
  category: AnimSkillCategory;
  bodyMask: AnimSkillBodyMask;
}

export function inferSkillMetadata(description: string): InferredSkillMetadata {
  const text = normalizeSkillText(description.replace(/[đĐ]/g, 'd'));
  const has = (pattern: RegExp) => pattern.test(text);

  let category: AnimSkillCategory = 'gesture';
  if (has(/\b(walk|walking|run|running|jog|jump|hop|crawl|locomotion|di bo|chay|nhay|bo)\b/)) {
    category = 'locomotion';
  } else if (has(/\b(punch|kick|slash|sword|attack|combat|block|dodge|strike|dam|chem|tan cong|ne don|chan)\b/)) {
    category = 'combat';
  } else if (has(/\b(fall|hit|hurt|stagger|impact|react|nga|trung don|choang)\b/)) {
    category = 'reaction';
  } else if (has(/\b(idle|stand|guard|breath|rest|dung yen|canh gac|tho nhe)\b/)) {
    category = 'idle';
  } else if (has(/\b(dance|celebrate|cheer|emote|nhay mua|an mung)\b/)) {
    category = 'emote';
  }

  let bodyMask: AnimSkillBodyMask = 'full';
  const armAction = has(/\b(wave|waving|greet|salute|point|clap|hand|arm|tay|vay|chao|chi tay|dap tay)\b/);
  const upperAction = has(/\b(head|nod|shake|bow|shrug|torso|upper body|cui chao|gat|lac|dau|nhun vai)\b/);
  if (upperAction) {
    bodyMask = 'upper';
  } else if (armAction) {
    bodyMask = has(/\b(left|trai|tay trai|arm l)\b/) && !has(/\b(right|phai|tay phai|arm r)\b/)
      ? 'arm_l'
      : 'arm_r';
  } else if (has(/\b(leg|legs|foot|feet|lower body|squat|kneel|chan|ngoi xuong)\b/)) {
    bodyMask = 'lower';
  }

  return { category, bodyMask };
}

export function filterPoseScriptByBodyMask(
  script: PoseScript,
  bodyMask: AnimSkillBodyMask
): PoseScript {
  const allowed = new Set<string>(POSE_GROUPS[bodyMask]);
  const keys = script.keys.map((key) => {
    const filtered: PoseScriptKey = { frame: key.frame };
    for (const group of POSE_GROUPS.full) {
      if (allowed.has(group) && key[group] !== undefined) {
        const poseGroup = structuredClone(key[group]);
        if (group === 'hips' && poseGroup) {
          const hips = poseGroup as NonNullable<PoseScriptKey['hips']>;
          hips.forward = 0;
          hips.side = 0;
        }
        Object.assign(filtered, { [group]: poseGroup });
      }
    }
    return filtered;
  });
  return { ...script, inPlace: true, keys };
}

export function buildPoseAnimSkill(params: {
  script: PoseScript;
  requestedName: string;
  category: AnimSkillCategory;
  bodyMask: AnimSkillBodyMask;
  existingIds: Iterable<string>;
}): AnimSkill {
  const baseSlug = normalizeSkillText(params.requestedName.replace(/[đĐ]/g, 'd'))
    .replace(/\s+/g, '.')
    .slice(0, 48) || 'generated';
  const taken = new Set(params.existingIds);
  const baseId = `ai.${baseSlug}`;
  let id = baseId;
  let suffix = 2;
  while (taken.has(id)) id = `${baseId}.${suffix++}`;

  const name = params.requestedName.trim().slice(0, 80) || params.script.name;
  const aliases = [...new Set([name, params.script.name, params.requestedName.trim()])]
    .filter((alias) => alias.length > 0);
  return {
    id,
    name,
    aliases,
    category: params.category,
    skeleton: 'humanoid',
    duration: params.script.lengthFrames / 30,
    loop: params.script.loop,
    bodyMask: params.bodyMask,
    source: {
      type: 'poses',
      keys: filterPoseScriptByBodyMask(params.script, params.bodyMask).keys,
    },
    blendIn: 0.12,
    blendOut: 0.12,
    rootMotion: false,
  };
}

/** Converts edits made in the existing keyframe timeline back into compact skill poses. */
export function authoredClipToPoseScript(params: {
  clip: AuthoredClip;
  skeleton: THREE.Skeleton;
  roleMap: BoneRoleMap;
  bindPose: PoseSnapshotMap;
  name: string;
  loop: boolean;
  keyCount: number;
}): PoseScript {
  const { clip, skeleton, roleMap, bindPose } = params;
  if (clip.lengthFrames < 12 || clip.lengthFrames > 300) {
    throw new Error('Timeline skill phải có độ dài từ 12 đến 300 frame.');
  }

  const bones = new Map<string, THREE.Bone>();
  const sourceBones = new Map(skeleton.bones.map((bone) => [bone.name, bone]));
  for (const source of skeleton.bones) {
    const clone = new THREE.Bone();
    clone.name = source.name;
    clone.position.copy(source.position);
    clone.quaternion.copy(source.quaternion);
    clone.scale.copy(source.scale);
    const bind = bindPose[source.name];
    if (bind) {
      clone.quaternion.set(...bind.q).normalize();
      if (bind.p) clone.position.set(...bind.p);
    }
    bones.set(clone.name, clone);
  }
  for (const source of skeleton.bones) {
    const clone = bones.get(source.name)!;
    const parent = source.parent && sourceBones.has(source.parent.name)
      ? bones.get(source.parent.name)
      : undefined;
    parent?.add(clone);
  }

  const roots = [...bones.values()].filter((bone) => !bone.parent || !bones.has(bone.parent.name));
  const updateWorld = () => roots.forEach((root) => root.updateMatrixWorld(true));
  const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
  const degrees = (value: number) => THREE.MathUtils.radToDeg(value);
  const zeroEuler = () => ({ pitch: 0, yaw: 0, roll: 0 });

  const deltaEuler = (name: string | null) => {
    if (!name) return zeroEuler();
    const bone = bones.get(name);
    const bind = bindPose[name];
    if (!bone || !bind) return zeroEuler();
    const bindQ = new THREE.Quaternion(...bind.q).normalize();
    const delta = bindQ.clone().invert().multiply(bone.quaternion).normalize();
    const euler = new THREE.Euler().setFromQuaternion(delta, 'YXZ');
    return { pitch: degrees(euler.x), yaw: degrees(euler.y), roll: degrees(euler.z) };
  };
  const direction = (name: string | null): [number, number, number] => {
    const bone = name ? bones.get(name) : undefined;
    if (!bone) return [0, -1, 0];
    const child = bone.children.find((candidate) => (candidate as THREE.Bone).isBone) as THREE.Bone | undefined;
    const start = bone.getWorldPosition(new THREE.Vector3());
    const end = child?.getWorldPosition(new THREE.Vector3());
    const vector = end ? end.sub(start) : new THREE.Vector3();
    if (vector.lengthSq() < 1e-8) {
      const worldQ = bone.getWorldQuaternion(new THREE.Quaternion());
      vector.set(0, -1, 0).applyQuaternion(worldQ);
    }
    vector.normalize();
    return [vector.x, vector.y, vector.z];
  };

  const allFrames = new Set<number>([0, clip.lengthFrames]);
  for (const channel of Object.values(clip.bones)) {
    channel.rot.forEach((key) => allFrames.add(Math.round(key.frame)));
    channel.pos?.forEach((key) => allFrames.add(Math.round(key.frame)));
  }
  let candidateFrames = [...allFrames]
    .map((frame) => clamp(frame, 0, clip.lengthFrames))
    .sort((a, b) => a - b);
  const targetCount = Math.max(3, Math.min(6, Math.round(params.keyCount)));
  if (candidateFrames.length < targetCount) {
    candidateFrames = [...new Set([
      ...candidateFrames,
      ...Array.from({ length: targetCount }, (_, index) =>
        Math.round((index * clip.lengthFrames) / (targetCount - 1))
      ),
    ])].sort((a, b) => a - b);
  }
  if (candidateFrames.length > targetCount) {
    candidateFrames = Array.from({ length: targetCount }, (_, index) =>
      candidateFrames[Math.round((index * (candidateFrames.length - 1)) / (targetCount - 1))]
    );
  }

  const keys: PoseScriptKey[] = candidateFrames.map((frame) => {
    const snapshot = sampleAuthoredClipAtFrame(clip, frame);
    for (const [name, bone] of bones) {
      const pose = snapshot[name] ?? bindPose[name];
      if (!pose) continue;
      bone.quaternion.set(...pose.q).normalize();
      const bind = bindPose[name];
      const source = sourceBones.get(name);
      if (pose.p) bone.position.set(...pose.p);
      else if (bind?.p) bone.position.set(...bind.p);
      else if (source) bone.position.copy(source.position);
    }
    updateWorld();

    const key: PoseScriptKey = { frame };
    if (roleMap.hips) {
      const hipsBone = bones.get(roleMap.hips);
      const bind = bindPose[roleMap.hips];
      const delta = deltaEuler(roleMap.hips);
      const pose = snapshot[roleMap.hips] ?? bind;
      const baseY = bind?.p?.[1] ?? hipsBone?.position.y ?? 0;
      key.hips = {
        height: clamp((pose?.p?.[1] ?? baseY) - baseY, -0.5, 0.2),
        forward: 0,
        side: 0,
        pitch: clamp(delta.pitch, -45, 45),
        yaw: clamp(delta.yaw, -90, 90),
        roll: clamp(delta.roll, -30, 30),
      };
    }

    const spineNames = [...roleMap.spine, ...(roleMap.chest ? [roleMap.chest] : [])];
    if (spineNames.length > 0) {
      const deltas = spineNames.map((name) => deltaEuler(name));
      key.spine = {
        pitch: clamp(deltas.reduce((sum, item) => sum + item.pitch, 0), -60, 60),
        yaw: clamp(deltas.reduce((sum, item) => sum + item.yaw, 0), -60, 60),
        roll: clamp(deltas.reduce((sum, item) => sum + item.roll, 0), -40, 40),
      };
    }

    if (roleMap.head) {
      const head = deltaEuler(roleMap.head);
      const neck = deltaEuler(roleMap.neck);
      const hasNeck = Boolean(roleMap.neck && bones.has(roleMap.neck));
      const scale = (field: 'pitch' | 'yaw' | 'roll') =>
        hasNeck ? (head[field] / 0.7 + neck[field] / 0.3) / 2 : head[field];
      key.head = {
        pitch: clamp(scale('pitch'), -45, 45),
        yaw: clamp(scale('yaw'), -80, 80),
        roll: clamp(scale('roll'), -30, 30),
      };
    }

    const makeLimb = (upper: string | null, lower: string | null) => ({
      upper: direction(upper),
      lower: direction(lower),
    });
    key.arm_l = makeLimb(roleMap.upperarm_l, roleMap.forearm_l);
    key.arm_r = makeLimb(roleMap.upperarm_r, roleMap.forearm_r);
    key.leg_l = makeLimb(roleMap.thigh_l, roleMap.shin_l);
    key.leg_r = makeLimb(roleMap.thigh_r, roleMap.shin_r);
    return key;
  });

  const result = validatePoseScript({
    version: 1,
    name: params.name,
    lengthFrames: clip.lengthFrames,
    loop: params.loop,
    inPlace: true,
    keys,
  });
  if (!result.valid || !result.value) {
    throw new Error(result.errors.join(' ') || 'Không thể chuyển timeline thành pose skill.');
  }
  return result.value;
}

