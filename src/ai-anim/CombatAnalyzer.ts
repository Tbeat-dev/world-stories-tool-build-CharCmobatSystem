import * as THREE from 'three';
import { mapBoneNameForExport, normalizeClipName } from '../combat/combatMath';
import type { BoneNamingMode, CombatMoveDef, VfxBinding } from '../combat/types';
import type { PoseSnapshotMap } from '../animator/types';
import { sampleThreeClipPoseAtTime } from './ClipSequencer';
import type { CombatAnalysisOptions, CombatAnnotationDraft } from './types';

export const DEFAULT_COMBAT_ANALYSIS_OPTIONS: CombatAnalysisOptions = {
  activeRatio: 0.6,
  cancelRecoveryPct: 0.25,
  hitboxRadius: 0.15,
  presetTier: 'light',
};

function buildFkRigCopy(skeleton: THREE.Skeleton, bindPose: PoseSnapshotMap) {
  const boneMap = new Map<string, THREE.Bone>();
  const ordered: THREE.Bone[] = [];

  for (const src of skeleton.bones) {
    const clone = new THREE.Bone();
    clone.name = src.name;
    clone.position.copy(src.position);
    clone.quaternion.copy(src.quaternion);
    clone.scale.copy(src.scale);
    const bp = bindPose[src.name];
    if (bp) {
      clone.quaternion.set(bp.q[0], bp.q[1], bp.q[2], bp.q[3]);
      if (bp.p) clone.position.set(bp.p[0], bp.p[1], bp.p[2]);
    }
    boneMap.set(src.name, clone);
    ordered.push(clone);
  }
  for (const src of skeleton.bones) {
    const c = boneMap.get(src.name)!;
    if (src.parent && (src.parent as THREE.Bone).isBone) {
      boneMap.get(src.parent.name)?.add(c);
    }
  }
  ordered[0]?.updateMatrixWorld(true);
  return { ordered, boneMap };
}

/**
 * Pure deterministic motion analyzer (Mode D, works offline without API key):
 * Samples a clip at 30 FPS, tracks weapon tip (or hand_r) world speed & hip drop,
 * and suggests Startup / Active / Recovery, Hitbox, and VFX Bindings.
 */
