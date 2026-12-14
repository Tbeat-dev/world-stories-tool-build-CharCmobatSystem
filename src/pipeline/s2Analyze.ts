import { pipelineCache } from './cache';
import { hashStageInput } from './hash';
import { pipelineWorker } from './PipelineWorkerClient';
import type {
  BodyAnalysis,
  NormalizedMesh,
  StageResult,
  WorkerProgressCallback,
} from './types';

export async function runS2Analyze(
  norm: NormalizedMesh,
  s3Base: BodyAnalysis,
  options?: {
    useWorker?: boolean;
    onProgress?: WorkerProgressCallback;
  }
): Promise<StageResult<BodyAnalysis>> {
  const t0 = performance.now();
  const cacheKey = hashStageInput(`${norm.inputHash}:S2_FULL`, {
    h: norm.heightMeters,
    transform: Array.from(norm.transformApplied.elements),
    pose: s3Base.poseType,
    headRatio: s3Base.headRatio,
    sym: s3Base.symmetryScore,
  });

  const cached = pipelineCache.get<BodyAnalysis>(cacheKey);
  if (cached) {
    return { ...cached, ms: 0 };
  }

  try {
    const posAttr = norm.geometry.getAttribute('position');
    const posArr = new Float32Array(posAttr.array as ArrayLike<number>);
    const indexAttr = norm.geometry.getIndex();
    const idxArr = indexAttr ? new Uint32Array(indexAttr.array as ArrayLike<number>) : null;
    const compArr = norm.vertexComponentIds ? new Int32Array(norm.vertexComponentIds) : null;

    const fullAnalysis = await pipelineWorker.runAnalyzeFull(
      posArr,
      idxArr,
      compArr,
      norm.rigidParts.map((p) => p.componentId),
      s3Base,
      options?.useWorker ?? true,
      options?.onProgress
    );

    const warnings: string[] = [];
    if (fullAnalysis.symmetryScore < 0.8) {
      warnings.push(
        `Độ đối xứng thân thấp (${Math.round(fullAnalysis.symmetryScore * 100)}%) — sẽ giữ nguyên cấu trúc bất đối xứng thay vì ép đối xứng.`
      );
    }
    if (fullAnalysis.poseType === 'arms_down') {
      warnings.push(
        'Phát hiện dáng tay sát thân (arms_down) — bước S4 sẽ yêu cầu người dùng xác nhận các mốc vai/khuỷu/cổ tay.'
      );
    } else if (fullAnalysis.poseType === 'other') {
      warnings.push(
        'Dáng tay khác T/A chuẩn — kiểm tra kỹ vị trí vai/khuỷu/cổ tay ở bước S4.'
      );
    }

    const confidence =
      fullAnalysis.poseType === 'arms_down' || fullAnalysis.poseType === 'other'
        ? 0.62
        : fullAnalysis.symmetryScore >= 0.8
          ? 0.93
          : 0.75;

    const result: StageResult<BodyAnalysis> = {
      ok: true,
      confidence,
      data: fullAnalysis,
      warnings,
      errors: [],
      ms: Number((performance.now() - t0).toFixed(2)),
    };
    pipelineCache.set(cacheKey, result);
    return result;
  } catch (err) {
    return {
      ok: false,
      confidence: 0,
      warnings: [],
      errors: [err instanceof Error ? err.message : 'Lỗi phân tích hình dạng S2.'],
      ms: Number((performance.now() - t0).toFixed(2)),
    };
  }
}
