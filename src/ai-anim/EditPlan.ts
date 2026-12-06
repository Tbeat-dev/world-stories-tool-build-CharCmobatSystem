import * as THREE from 'three';
import { normalizeClipName } from '../combat/combatMath';
import {
  isRootTranslatableBone,
  makeLoopMatch,
  mirrorPoseSnapshot,
  sampleAuthoredClipAtFrame,
  setBonePosKey,
  setBoneRotKey,
} from '../animator/KeyframeStore';
import type { AuthoredClip, PoseSnapshotMap } from '../animator/types';
import type { ValidationOutcome } from './AiRequestPipeline';
import { sampleThreeClipPoseAtTime, thinAuthoredClipKeys } from './ClipSequencer';
import { computeAimBoneLocalQuat } from './PoseSolver';
import type { BoneRoleMap, EditOp, EditPlan } from './types';

export const EDIT_PLAN_JSON_SCHEMA = {
  type: 'object',
  properties: {
    version: { type: 'integer' },
    ops: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          op: { type: 'string' },
          from: { type: 'number' },
          to: { type: 'number' },
          factor: { type: 'number' },
          group: { type: 'string' },
          frame: { type: 'integer' },
          role: { type: 'string' },
          dir: { type: 'array', items: { type: 'number' } },
          frames: { type: 'integer' },
          strength: { type: 'number' },
          mode: { type: 'string' },
        },
        required: ['op'],
      },
    },
  },
  required: ['version', 'ops'],
};

const KNOWN_OPS = new Set([
  'time_scale',
  'amplitude',
  'offset_pose',
  'anticipation',
  'hold',
  'ease',
  'trim',
  'make_loop',
  'mirror',
]);

const KNOWN_GROUPS = new Set(['arm_r', 'arm_l', 'legs', 'spine', 'head', 'all']);

