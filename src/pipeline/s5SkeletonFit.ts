import * as THREE from 'three';
import { pipelineCache } from './cache';
import { hashStageInput } from './hash';
import { computeSkeletonFitMath } from './p2Math';
import type {
  BodyAnalysis,
  Landmarks,
  NormalizedMesh,
  SkeletonBoneFit,
  SkeletonFit,
  StageResult,
  WorkerProgressCallback,
} from './types';

/**
 * Compute world orientation quaternion for a bone where local +Y points head->tail
 * and local +Z rotates around +Y by bone.roll (with world +Z / +X fallback).
 */
function computeBoneWorldQuaternion(b: SkeletonBoneFit): THREE.Quaternion {
  const yAxis = new THREE.Vector3(
    b.tail[0] - b.head[0],
    b.tail[1] - b.head[1],
    b.tail[2] - b.head[2]
  );
  if (yAxis.lengthSq() < 1e-10) {
    yAxis.set(0, 1, 0);
  } else {
    yAxis.normalize();
  }

  let refZ = new THREE.Vector3(0, 0, 1);
  if (Math.abs(refZ.dot(yAxis)) > 0.97) {
    refZ.set(1, 0, 0);
  }
  const xOrtho = new THREE.Vector3().crossVectors(yAxis, refZ).normalize();
  const zOrtho = new THREE.Vector3().crossVectors(xOrtho, yAxis).normalize();

  if (Math.abs(b.roll) > 1e-6) {
    const rollQ = new THREE.Quaternion().setFromAxisAngle(yAxis, b.roll);
    xOrtho.applyQuaternion(rollQ).normalize();
    zOrtho.applyQuaternion(rollQ).normalize();
  }

  const basis = new THREE.Matrix4().makeBasis(xOrtho, yAxis, zOrtho);
  return new THREE.Quaternion().setFromRotationMatrix(basis).normalize();
}

/**
 * Construct a real THREE.Skeleton (20 bones matching RigTemplates standard role names)
 * directly from a verified SkeletonFit so Rig Editor, Skinning, and Animation work cleanly.
 */
export function buildThreeSkeletonFromFit(fit: SkeletonFit): {
  skeleton: THREE.Skeleton;
  rootBone: THREE.Bone;
} {
  const boneMap = new Map<string, THREE.Bone>();
  const worldPosMap = new Map<string, THREE.Vector3>();
  const worldQuatMap = new Map<string, THREE.Quaternion>();
  const orderedBones: THREE.Bone[] = [];

  for (const spec of fit.bones) {
    const bone = new THREE.Bone();
    bone.name = spec.name;

    const headWorld = new THREE.Vector3(spec.head[0], spec.head[1], spec.head[2]);
    const quatWorld = computeBoneWorldQuaternion(spec);

    if (!spec.parent || !boneMap.has(spec.parent)) {
      bone.position.copy(headWorld);
      bone.quaternion.copy(quatWorld);
    } else {
      const parentBone = boneMap.get(spec.parent)!;
      const parentWorldPos = worldPosMap.get(spec.parent)!;
      const parentWorldQuatInv = worldQuatMap.get(spec.parent)!.clone().invert();
      const deltaWorld = headWorld.clone().sub(parentWorldPos);
      bone.position.copy(deltaWorld.applyQuaternion(parentWorldQuatInv));
      bone.quaternion.copy(parentWorldQuatInv.clone().multiply(quatWorld).normalize());
      parentBone.add(bone);
    }

    bone.updateMatrix();
    boneMap.set(spec.name, bone);
    worldPosMap.set(spec.name, headWorld);
    worldQuatMap.set(spec.name, quatWorld);
    orderedBones.push(bone);
  }

  const rootBone = boneMap.get('root') ?? orderedBones[0];
  rootBone.updateMatrixWorld(true);
  return {
    skeleton: new THREE.Skeleton(orderedBones),
    rootBone,
  };
}

export async function runS5SkeletonFit(
  norm: NormalizedMesh,
  analysis: BodyAnalysis,
  landmarks: Landmarks,
  options?: {
    onProgress?: WorkerProgressCallback;
  }
): Promise<StageResult<SkeletonFit>> {
  const t0 = performance.now();
  const cacheKey = hashStageInput(`${norm.inputHash}:S5_SKELETON_FIT`, {
    points: landmarks.points,
    sym: landmarks.symmetryError,
    proportion: analysis.proportion,
    pose: analysis.poseType,
  });

  const cached = pipelineCache.get<SkeletonFit>(cacheKey);
  if (cached) {
    return { ...cached, ms: 0 };
  }

  try {
    options?.onProgress?.({
      stage: 'S5',
      progress: 0.75,
      message: 'Đang đặt 20 xương chuẩn & kiểm tra quy tắc cứng...',
    });

    const posAttr = norm.geometry.getAttribute('position');
    const posArr = new Float32Array(posAttr.array as ArrayLike<number>);
    const indexAttr = norm.geometry.getIndex();
    const idxArr = indexAttr ? new Uint32Array(indexAttr.array as ArrayLike<number>) : null;
    const fit = computeSkeletonFitMath(landmarks, posArr, analysis, idxArr);

    const errors = fit.sanityChecks.filter((c) => c.status === 'FAIL').map((c) => c.message);
    const warnings: string[] = [];
    if (landmarks.needsArmsConfirmation && !landmarks.armsConfirmed) {
      warnings.push(
        'Khung xương đang dùng vị trí tay tạm thời (arms_down) — hãy kiểm tra hoặc chỉnh landmark tay trước khi skin.'
      );
    }

    const avgConf =
      fit.bones.reduce((acc, b) => acc + b.confidence, 0) / Math.max(1, fit.bones.length);

    const result: StageResult<SkeletonFit> = {
      ok: fit.sanityPassed,
      confidence: fit.sanityPassed ? Number(avgConf.toFixed(3)) : 0.25,
      data: fit,
      warnings,
      errors,
      ms: Number((performance.now() - t0).toFixed(2)),
    };
    pipelineCache.set(cacheKey, result);
    return result;
  } catch (err) {
    return {
      ok: false,
      confidence: 0,
      warnings: [],
      errors: [err instanceof Error ? err.message : 'Lỗi đặt khung xương S5.'],
      ms: Number((performance.now() - t0).toFixed(2)),
    };
  }
}
