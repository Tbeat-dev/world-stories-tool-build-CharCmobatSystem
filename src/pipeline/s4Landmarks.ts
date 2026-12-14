import { pipelineCache } from './cache';
import { hashStageInput } from './hash';
import { computeLandmarksMath } from './p2Math';
import type {
  BodyAnalysis,
  LandmarkName,
  Landmarks,
  NormalizedMesh,
  StageResult,
  WorkerProgressCallback,
} from './types';

export type LandmarkOverrides = Partial<
  Record<LandmarkName, { pos: [number, number, number]; userEdited?: boolean }>
>;

export async function runS4Landmarks(
  norm: NormalizedMesh,
  analysis: BodyAnalysis,
  userOverrides?: LandmarkOverrides,
  options?: {
    mirrorEnforce?: boolean;
    armsConfirmed?: boolean;
    onProgress?: WorkerProgressCallback;
  }
): Promise<StageResult<Landmarks>> {
  const t0 = performance.now();
  const cacheKey = hashStageInput(`${norm.inputHash}:S4_LANDMARKS`, {
    pose: analysis.poseType,
    proportion: analysis.proportion,
    sym: analysis.symmetryScore,
    overrides: userOverrides ?? null,
    mirrorEnforce: options?.mirrorEnforce,
    armsConfirmed: options?.armsConfirmed,
  });

  const cached = pipelineCache.get<Landmarks>(cacheKey);
  if (cached) {
    return { ...cached, ms: 0 };
  }

  try {
    options?.onProgress?.({
      stage: 'S4',
      progress: 0.45,
      message: 'Đang xác định 16 điểm landmark giải phẫu...',
    });

    const posAttr = norm.geometry.getAttribute('position');
    const posArr = new Float32Array(posAttr.array as ArrayLike<number>);
    const compArr = norm.vertexComponentIds ?? null;
    const rigidIds = new Set(norm.rigidParts.map((p) => p.componentId));

    const landmarks = computeLandmarksMath(
      posArr,
      compArr,
      rigidIds,
      analysis,
      userOverrides,
      {
        mirrorEnforce: options?.mirrorEnforce,
        armsConfirmed: options?.armsConfirmed,
      }
    );

    const warnings: string[] = [];
    if (!landmarks.mirrorApplied && analysis.symmetryScore < 0.8) {
      warnings.push(
        `Độ đối xứng thấp (${Math.round(analysis.symmetryScore * 100)}%, bất đối xứng) — giữ nguyên landmark gốc thay vì ép đối xứng.`
      );
    }
    if (landmarks.needsArmsConfirmation && !landmarks.armsConfirmed) {
      warnings.push(
        `Tay ở tư thế "${landmarks.poseType}" (độ tin cậy vai/khuỷu/cổ tay thấp) — vui lòng kiểm tra các mốc màu cam rồi bấm "Xác nhận tay (arms_down)".`
      );
    }

    const pointConfs = Object.values(landmarks.points).map((p) => p.confidence);
    const minConf = pointConfs.reduce((a, b) => Math.min(a, b), 1);

    const result: StageResult<Landmarks> = {
      ok: true,
      confidence: Number(minConf.toFixed(3)),
      data: landmarks,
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
      errors: [err instanceof Error ? err.message : 'Lỗi tính toán landmark S4.'],
      ms: Number((performance.now() - t0).toFixed(2)),
    };
  }
}