export function validateEditPlan(raw: unknown, clipLengthFrames: number): ValidationOutcome<EditPlan> {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object') {
    return { valid: false, value: null, errors: ['EditPlan phải là đối tượng JSON.'] };
  }
  const obj = raw as Partial<EditPlan>;
  if (obj.version !== 1) errors.push('EditPlan.version phải bằng 1.');
  if (!Array.isArray(obj.ops) || obj.ops.length === 0) {
    errors.push('Danh sách thao tác (ops) không được rỗng.');
  }
  if (errors.length > 0) return { valid: false, value: null, errors };

  const clipDur = Math.max(1 / 30, clipLengthFrames / 30);
  const cleanOps: EditOp[] = [];

  for (let i = 0; i < obj.ops!.length; i++) {
    const rawOp = obj.ops![i] as unknown as Record<string, unknown>;
    const opName = String(rawOp?.op ?? '');
    if (!KNOWN_OPS.has(opName)) {
      errors.push(`Thao tác #${i + 1}: không hỗ trợ op "${opName}".`);
      continue;
    }

    if (opName === 'time_scale') {
      const from = Number(rawOp.from ?? 0);
      const to = Number(rawOp.to ?? clipDur);
      const factor = Number(rawOp.factor);
      if (![from, to, factor].every(Number.isFinite) || from < 0 || from >= to || to > clipDur + 0.05) {
        errors.push(`time_scale #${i + 1}: khoảng thời gian [${from}, ${to}] không hợp lệ.`);
      } else if (factor < 0.5 || factor > 2) {
        errors.push(`time_scale #${i + 1}: factor (${factor}) phải trong [0.5, 2.0].`);
      } else {
        cleanOps.push({ op: 'time_scale', from, to: Math.min(clipDur, to), factor });
      }
    } else if (opName === 'amplitude') {
      const group = String(rawOp.group ?? 'all');
      const factor = Number(rawOp.factor);
      if (!KNOWN_GROUPS.has(group)) {
        errors.push(`amplitude #${i + 1}: group "${group}" không hợp lệ.`);
      } else if (!Number.isFinite(factor) || factor < 0.3 || factor > 2) {
        errors.push(`amplitude #${i + 1}: factor (${factor}) phải trong [0.3, 2.0].`);
      } else {
        cleanOps.push({
          op: 'amplitude',
          group: group as Extract<EditOp, { op: 'amplitude' }>['group'],
          factor,
        });
      }
    } else if (opName === 'offset_pose') {
      const frame = Math.round(Number(rawOp.frame));
      const role = String(rawOp.role ?? '');
      const dir = rawOp.dir;
      if (!Number.isFinite(frame) || frame < 0 || frame > clipLengthFrames) {
        errors.push(`offset_pose #${i + 1}: frame ${frame} nằm ngoài [0, ${clipLengthFrames}].`);
      } else if (!role) {
        errors.push(`offset_pose #${i + 1}: thiếu role.`);
      } else if (
        !Array.isArray(dir) ||
        dir.length !== 3 ||
        !dir.every((n) => typeof n === 'number' && Number.isFinite(n)) ||
        Math.hypot(dir[0], dir[1], dir[2]) < 1e-4
      ) {
        errors.push(`offset_pose #${i + 1}: vector hướng dir không hợp lệ.`);
      } else {
        const len = Math.hypot(dir[0], dir[1], dir[2]);
        cleanOps.push({
          op: 'offset_pose',
          frame,
          role,
          dir: [dir[0] / len, dir[1] / len, dir[2] / len],
        });
      }
    } else if (opName === 'anticipation') {
      const frames = Math.round(Number(rawOp.frames ?? 5));
      const strength = Number(rawOp.strength ?? 0.6);
      if (!Number.isFinite(frames) || frames < 2 || frames > 10) {
        errors.push(`anticipation #${i + 1}: frames (${frames}) phải trong [2, 10].`);
      } else if (!Number.isFinite(strength) || strength < 0 || strength > 1) {
        errors.push(`anticipation #${i + 1}: strength (${strength}) phải trong [0, 1].`);
      } else {
        cleanOps.push({ op: 'anticipation', frames, strength });
      }
    } else if (opName === 'hold') {
      const frame = Math.round(Number(rawOp.frame));
      const frames = Math.round(Number(rawOp.frames ?? 3));
      if (!Number.isFinite(frame) || frame < 0 || frame > clipLengthFrames) {
        errors.push(`hold #${i + 1}: frame ${frame} nằm ngoài clip.`);
      } else if (!Number.isFinite(frames) || frames < 1 || frames > 8) {
        errors.push(`hold #${i + 1}: số frame giữ (${frames}) phải trong [1, 8].`);
      } else {
        cleanOps.push({ op: 'hold', frame, frames });
      }
    } else if (opName === 'ease') {
      const from = Number(rawOp.from ?? 0);
      const to = Number(rawOp.to ?? clipDur);
      const mode = String(rawOp.mode ?? 'inout');
      if (![from, to].every(Number.isFinite) || from < 0 || from >= to || to > clipDur + 0.05) {
        errors.push(`ease #${i + 1}: khoảng thời gian [${from}, ${to}] không hợp lệ.`);
      } else if (!['in', 'out', 'inout'].includes(mode)) {
        errors.push(`ease #${i + 1}: mode "${mode}" phải là in/out/inout.`);
      } else {
        cleanOps.push({
          op: 'ease',
          from,
          to: Math.min(clipDur, to),
          mode: mode as 'in' | 'out' | 'inout',
        });
      }
    } else if (opName === 'trim') {
      const from = Number(rawOp.from ?? 0);
      const to = Number(rawOp.to ?? clipDur);
      if (![from, to].every(Number.isFinite) || from < 0 || from >= to || to > clipDur + 0.05) {
        errors.push(`trim #${i + 1}: khoảng cắt [${from}, ${to}] không hợp lệ.`);
      } else {
        cleanOps.push({ op: 'trim', from, to: Math.min(clipDur, to) });
      }
    } else if (opName === 'make_loop') {
      cleanOps.push({ op: 'make_loop' });
    } else if (opName === 'mirror') {
      cleanOps.push({ op: 'mirror' });
    }
  }

  if (errors.length > 0) return { valid: false, value: null, errors };
  return { valid: true, value: { version: 1, ops: cleanOps }, errors: [] };
}

