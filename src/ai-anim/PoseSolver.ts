import * as THREE from 'three';
import { makeLoopMatch, slerpQuatTuple } from '../animator/KeyframeStore';
import type { AuthoredClip, PoseSnapshotMap } from '../animator/types';
import { thinAuthoredClipKeys } from './ClipSequencer';
import type {
  BoneRoleMap,
  PoseScript,
  PoseScriptHips,
  PoseScriptKey,
  PoseScriptLimb,
  PoseScriptSpine,
} from './types';

interface ResolvedScriptKey {
  frame: number;
  hips: Required<PoseScriptHips>;
  spine: Required<PoseScriptSpine>;
  head: Required<PoseScriptSpine>;
  arm_l: Required<PoseScriptLimb>;
  arm_r: Required<PoseScriptLimb>;
  leg_l: Required<PoseScriptLimb>;
  leg_r: Required<PoseScriptLimb>;
}

const DEFAULT_RESOLVED_KEY: Omit<ResolvedScriptKey, 'frame'> = {
  hips: { height: 0, forward: 0, side: 0, yaw: 0, pitch: 0, roll: 0 },
  spine: { pitch: 0, roll: 0, yaw: 0 },
  head: { pitch: 0, roll: 0, yaw: 0 },
  arm_l: { upper: [0, -1, 0], lower: [0, -1, 0] },
  arm_r: { upper: [0, -1, 0], lower: [0, -1, 0] },
  leg_l: { upper: [0, -1, 0], lower: [0, -1, 0] },
  leg_r: { upper: [0, -1, 0], lower: [0, -1, 0] },
};

function expandPartialKeys(script: PoseScript, intensity: number): ResolvedScriptKey[] {
  const s = Math.max(0.5, Math.min(1.5, intensity));
  let cur: Omit<ResolvedScriptKey, 'frame'> = structuredClone(DEFAULT_RESOLVED_KEY);
  const out: ResolvedScriptKey[] = [];

  for (const k of [...script.keys].sort((a, b) => a.frame - b.frame)) {
    cur = {
      hips: { ...cur.hips, ...(k.hips ?? {}) },
      spine: { ...cur.spine, ...(k.spine ?? {}) },
      head: { ...cur.head, ...(k.head ?? {}) },
      arm_l: {
        upper: k.arm_l?.upper ?? cur.arm_l.upper,
        lower: k.arm_l?.lower ?? cur.arm_l.lower,
      },
      arm_r: {
        upper: k.arm_r?.upper ?? cur.arm_r.upper,
        lower: k.arm_r?.lower ?? cur.arm_r.lower,
      },
      leg_l: {
        upper: k.leg_l?.upper ?? cur.leg_l.upper,
        lower: k.leg_l?.lower ?? cur.leg_l.lower,
      },
      leg_r: {
        upper: k.leg_r?.upper ?? cur.leg_r.upper,
        lower: k.leg_r?.lower ?? cur.leg_r.lower,
      },
    };

    out.push({
      frame: k.frame,
      hips: {
        height: cur.hips.height * s,
        forward: cur.hips.forward * s,
        side: cur.hips.side * s,
        yaw: cur.hips.yaw * s,
        pitch: cur.hips.pitch * s,
        roll: cur.hips.roll * s,
      },
      spine: {
        pitch: cur.spine.pitch * s,
        roll: cur.spine.roll * s,
        yaw: cur.spine.yaw * s,
      },
      head: {
        pitch: cur.head.pitch * s,
        roll: cur.head.roll * s,
        yaw: cur.head.yaw * s,
      },
      arm_l: structuredClone(cur.arm_l),
      arm_r: structuredClone(cur.arm_r),
      leg_l: structuredClone(cur.leg_l),
      leg_r: structuredClone(cur.leg_r),
    });
  }
  return out;
}

/**
 * Clamp a local quaternion's angular distance from `bindQ` to `maxAngleDeg`.
 */
