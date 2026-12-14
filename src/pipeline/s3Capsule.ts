import type * as THREE from 'three';
import { hashStageInput } from './hash';
import { pipelineCache } from './cache';
import { pipelineWorker } from './PipelineWorkerClient';
import type {
  BodyAnalysis,
  CapsuleFit,
  CapsuleOverrides,
  NormalizedMesh,
  StageResult,
  WorkerProgressCallback,
} from './types';

export interface S3StageOutput {
  analysis: BodyAnalysis;
  capsule: CapsuleFit;
}

export async function runS3Capsule(
  norm: NormalizedMesh,
  overrides?: CapsuleOverrides,
  config?: { useWorker?: boolean; onProgress?: WorkerProgressCallback }
): Promise<StageResult<S3StageOutput>> {
  const t0 = performance.now();
  const cacheKey = hashStageInput(norm.inputHash, {
    stage: 'S3',
    heightMeters: norm.heightMeters,
    transform: norm.transformApplied.elements,
    overrides: overrides ?? null,
  });
  const cached = pipelineCache.get<S3StageOutput>(cacheKey);
  if (cached) return { ...cached, ms: 0 };

  const warnings: string[] = [];
  const errors: string[] = [];

  const posAttr = norm.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
  if (!posAttr || posAttr.count === 0) {
    return {
      ok: false,
      confidence: 0,
      warnings,
      errors: ['NormalizedMesh không có dữ liệu đỉnh để tính capsule.'],
      ms: performance.now() - t0,
    };
  }

  const positions =
    posAttr.array instanceof Float32Array ? posAttr.array : Float32Array.from(posAttr.array);
  const idxAttr = norm.geometry.index;
  const indices = idxAttr
    ? idxAttr.array instanceof Uint32Array
      ? idxAttr.array
      : Uint32Array.from(idxAttr.array)
    : null;
  const rigidCompIds = norm.rigidParts.map((rp) => rp.componentId);

  const { analysis: mathAnalysis, capsule } = await pipelineWorker.runCapsule(
    positions,
    norm.vertexComponentIds,
    rigidCompIds,
    overrides,
    config?.useWorker ?? true,
    config?.onProgress,
    indices
  );

  const analysis: BodyAnalysis = {
    bounds: {
      min: mathAnalysis.min,
      max: mathAnalysis.max,
      size: mathAnalysis.size,
    },
    slices: mathAnalysis.slices,
    poseType: mathAnalysis.poseType,
    proportion: mathAnalysis.proportion,
    headRatio: mathAnalysis.headRatio,
    coreMask: mathAnalysis.coreMask,
    appendages: mathAnalysis.appendages,
    symmetryScore: mathAnalysis.symmetryScore,
  };

  if (capsule.clamped) {
    const minCm = (capsule.clampRangeMeters[0] * 100).toFixed(1);
    const maxCm = (capsule.clampRangeMeters[1] * 100).toFixed(1);
    warnings.push(
      `Bán kính capsule (${(capsule.radius * 100).toFixed(1)} cm) đã được giới hạn theo tỷ lệ ${capsule.proportion} (${minCm}–${maxCm} cm).`
    );
  }
  if (capsule.containedRatio < 0.95) {
    warnings.push(
      `Tỷ lệ phần thân nằm trong capsule là ${(capsule.containedRatio * 100).toFixed(1)}% (< 95%). Có thể tăng bán kính hoặc bấm Fit lại.`
    );
  }
  if (analysis.poseType === 'arms_down') {
    warnings.push(
      'Phát hiện dáng tay sát thân (arms_down) — ở phase xương tiếp theo sẽ cần xác nhận vị trí vai/khuỷu/cổ tay.'
    );
  }

  const confidence = Number(
    Math.min(0.98, 0.5 + capsule.containedRatio * 0.48 - (capsule.clamped ? 0.08 : 0)).toFixed(3)
  );

  const result: StageResult<S3StageOutput> = {
    ok: errors.length === 0,
    confidence,
    data: { analysis, capsule },
    warnings,
    errors,
    ms: Number((performance.now() - t0).toFixed(2)),
  };

  pipelineCache.set(cacheKey, result);
  return result;
}