export function describeEditOp(op: EditOp): string {
  switch (op.op) {
    case 'time_scale':
      return `Đổi tốc độ đoạn ${op.from.toFixed(2)}s–${op.to.toFixed(2)}s (×${op.factor.toFixed(2)})`;
    case 'amplitude':
      return `Chỉnh biên độ nhóm "${op.group}" ×${op.factor.toFixed(2)}`;
    case 'offset_pose':
      return `Chỉnh hướng "${op.role}" tại Frame ${op.frame}`;
    case 'anticipation':
      return `Thêm đà chuẩn bị trước khi ra đòn (${op.frames} frame, lực ${(op.strength * 100).toFixed(0)}%)`;
    case 'hold':
      return `Giữ pose (hit-pause) ${op.frames} frame tại Frame ${op.frame}`;
    case 'ease':
      return `Làm mượt chuyển động (${op.mode}) đoạn ${op.from.toFixed(2)}s–${op.to.toFixed(2)}s`;
    case 'trim':
      return `Cắt clip giữ đoạn ${op.from.toFixed(2)}s–${op.to.toFixed(2)}s`;
    case 'make_loop':
      return 'Khớp Frame cuối bằng Frame 0 để lặp mượt';
    case 'mirror':
      return 'Đảo gương toàn bộ chuyển động Trái ↔ Phải';
  }
}

/**
 * Convert an existing library THREE.AnimationClip into an editable AuthoredClip copy.
 */
export function threeClipToAuthoredClip(
  threeClip: THREE.AnimationClip,
  bindPose: PoseSnapshotMap
): AuthoredClip {
  const fps = 30;
  const totalFrames = Math.max(1, Math.min(600, Math.round(threeClip.duration * fps)));
  const bones: AuthoredClip['bones'] = {};
  for (const bn of Object.keys(bindPose)) {
    bones[bn] = {
      rot: [],
      ...(isRootTranslatableBone(bn) ? { pos: [] } : {}),
    };
  }

  for (let f = 0; f <= totalFrames; f++) {
    const pose = sampleThreeClipPoseAtTime(threeClip, f / fps, bindPose);
    for (const [bn, entry] of Object.entries(pose)) {
      if (!bones[bn]) {
        bones[bn] = { rot: [], ...(isRootTranslatableBone(bn) ? { pos: [] } : {}) };
      }
      bones[bn].rot.push({ frame: f, q: entry.q });
      if (entry.p && bones[bn].pos) {
        bones[bn].pos!.push({ frame: f, v: entry.p });
      }
    }
  }

  return thinAuthoredClipKeys(
    {
      name: normalizeClipName(threeClip.name) || 'Editable_Copy',
      fps: 30,
      lengthFrames: totalFrames,
      interpolation: 'linear',
      bones,
    },
    0.4
  );
}

export function isClipLooped(clip: AuthoredClip): boolean {
  const p0 = sampleAuthoredClipAtFrame(clip, 0);
  const pEnd = sampleAuthoredClipAtFrame(clip, clip.lengthFrames);
  for (const [bn, e0] of Object.entries(p0)) {
    const ee = pEnd[bn];
    if (!ee) continue;
    const dot = Math.abs(
      e0.q[0] * ee.q[0] + e0.q[1] * ee.q[1] + e0.q[2] * ee.q[2] + e0.q[3] * ee.q[3]
    );
    if (dot < 0.995) return false;
  }
  return true;
}

function scaleQuatDeviation(
  baseQ: [number, number, number, number],
  targetQ: [number, number, number, number],
  factor: number
): [number, number, number, number] {
  const qa = new THREE.Quaternion(baseQ[0], baseQ[1], baseQ[2], baseQ[3]).normalize();
  const qb = new THREE.Quaternion(targetQ[0], targetQ[1], targetQ[2], targetQ[3]).normalize();
  const delta = qa.clone().invert().multiply(qb);
  if (delta.w < 0) {
    delta.set(-delta.x, -delta.y, -delta.z, -delta.w);
  }
  const angle = 2 * Math.acos(Math.max(-1, Math.min(1, delta.w)));
  if (angle < 1e-5) return [...targetQ];

  const sinHalf = Math.sqrt(Math.max(1e-8, 1 - delta.w * delta.w));
  const axis = new THREE.Vector3(delta.x / sinHalf, delta.y / sinHalf, delta.z / sinHalf).normalize();
  const scaledAngle = Math.min(THREE.MathUtils.degToRad(175), angle * factor);
  const scaledDelta = new THREE.Quaternion().setFromAxisAngle(axis, scaledAngle);
  const res = qa.multiply(scaledDelta).normalize();
  return [res.x, res.y, res.z, res.w];
}