function clampSwingFromBind(
  localQ: THREE.Quaternion,
  bindQ: THREE.Quaternion,
  maxAngleDeg: number
): { q: THREE.Quaternion; clamped: boolean } {
  const maxRad = THREE.MathUtils.degToRad(maxAngleDeg);
  const angle = bindQ.angleTo(localQ);
  if (angle <= maxRad || angle < 1e-6) {
    return { q: localQ.clone(), clamped: false };
  }
  const t = maxRad / angle;
  return { q: bindQ.clone().slerp(localQ, t).normalize(), clamped: true };
}

/**
 * Aim a bone B (whose child C lies at restDirBone in B's bind space) toward world/character-space direction D.
 * Formula:
 *   a = bindLocalQ * restDirBone
 *   b = inverse(parentWorldQ) * D
 *   newLocalQ = setFromUnitVectors(a, b) * bindLocalQ
 */
export function computeAimBoneLocalQuat(params: {
  bindLocalQ: THREE.Quaternion;
  restDirBone: THREE.Vector3;
  parentWorldQ: THREE.Quaternion;
  desiredWorldDir: THREE.Vector3;
}): THREE.Quaternion {
  const a = params.restDirBone.clone().normalize().applyQuaternion(params.bindLocalQ).normalize();
  const invParent = params.parentWorldQ.clone().invert();
  const b = params.desiredWorldDir.clone().normalize().applyQuaternion(invParent).normalize();
  const delta = new THREE.Quaternion().setFromUnitVectors(a, b);
  return delta.multiply(params.bindLocalQ).normalize();
}

function buildIsolatedSkeletonCopy(skeleton: THREE.Skeleton, bindPose: PoseSnapshotMap) {
  const boneMap = new Map<string, THREE.Bone>();
  const ordered: THREE.Bone[] = [];

  for (const src of skeleton.bones) {
    const clone = new THREE.Bone();
    clone.name = src.name;
    clone.position.copy(src.position);
    clone.scale.copy(src.scale);
    const bp = bindPose[src.name];
    if (bp) {
      clone.quaternion.set(bp.q[0], bp.q[1], bp.q[2], bp.q[3]).normalize();
      if (bp.p) clone.position.set(bp.p[0], bp.p[1], bp.p[2]);
    } else {
      clone.quaternion.copy(src.quaternion);
    }
    boneMap.set(src.name, clone);
    ordered.push(clone);
  }

  for (const src of skeleton.bones) {
    const clone = boneMap.get(src.name)!;
    if (src.parent && (src.parent as THREE.Bone).isBone) {
      const parentClone = boneMap.get(src.parent.name);
      parentClone?.add(clone);
    }
  }

  // Derive bind restDirBone per bone from actual child offset in local space
  const restDirByBone = new Map<string, THREE.Vector3>();
  for (const b of ordered) {
    const childBone = b.children.find((c) => (c as THREE.Bone).isBone) as THREE.Bone | undefined;
    if (childBone && childBone.position.lengthSq() > 1e-6) {
      restDirByBone.set(b.name, childBone.position.clone().normalize());
    } else {
      restDirByBone.set(b.name, new THREE.Vector3(0, -1, 0));
    }
  }

  ordered[0]?.updateMatrixWorld(true);
  return { ordered, boneMap, restDirByBone };
}

function getBoneWorldDir(bone: THREE.Bone, restDir: THREE.Vector3): THREE.Vector3 {
  const wq = new THREE.Quaternion();
  bone.getWorldQuaternion(wq);
  return restDir.clone().applyQuaternion(wq).normalize();
}

/**
 * Pure PoseSolver: converts a validated PoseScript into an editable AuthoredClip
 * using real rig bind orientations, top-down aim-based FK, anatomical clamps, and foot-floor guard.
 */