export function analyzeClipForCombat(params: {
  clip: THREE.AnimationClip;
  skeleton: THREE.Skeleton;
  bindPose: PoseSnapshotMap;
  tipLocalOffset?: [number, number, number];
  tipParentBoneName?: string;
  boneNaming?: BoneNamingMode;
  options?: Partial<CombatAnalysisOptions>;
}): CombatAnnotationDraft {
  const opts: CombatAnalysisOptions = {
    ...DEFAULT_COMBAT_ANALYSIS_OPTIONS,
    ...(params.options ?? {}),
  };

  const fps = 30;
  const duration = Math.max(1 / fps, params.clip.duration);
  const totalFrames = Math.max(3, Math.round(duration * fps));
  const { ordered, boneMap } = buildFkRigCopy(params.skeleton, params.bindPose);

  // Locate tip bone (provided socket parent bone, or hand_r fallback)
  const tipBoneName =
    params.tipParentBoneName ??
    ordered.find((b) => /^(hand_r|hand\.r|mixamorig:?righthand)$/i.test(b.name))?.name ??
    ordered[ordered.length - 1]?.name ??
    'root';

  const tipBone = boneMap.get(tipBoneName) ?? ordered[0];
  const hipsBone =
    ordered.find((b) => /^(hips|pelvis|mixamorig:?hips|root)$/i.test(b.name)) ?? ordered[0];

  const tipOffset = new THREE.Vector3(...(params.tipLocalOffset ?? [0, -0.06, 0.75]));
  const tipMarker = new THREE.Object3D();
  tipBone.add(tipMarker);
  tipMarker.position.copy(tipOffset);

  const tipPositions: THREE.Vector3[] = [];
  const hipHeights: number[] = [];
  const v = new THREE.Vector3();

  for (let f = 0; f <= totalFrames; f++) {
    const t = (f / totalFrames) * duration;
    const pose = sampleThreeClipPoseAtTime(params.clip, t, params.bindPose);
    for (const b of ordered) {
      const entry = pose[b.name];
      if (!entry) continue;
      b.quaternion.set(entry.q[0], entry.q[1], entry.q[2], entry.q[3]).normalize();
      if (entry.p) b.position.set(entry.p[0], entry.p[1], entry.p[2]);
    }
    ordered[0]?.updateMatrixWorld(true);
    tipMarker.getWorldPosition(v);
    tipPositions.push(v.clone());

    hipsBone.getWorldPosition(v);
    hipHeights.push(v.y);
  }

  // Raw per-frame speed (m/s)
  const dt = duration / totalFrames;
  const rawSpeeds: number[] = [0];
  for (let f = 1; f <= totalFrames; f++) {
    rawSpeeds.push(tipPositions[f].distanceTo(tipPositions[f - 1]) / Math.max(1e-4, dt));
  }

  // 3-frame smoothing kernel [0.25, 0.5, 0.25]
  const smoothSpeeds = rawSpeeds.map((_, f) => {
    const a = rawSpeeds[Math.max(0, f - 1)];
    const b = rawSpeeds[f];
    const c = rawSpeeds[Math.min(totalFrames, f + 1)];
    return a * 0.25 + b * 0.5 + c * 0.25;
  });

  // Find strongest velocity peak
  let peakFrame = 0;
  let peakSpeed = 0;
  for (let f = 0; f <= totalFrames; f++) {
    if (smoothSpeeds[f] > peakSpeed) {
      peakSpeed = smoothSpeeds[f];
      peakFrame = f;
    }
  }

  // Reject idle / static clips with negligible motion (< 0.35 m/s)
  if (peakSpeed < 0.35) {
    return {
      found: false,
      reason: `Không tìm thấy đòn đánh rõ ràng trong "${params.clip.name}" (tốc độ đầu vũ khí cực đại chỉ đạt ${peakSpeed.toFixed(
        2
      )} m/s < 0.35 m/s).`,
      peakFrame: 0,
      peakTime: 0,
      peakSpeed: Number(peakSpeed.toFixed(3)),
      startupEnd: 0,
      activeEnd: 0,
      cancelStart: 0,
      duration,
      hipDropDetected: false,
      moveDraft: null,
      vfxBindingsDraft: [],
    };
  }

  const threshold = peakSpeed * Math.max(0.2, Math.min(0.95, opts.activeRatio));
  let startF = peakFrame;
  let endF = peakFrame;
  while (startF > 0 && smoothSpeeds[startF - 1] >= threshold) startF--;
  while (endF < totalFrames && smoothSpeeds[endF + 1] >= threshold) endF++;
  if (endF === startF) endF = Math.min(totalFrames, startF + 1);

  const startupEnd = Number(((startF / totalFrames) * duration).toFixed(3));
  const activeEnd = Number(((endF / totalFrames) * duration).toFixed(3));
  const recovery = Math.max(0, duration - activeEnd);
  const cancelPct = Math.max(0.1, Math.min(0.5, opts.cancelRecoveryPct));
  const cancelStart = Number(Math.min(duration, activeEnd + recovery * cancelPct).toFixed(3));
  const peakTime = Number(((peakFrame / totalFrames) * duration).toFixed(3));

  // Check sharp hip drop near peak (>= 0.06m downward drop)
  let maxHipBefore = -Infinity;
  for (let f = Math.max(0, startF - 4); f <= peakFrame; f++) {
    maxHipBefore = Math.max(maxHipBefore, hipHeights[f]);
  }
  const minHipAtPeak = Math.min(
    ...hipHeights.slice(startF, Math.min(totalFrames + 1, endF + 2))
  );
  const hipDropDetected = maxHipBefore - minHipAtPeak >= 0.06;

  const isHeavy = opts.presetTier === 'heavy';
  const normClip = normalizeClipName(params.clip.name);
  const moveId = `move_ai_${normClip.toLowerCase()}`;
  const boneExport = mapBoneNameForExport(tipBoneName, params.boneNaming ?? 'default');

  const moveDraft: CombatMoveDef = {
    id: moveId,
    name: `${normClip} (${isHeavy ? 'Nặng' : 'Nhẹ'})`,
    animationName: normClip,
    input: isHeavy ? 'heavy' : 'light',
    startupEnd,
    activeEnd,
    cancelStart,
    nextComboMoveId: null,
    mirrorOf: null,
    lungeDistance: isHeavy ? 0.65 : 0.35,
    hitboxes: [
      {
        id: `hb_ai_${normClip.toLowerCase()}`,
        socket: 'socket_weapon_tip',
        bone: tipBoneName,
        boneExport,
        shape: 'capsule',
        offset: [0, 0, -0.2],
        radius: Math.max(0.05, opts.hitboxRadius),
        length: isHeavy ? 1.0 : 0.8,
        startTime: startupEnd,
        endTime: activeEnd,
        damage: isHeavy ? 52 : 24,
        knockback: isHeavy ? 4.2 : 1.8,
        hitStopMs: isHeavy ? 105 : 55,
      },
    ],
  };

  const vfxBindingsDraft: VfxBinding[] = [
    {
      id: `bind_ai_ribbon_${normClip.toLowerCase()}`,
      presetId: isHeavy ? 'vfx_hac_am_tim' : 'vfx_kiem_khi_do',
      moveId,
      trigger: 'timeline',
      time: startupEnd,
      socket: 'socket_weapon_base',
      socketTip: 'socket_weapon_tip',
      offset: [0, 0, 0],
      rotation: [0, 0, 0],
    },
    {
      id: `bind_ai_impact_${normClip.toLowerCase()}`,
      presetId: 'vfx_tia_lua_va_cham',
      moveId,
      trigger: 'on_hit_impact',
      time: peakTime,
      socket: 'socket_weapon_tip',
      offset: [0, 0, 0],
      rotation: [0, 0, 0],
    },
  ];

  if (hipDropDetected) {
    vfxBindingsDraft.push({
      id: `bind_ai_shockwave_${normClip.toLowerCase()}`,
      presetId: 'vfx_xung_kich_mat_dat',
      moveId,
      trigger: 'timeline',
      time: peakTime,
      socket: 'socket_root',
      offset: [0, 0.04, 0],
      rotation: [0, 0, 0],
    });
  }

  return {
    found: true,
    peakFrame,
    peakTime,
    peakSpeed: Number(peakSpeed.toFixed(2)),
    startupEnd,
    activeEnd,
    cancelStart,
    duration,
    hipDropDetected,
    moveDraft,
    vfxBindingsDraft,
  };
}