function matchesBoneGroup(boneName: string, group: string): boolean {
  const l = boneName.toLowerCase();
  if (group === 'all') return true;
  if (group === 'arm_r') return /(shoulder|arm|forearm|hand).*(_r|\.r|right)/i.test(l);
  if (group === 'arm_l') return /(shoulder|arm|forearm|hand).*(_l|\.l|left)/i.test(l);
  if (group === 'legs') return /(thigh|shin|calf|foot|leg)/i.test(l);
  if (group === 'spine') return /(spine|chest|hips|pelvis)/i.test(l);
  if (group === 'head') return /(neck|head)/i.test(l);
  return false;
}

function resolveRoleToBoneName(role: string, roleMap?: BoneRoleMap): string {
  if (!roleMap) return role;
  const r = role.toLowerCase();
  if (r === 'upperarm_r' && roleMap.upperarm_r) return roleMap.upperarm_r;
  if (r === 'upperarm_l' && roleMap.upperarm_l) return roleMap.upperarm_l;
  if (r === 'forearm_r' && roleMap.forearm_r) return roleMap.forearm_r;
  if (r === 'forearm_l' && roleMap.forearm_l) return roleMap.forearm_l;
  if (r === 'thigh_r' && roleMap.thigh_r) return roleMap.thigh_r;
  if (r === 'thigh_l' && roleMap.thigh_l) return roleMap.thigh_l;
  if (r === 'shin_r' && roleMap.shin_r) return roleMap.shin_r;
  if (r === 'shin_l' && roleMap.shin_l) return roleMap.shin_l;
  if (r === 'head' && roleMap.head) return roleMap.head;
  if (r === 'chest' && roleMap.chest) return roleMap.chest;
  if (r === 'hips' && roleMap.hips) return roleMap.hips;
  return role;
}