export function solvePoseScriptToAuthoredClip(params: {
  script: PoseScript;
  skeleton: THREE.Skeleton;
  roleMap: BoneRoleMap;
  bindPose: PoseSnapshotMap;
  intensity?: number;
}): {
  clip: AuthoredClip;
  warnings: string[];
  clampedCount: number;
} {
  const { script, skeleton, roleMap, bindPose } = params;
  const intensity = params.intensity ?? 1.0;
  const warnings: string[] = [];
  let clampedCount = 0;

  const resolvedKeys = expandPartialKeys(script, intensity);
  const { ordered, boneMap, restDirByBone } = buildIsolatedSkeletonCopy(skeleton, bindPose);

  // Measure bind floor reference from lowest foot Y
  const footL = roleMap.foot_l ? boneMap.get(roleMap.foot_l) : undefined;
  const footR = roleMap.foot_r ? boneMap.get(roleMap.foot_r) : undefined;
  const vScratch = new THREE.Vector3();
  const getMinFootY = () => {
    ordered[0]?.updateMatrixWorld(true);
    let minY = Infinity;
    for (const f of [footL, footR]) {
      if (f) {
        f.getWorldPosition(vScratch);
        minY = Math.min(minY, vScratch.y);
      }
    }
    return Number.isFinite(minY) ? minY : 0;
  };
  const bindMinFootY = getMinFootY();

  const applyEulerDelta = (boneName: string | null, pitchDeg: number, yawDeg: number, rollDeg: number) => {
    if (!boneName) return;
    const bone = boneMap.get(boneName);
    const bp = bindPose[boneName];
    if (!bone || !bp) return;
    const bindQ = new THREE.Quaternion(bp.q[0], bp.q[1], bp.q[2], bp.q[3]).normalize();
    const delta = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(
        THREE.MathUtils.degToRad(pitchDeg),
        THREE.MathUtils.degToRad(yawDeg),
        THREE.MathUtils.degToRad(rollDeg),
        'YXZ'
      )
    );
    bone.quaternion.copy(bindQ).multiply(delta).normalize();
  };

  const solveLimb = (
    upperName: string | null,
    lowerName: string | null,
    limb: Required<PoseScriptLimb>,
    limits: { upperMaxDeg: number; lowerMinDeg: number; lowerMaxDeg: number; label: string }
  ) => {
    if (!upperName || !lowerName) return;
    const upper = boneMap.get(upperName);
    const lower = boneMap.get(lowerName);
    const bpU = bindPose[upperName];
    const bpL = bindPose[lowerName];
    if (!upper || !lower || !bpU || !bpL) return;

    // 1. Solve upper segment top-down
    upper.parent?.updateWorldMatrix(true, false);
    const parentWQ = new THREE.Quaternion();
    if (upper.parent) upper.parent.getWorldQuaternion(parentWQ);

    const bindUQ = new THREE.Quaternion(bpU.q[0], bpU.q[1], bpU.q[2], bpU.q[3]).normalize();
    const restU = restDirByBone.get(upperName) ?? new THREE.Vector3(0, -1, 0);
    const rawUQ = computeAimBoneLocalQuat({
      bindLocalQ: bindUQ,
      restDirBone: restU,
      parentWorldQ: parentWQ,
      desiredWorldDir: new THREE.Vector3(...limb.upper),
    });

    const uClamped = clampSwingFromBind(rawUQ, bindUQ, limits.upperMaxDeg);
    if (uClamped.clamped) {
      clampedCount++;
      warnings.push(`Đã giới hạn góc xoay ${limits.label} trên tối đa ${limits.upperMaxDeg}°.`);
    }
    upper.quaternion.copy(uClamped.q);
    upper.updateMatrixWorld(true);

    // 2. Solve lower segment with updated upper world matrix
    const upperWQ = new THREE.Quaternion();
    upper.getWorldQuaternion(upperWQ);
    const bindLQ = new THREE.Quaternion(bpL.q[0], bpL.q[1], bpL.q[2], bpL.q[3]).normalize();
    const restL = restDirByBone.get(lowerName) ?? new THREE.Vector3(0, -1, 0);
    let rawLQ = computeAimBoneLocalQuat({
      bindLocalQ: bindLQ,
      restDirBone: restL,
      parentWorldQ: upperWQ,
      desiredWorldDir: new THREE.Vector3(...limb.lower),
    });

    // Enforce hinge bend range relative to upper limb direction
    lower.quaternion.copy(rawLQ);
    lower.updateMatrixWorld(true);
    const uDirWorld = getBoneWorldDir(upper, restU);
    const lDirWorld = getBoneWorldDir(lower, restL);
    const hingeDeg = THREE.MathUtils.radToDeg(uDirWorld.angleTo(lDirWorld));
    if (hingeDeg > limits.lowerMaxDeg) {
      const clampedRes = clampSwingFromBind(rawLQ, bindLQ, limits.lowerMaxDeg);
      rawLQ = clampedRes.q;
      clampedCount++;
      warnings.push(`Đã giới hạn khớp gập ${limits.label} dưới tối đa ${limits.lowerMaxDeg}°.`);
    }

    lower.quaternion.copy(rawLQ);
    lower.updateMatrixWorld(true);
  };

  // Solve each script keyframe into a full PoseSnapshotMap
  const solvedKeyPoses: { frame: number; pose: PoseSnapshotMap }[] = [];

  for (const rk of resolvedKeys) {
    // Reset all bones to bind pose before solving this keyframe
    for (const b of ordered) {
      const bp = bindPose[b.name];
      if (bp) {
        b.quaternion.set(bp.q[0], bp.q[1], bp.q[2], bp.q[3]).normalize();
        if (bp.p) b.position.set(bp.p[0], bp.p[1], bp.p[2]);
      }
    }
    ordered[0]?.updateMatrixWorld(true);

    // Hips position & rotation
    if (roleMap.hips) {
      const hips = boneMap.get(roleMap.hips);
      const bpHips = bindPose[roleMap.hips];
      if (hips && bpHips) {
        const baseP = bpHips.p ?? [hips.position.x, hips.position.y, hips.position.z];
        hips.position.set(
          baseP[0] + rk.hips.side,
          baseP[1] + rk.hips.height,
          baseP[2] + rk.hips.forward
        );
        applyEulerDelta(roleMap.hips, rk.hips.pitch, rk.hips.yaw, rk.hips.roll);
      }
    }

    // Spine + Chest distributed rotation
    const spineChain = [...roleMap.spine, ...(roleMap.chest ? [roleMap.chest] : [])];
    if (spineChain.length > 0) {
      const n = spineChain.length;
      for (const sName of spineChain) {
        applyEulerDelta(sName, rk.spine.pitch / n, rk.spine.yaw / n, rk.spine.roll / n);
      }
    }

    // Neck + Head
    if (roleMap.neck && roleMap.head) {
      applyEulerDelta(roleMap.neck, rk.head.pitch * 0.3, rk.head.yaw * 0.3, rk.head.roll * 0.3);
      applyEulerDelta(roleMap.head, rk.head.pitch * 0.7, rk.head.yaw * 0.7, rk.head.roll * 0.7);
    } else {
      applyEulerDelta(roleMap.head, rk.head.pitch, rk.head.yaw, rk.head.roll);
    }

    ordered[0]?.updateMatrixWorld(true);

    // Arms & Legs top-down
    solveLimb(roleMap.upperarm_l, roleMap.forearm_l, rk.arm_l, {
      upperMaxDeg: 175,
      lowerMinDeg: 0,
      lowerMaxDeg: 150,
      label: 'Tay trái',
    });
    solveLimb(roleMap.upperarm_r, roleMap.forearm_r, rk.arm_r, {
      upperMaxDeg: 175,
      lowerMinDeg: 0,
      lowerMaxDeg: 150,
      label: 'Tay phải',
    });
    solveLimb(roleMap.thigh_l, roleMap.shin_l, rk.leg_l, {
      upperMaxDeg: 120,
      lowerMinDeg: 0,
      lowerMaxDeg: 145,
      label: 'Chân trái',
    });
    solveLimb(roleMap.thigh_r, roleMap.shin_r, rk.leg_r, {
      upperMaxDeg: 120,
      lowerMinDeg: 0,
      lowerMaxDeg: 145,
      label: 'Chân phải',
    });

    // Foot-floor guard when inPlace & non-airborne
    if (script.inPlace && rk.hips.height <= 0.05 && roleMap.hips) {
      const minFootY = getMinFootY();
      if (minFootY < bindMinFootY - 0.01) {
        const lift = bindMinFootY - minFootY;
        const hips = boneMap.get(roleMap.hips);
        if (hips) {
          hips.position.y += lift;
          hips.updateMatrixWorld(true);
          clampedCount++;
        }
      }
    }

    // Angular speed jump warning (> 270 deg equivalent or near-flip across <= 2 frames)
    const snap: PoseSnapshotMap = {};
    for (const b of ordered) {
      snap[b.name] = {
        q: [b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w],
        ...(b.name === roleMap.hips
          ? { p: [b.position.x, b.position.y, b.position.z] }
          : {}),
      };
    }

    if (solvedKeyPoses.length > 0) {
      const prev = solvedKeyPoses[solvedKeyPoses.length - 1];
      const df = Math.max(1, rk.frame - prev.frame);
      for (const b of ordered) {
        const qa = prev.pose[b.name]?.q;
        const qb = snap[b.name]?.q;
        if (!qa || !qb) continue;
        const dot = Math.min(1, Math.abs(qa[0] * qb[0] + qa[1] * qb[1] + qa[2] * qb[2] + qa[3] * qb[3]));
        const deg = THREE.MathUtils.radToDeg(2 * Math.acos(dot));
        if (df === 1 && deg > 270) {
          warnings.push(`Cảnh báo tốc độ góc lớn tại xương "${b.name}" ở Frame ${rk.frame}.`);
        }
      }
    }

    solvedKeyPoses.push({ frame: rk.frame, pose: snap });
  }

  // Sample script keyframes + every 3rd in-between frame via quaternion slerp
  const sampleFrameSet = new Set<number>();
  for (let f = 0; f <= script.lengthFrames; f += 3) sampleFrameSet.add(f);
  sampleFrameSet.add(script.lengthFrames);
  solvedKeyPoses.forEach((sk) => sampleFrameSet.add(sk.frame));
  const sampleFrames = Array.from(sampleFrameSet).sort((a, b) => a - b);

  const bones: AuthoredClip['bones'] = {};
  for (const b of ordered) {
    bones[b.name] = {
      rot: [],
      ...(b.name === roleMap.hips ? { pos: [] } : {}),
    };
  }

  for (const f of sampleFrames) {
    let idx = 0;
    while (idx < solvedKeyPoses.length - 1 && solvedKeyPoses[idx + 1].frame < f) idx++;
    const a = solvedKeyPoses[idx];
    const b = solvedKeyPoses[Math.min(solvedKeyPoses.length - 1, idx + 1)];
    const t = a.frame === b.frame ? 0 : Math.max(0, Math.min(1, (f - a.frame) / (b.frame - a.frame)));

    for (const bone of ordered) {
      const ea = a.pose[bone.name];
      const eb = b.pose[bone.name];
      if (!ea || !eb) continue;
      const q = slerpQuatTuple(ea.q, eb.q, t);
      bones[bone.name].rot.push({ frame: f, q });
      if (bone.name === roleMap.hips && ea.p && eb.p && bones[bone.name].pos) {
        bones[bone.name].pos!.push({
          frame: f,
          v: [
            ea.p[0] + (eb.p[0] - ea.p[0]) * t,
            ea.p[1] + (eb.p[1] - ea.p[1]) * t,
            ea.p[2] + (eb.p[2] - ea.p[2]) * t,
          ],
        });
      }
    }
  }

  let clip: AuthoredClip = {
    name: script.name,
    fps: 30,
    lengthFrames: script.lengthFrames,
    interpolation: 'linear',
    bones,
  };

  if (script.loop) {
    clip = makeLoopMatch(clip);
  }
  clip = thinAuthoredClipKeys(clip, 0.35);

  return {
    clip,
    warnings: Array.from(new Set(warnings)),
    clampedCount,
  };
}
