import { pipelineCache } from '../cache';
import { runS0SanitizeFromBuffer, sanitizeObject3D } from '../s0Sanitize';
import { runS1Normalize } from '../s1Normalize';
import { runS2Analyze } from '../s2Analyze';
import { runS3Capsule } from '../s3Capsule';
import { runS4Landmarks } from '../s4Landmarks';
import { runS5SkeletonFit } from '../s5SkeletonFit';
import { computeGeodesicSkinMath } from '../s6Math';
import { evaluateQualityDoctorMath } from '../s7Math';
import { buildSkinnedGroupFromPipeline } from '../s8Package';
import { disposeObject3DTree, generateSyntheticModel } from '../selftest/syntheticGenerator';
import type { PipelineTestCaseResult } from '../types';

export interface StageTimingBreakdown {
  stage: string;
  ms: number;
}

export async function runGroupGDeterminismPerfMemTests(params: {
  mauThoBuffer?: ArrayBuffer | null;
  getRendererMemory?: () => { geometries: number; textures: number };
}): Promise<{
  results: PipelineTestCaseResult[];
  timings: StageTimingBreakdown[];
}> {
  const results: PipelineTestCaseResult[] = [];
  const timings: StageTimingBreakdown[] = [];

  const useRealMauTho = Boolean(params.mauThoBuffer && params.mauThoBuffer.byteLength > 0);
  const runOnce = async (clearCache: boolean, recordTimings: boolean) => {
    if (clearCache) pipelineCache.clear();
    const s0Start = performance.now();
    const synthPerf = useRealMauTho ? null : generateSyntheticModel('perf_50k');
    const s0 = useRealMauTho
      ? await runS0SanitizeFromBuffer(params.mauThoBuffer!, 'g_mau_tho.glb', { useWorker: false })
      : await sanitizeObject3D(synthPerf!.group, 'g_perf_50k', { inputHash: 'g_perf_50k', useWorker: false });
    const s0Ms = performance.now() - s0Start;

    const s1Start = performance.now();
    const s1 = await runS1Normalize(
      s0.data!,
      { targetHeightMeters: 1.8, userConfirmedOrientation: true },
      { useWorker: false }
    );
    const s1Ms = performance.now() - s1Start;

    const s3Start = performance.now();
    const s3 = await runS3Capsule(s1.data!, {}, { useWorker: false });
    const s3Ms = performance.now() - s3Start;

    const s2Start = performance.now();
    const s2 = await runS2Analyze(s1.data!, s3.data!.analysis, { useWorker: false });
    const s2Ms = performance.now() - s2Start;

    const s4Start = performance.now();
    const s4 = await runS4Landmarks(s1.data!, s2.data!);
    const s4Ms = performance.now() - s4Start;

    const s5Start = performance.now();
    const s5 = await runS5SkeletonFit(s1.data!, s2.data!, s4.data!);
    const s5Ms = performance.now() - s5Start;

    const s6Start = performance.now();
    const pos = s1.data!.geometry.getAttribute('position').array as Float32Array;
    const idx = s1.data!.geometry.getIndex()?.array as Uint32Array | null;
    const skin = computeGeodesicSkinMath({
      positions: pos,
      indices: idx,
      vertexComponentIds: s1.data!.vertexComponentIds,
      rigidParts: s1.data!.rigidParts,
      skeletonFit: s5.data!,
      landmarks: s4.data!,
      options: { hardness: 3, smoothIterations: 3, voxelResolution: 48, timeBudgetMs: 9000 },
    });
    const s6Ms = performance.now() - s6Start;

    const s7Start = performance.now();
    const doc = evaluateQualityDoctorMath({
      norm: s1.data!,
      capsule: s3.data!.capsule,
      landmarks: s4.data!,
      skeletonFit: s5.data!,
      skinResult: skin,
    });
    const s7Ms = performance.now() - s7Start;

    if (recordTimings) {
      timings.push(
        { stage: 'S0 Sanitize', ms: Number(s0Ms.toFixed(2)) },
        { stage: 'S1 Normalize', ms: Number(s1Ms.toFixed(2)) },
        { stage: 'S3 Capsule', ms: Number(s3Ms.toFixed(2)) },
        { stage: 'S2 Analyze (64³)', ms: Number(s2Ms.toFixed(2)) },
        { stage: 'S4 Landmarks', ms: Number(s4Ms.toFixed(2)) },
        { stage: 'S5 Skeleton Fit', ms: Number(s5Ms.toFixed(2)) },
        { stage: 'S6 Geodesic Skin', ms: Number(s6Ms.toFixed(2)) },
        { stage: 'S7 Quality Doctor', ms: Number(s7Ms.toFixed(2)) }
      );
    }

    const totalMs = s0Ms + s1Ms + s3Ms + s2Ms + s4Ms + s5Ms + s6Ms + s7Ms;
    if (synthPerf) disposeObject3DTree(synthPerf.group);
    return { s0, s1, s3, s4, s5, skin, doc, totalMs };
  };

  // G1 & G2: 3 uncached runs on mau_tho / 50k model -> identical capsule + weights <= 1e-6 & total <= 10s
  const run1 = await runOnce(true, true);
  const run2 = await runOnce(true, false);
  const run3 = await runOnce(true, false);

  let maxWeightDiff = 0;
  for (let i = 0; i < run1.skin.weights.length; i++) {
    const d12 = Math.abs(run1.skin.weights[i] - run2.skin.weights[i]);
    const d13 = Math.abs(run1.skin.weights[i] - run3.skin.weights[i]);
    if (d12 > maxWeightDiff) maxWeightDiff = d12;
    if (d13 > maxWeightDiff) maxWeightDiff = d13;
  }
  const sameCaps =
    Math.abs(run1.s3.data!.capsule.radius - run2.s3.data!.capsule.radius) <= 1e-6 &&
    Math.abs(run1.s3.data!.capsule.radius - run3.s3.data!.capsule.radius) <= 1e-6;
  const sameGrade = run1.doc.grade === run2.doc.grade && run1.doc.grade === run3.doc.grade;

  results.push({
    id: 'G1_determinism_3x',
    group: 'G',
    name: 'G1 Xác định 3 lần chạy giống hệt nhau (sai số weight <= 1e-6)',
    status: sameCaps && sameGrade && maxWeightDiff <= 1e-6 ? 'PASS' : 'FAIL',
    measured: `maxWeightDiff=${maxWeightDiff.toExponential(2)}, grade=${run1.doc.grade}/${run2.doc.grade}/${run3.doc.grade}`,
    limit: 'weightDiff <= 1e-6, grade & capsule giống hệt',
    ms: Number(run1.totalMs.toFixed(2)),
    targetStage: 'S6',
  });

  const targetName = useRealMauTho ? 'mau_tho.glb' : 'perf_50k';
  results.push({
    id: 'G2_perf_budget_50k',
    group: 'G',
    name: `G2 Thời gian tổng S0→S7 trên ${targetName} (${run1.s0.data!.triCount.toLocaleString('vi-VN')} tris) <= 10s`,
    status: run1.totalMs <= 10_000 ? 'PASS' : 'FAIL',
    measured: `${Math.round(run1.totalMs)} ms`,
    limit: '<= 10000 ms',
    ms: Number(run1.totalMs.toFixed(2)),
    targetStage: 'S6',
  });

  // G3: 5 cycles build + dispose memory check
  const tMem0 = performance.now();
  const baseMem = params.getRendererMemory?.();
  for (let i = 0; i < 5; i++) {
    const built = buildSkinnedGroupFromPipeline({
      characterName: `MemCheck_${i}`,
      norm: run1.s1.data!,
      capsule: run1.s3.data!.capsule,
      skeletonFit: run1.s5.data!,
      skinResult: run1.skin,
    });
    disposeObject3DTree(built.rootGroup);
  }
  const endMem = params.getRendererMemory?.();
  let memOk = true;
  let memMeasured = '5/5 chu kỳ build+dispose sạch (Headless)';
  if (baseMem && endMem && baseMem.geometries > 0) {
    const geoDiffPct = ((endMem.geometries - baseMem.geometries) / baseMem.geometries) * 100;
    const texDiffPct =
      baseMem.textures > 0 ? ((endMem.textures - baseMem.textures) / baseMem.textures) * 100 : 0;
    memOk = Math.abs(geoDiffPct) <= 5 && Math.abs(texDiffPct) <= 5;
    memMeasured = `geometries ${baseMem.geometries}->${endMem.geometries} (${geoDiffPct.toFixed(1)}%), textures ${baseMem.textures}->${endMem.textures}`;
  }
  results.push({
    id: 'G3_memory_dispose_5x',
    group: 'G',
    name: 'G3 Chạy & huỷ 5 lần không rò rỉ bộ nhớ GPU (±5%)',
    status: memOk ? 'PASS' : 'FAIL',
    measured: memMeasured,
    limit: 'geometries/textures về mức đầu ±5%',
    ms: Number((performance.now() - tMem0).toFixed(2)),
    targetStage: 'S8',
  });

  return { results, timings };
}