function applySingleEditOp(
  clip: AuthoredClip,
  op: EditOp,
  context?: { skeleton?: THREE.Skeleton; roleMap?: BoneRoleMap; bindPose?: PoseSnapshotMap }
): AuthoredClip {
  const wasLooped = isClipLooped(clip);
  let next = structuredClone(clip);

  switch (op.op) {
    case 'time_scale': {
      const fromF = Math.max(0, Math.round(op.from * 30));
      const toF = Math.min(next.lengthFrames, Math.round(op.to * 30));
      const origSpan = Math.max(1, toF - fromF);
      const newSpan = Math.max(1, Math.round(origSpan / op.factor));
      const shift = newSpan - origSpan;
      const newLength = Math.max(1, Math.min(600, next.lengthFrames + shift));

      const remapFrame = (f: number) => {
        if (f <= fromF) return f;
        if (f <= toF) return Math.round(fromF + ((f - fromF) / origSpan) * newSpan);
        return Math.min(newLength, f + shift);
      };

      for (const ch of Object.values(next.bones)) {
        const rotMap = new Map<number, [number, number, number, number]>();
        for (const k of ch.rot) rotMap.set(remapFrame(k.frame), k.q);
        ch.rot = Array.from(rotMap.entries())
          .sort((a, b) => a[0] - b[0])
          .map(([frame, q]) => ({ frame, q }));

        if (ch.pos) {
          const posMap = new Map<number, [number, number, number]>();
          for (const k of ch.pos) posMap.set(remapFrame(k.frame), k.v);
          ch.pos = Array.from(posMap.entries())
            .sort((a, b) => a[0] - b[0])
            .map(([frame, v]) => ({ frame, v }));
        }
      }
      next.lengthFrames = newLength;
      if (wasLooped) next = makeLoopMatch(next);
      return next;
    }

    case 'amplitude': {
      const basePose = sampleAuthoredClipAtFrame(next, 0);
      for (const [boneName, ch] of Object.entries(next.bones)) {
        if (!matchesBoneGroup(boneName, op.group)) continue;
        const baseQ = basePose[boneName]?.q ?? [0, 0, 0, 1];
        ch.rot = ch.rot.map((k) => ({
          frame: k.frame,
          q: k.frame === 0 ? k.q : scaleQuatDeviation(baseQ, k.q, op.factor),
        }));
      }
      if (wasLooped) next = makeLoopMatch(next);
      return next;
    }

    case 'offset_pose': {
      const targetBoneName = resolveRoleToBoneName(op.role, context?.roleMap);
      const poseAtF = sampleAuthoredClipAtFrame(next, op.frame);
      if (context?.skeleton) {
        const bone = context.skeleton.bones.find((b) => b.name === targetBoneName);
        if (bone) {
          const parentWQ = new THREE.Quaternion();
          if (bone.parent && (bone.parent as THREE.Bone).isBone) {
            const pEntry = poseAtF[bone.parent.name];
            if (pEntry) parentWQ.set(pEntry.q[0], pEntry.q[1], pEntry.q[2], pEntry.q[3]);
          }
          const curQ = poseAtF[targetBoneName]?.q ?? [0, 0, 0, 1];
          const child = bone.children.find((c) => (c as THREE.Bone).isBone) as THREE.Bone | undefined;
          const restDir =
            child && child.position.lengthSq() > 1e-6
              ? child.position.clone().normalize()
              : new THREE.Vector3(0, -1, 0);
          const aimed = computeAimBoneLocalQuat({
            bindLocalQ: new THREE.Quaternion(curQ[0], curQ[1], curQ[2], curQ[3]).normalize(),
            restDirBone: restDir,
            parentWorldQ: parentWQ,
            desiredWorldDir: new THREE.Vector3(...op.dir),
          });
          next = setBoneRotKey(next, targetBoneName, op.frame, [aimed.x, aimed.y, aimed.z, aimed.w]);
          return next;
        }
      }
      // Fallback: apply small orientation nudge if skeleton instance is unavailable
      const fallbackQ = new THREE.Quaternion().setFromUnitVectors(
        new THREE.Vector3(0, -1, 0),
        new THREE.Vector3(...op.dir).normalize()
      );
      return setBoneRotKey(next, targetBoneName, op.frame, [
        fallbackQ.x,
        fallbackQ.y,
        fallbackQ.z,
        fallbackQ.w,
      ]);
    }

    case 'anticipation': {
      // Find peak-motion frame across bones to place pull-back before strike
      let peakFrame = Math.max(op.frames + 1, Math.round(next.lengthFrames * 0.45));
      let bestDelta = -1;
      for (let f = 2; f < next.lengthFrames; f++) {
        const pPrev = sampleAuthoredClipAtFrame(next, f - 1);
        const pCurr = sampleAuthoredClipAtFrame(next, f);
        let energy = 0;
        for (const bn of Object.keys(pCurr)) {
          const a = pPrev[bn]?.q;
          const b = pCurr[bn]?.q;
          if (!a || !b) continue;
          const dot = Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]));
          energy += 2 * Math.acos(dot);
        }
        if (energy > bestDelta) {
          bestDelta = energy;
          peakFrame = f;
        }
      }

      const antiFrame = Math.max(1, peakFrame - op.frames);
      const basePose = sampleAuthoredClipAtFrame(next, 0);
      const strikePose = sampleAuthoredClipAtFrame(next, peakFrame);

      for (const [bn, strikeEntry] of Object.entries(strikePose)) {
        const baseQ = basePose[bn]?.q ?? [0, 0, 0, 1];
        // Pull back opposite to strike direction relative to bind/frame0
        const pullBackQ = scaleQuatDeviation(baseQ, strikeEntry.q, -0.45 * op.strength);
        next = setBoneRotKey(next, bn, antiFrame, pullBackQ);
      }
      if (wasLooped) next = makeLoopMatch(next);
      return next;
    }

    case 'hold': {
      const holdStart = Math.max(0, Math.min(next.lengthFrames, op.frame));
      const newLen = Math.min(600, next.lengthFrames + op.frames);
      const poseAtHold = sampleAuthoredClipAtFrame(next, holdStart);

      for (const [bn, ch] of Object.entries(next.bones)) {
        ch.rot = ch.rot.map((k) => ({
          frame: k.frame > holdStart ? Math.min(newLen, k.frame + op.frames) : k.frame,
          q: k.q,
        }));
        if (ch.pos) {
          ch.pos = ch.pos.map((k) => ({
            frame: k.frame > holdStart ? Math.min(newLen, k.frame + op.frames) : k.frame,
            v: k.v,
          }));
        }
        const entry = poseAtHold[bn];
        if (entry) {
          next = setBoneRotKey(next, bn, holdStart, entry.q);
          next = setBoneRotKey(next, bn, Math.min(newLen, holdStart + op.frames), entry.q);
          if (entry.p && isRootTranslatableBone(bn)) {
            next = setBonePosKey(next, bn, holdStart, entry.p);
            next = setBonePosKey(next, bn, Math.min(newLen, holdStart + op.frames), entry.p);
          }
        }
      }
      next.lengthFrames = newLen;
      return next;
    }

    case 'ease': {
      const fromF = Math.max(0, Math.round(op.from * 30));
      const toF = Math.min(next.lengthFrames, Math.round(op.to * 30));
      const span = Math.max(1, toF - fromF);

      const easeFn = (u: number) => {
        if (op.mode === 'in') return u * u;
        if (op.mode === 'out') return 1 - (1 - u) * (1 - u);
        return u * u * (3 - 2 * u);
      };

      for (const ch of Object.values(next.bones)) {
        const map = new Map<number, [number, number, number, number]>();
        for (const k of ch.rot) {
          if (k.frame > fromF && k.frame < toF) {
            const u = (k.frame - fromF) / span;
            const nf = Math.round(fromF + easeFn(u) * span);
            map.set(nf, k.q);
          } else {
            map.set(k.frame, k.q);
          }
        }
        ch.rot = Array.from(map.entries())
          .sort((a, b) => a[0] - b[0])
          .map(([frame, q]) => ({ frame, q }));
      }
      return next;
    }

    case 'trim': {
      const fromF = Math.max(0, Math.round(op.from * 30));
      const toF = Math.min(next.lengthFrames, Math.round(op.to * 30));
      const newLen = Math.max(1, toF - fromF);
      const startPose = sampleAuthoredClipAtFrame(next, fromF);
      const endPose = sampleAuthoredClipAtFrame(next, toF);

      for (const [bn, ch] of Object.entries(next.bones)) {
        const innerRot = ch.rot
          .filter((k) => k.frame > fromF && k.frame < toF)
          .map((k) => ({ frame: k.frame - fromF, q: k.q }));
        const sEntry = startPose[bn];
        const eEntry = endPose[bn];
        ch.rot = [
          ...(sEntry ? [{ frame: 0, q: sEntry.q }] : []),
          ...innerRot,
          ...(eEntry ? [{ frame: newLen, q: eEntry.q }] : []),
        ];
        if (ch.pos) {
          const innerPos = ch.pos
            .filter((k) => k.frame > fromF && k.frame < toF)
            .map((k) => ({ frame: k.frame - fromF, v: k.v }));
          ch.pos = [
            ...(sEntry?.p ? [{ frame: 0, v: sEntry.p }] : []),
            ...innerPos,
            ...(eEntry?.p ? [{ frame: newLen, v: eEntry.p }] : []),
          ];
        }
      }
      next.lengthFrames = newLen;
      return next;
    }

    case 'make_loop':
      return makeLoopMatch(next);

    case 'mirror': {
      const mirroredChannels: AuthoredClip['bones'] = {};
      const allFrames = new Set<number>([0, next.lengthFrames]);
      for (const ch of Object.values(next.bones)) {
        ch.rot.forEach((k) => allFrames.add(k.frame));
      }
      for (const f of Array.from(allFrames).sort((a, b) => a - b)) {
        const pose = sampleAuthoredClipAtFrame(next, f);
        const mPose = mirrorPoseSnapshot(pose);
        for (const [bn, entry] of Object.entries(mPose)) {
          if (!mirroredChannels[bn]) {
            mirroredChannels[bn] = {
              rot: [],
              ...(isRootTranslatableBone(bn) ? { pos: [] } : {}),
            };
          }
          mirroredChannels[bn].rot.push({ frame: f, q: entry.q });
          if (entry.p && mirroredChannels[bn].pos) {
            mirroredChannels[bn].pos!.push({ frame: f, v: entry.p });
          }
        }
      }
      next.bones = mirroredChannels;
      return next;
    }
  }
}

export function applyEditPlan(
  clip: AuthoredClip,
  ops: EditOp[],
  context?: { skeleton?: THREE.Skeleton; roleMap?: BoneRoleMap; bindPose?: PoseSnapshotMap }
): AuthoredClip {
  let curr = structuredClone(clip);
  for (const op of ops) {
    curr = applySingleEditOp(curr, op, context);
  }
  return curr;
}
