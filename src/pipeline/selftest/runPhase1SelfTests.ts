import * as THREE from 'three';
import { pipelineCache } from '../cache';
import { sanitizeObject3D, runS0SanitizeFromBuffer } from '../s0Sanitize';
import { runS1Normalize } from '../s1Normalize';
import { runS2Analyze } from '../s2Analyze';
import { runS3Capsule } from '../s3Capsule';
import { runS4Landmarks } from '../s4Landmarks';
import { runS5SkeletonFit } from '../s5SkeletonFit';
import type { CleanMesh, LandmarkName, NormalizedMesh } from '../types';
import {
  ALL_SYNTHETIC_TEST_IDS,
  disposeObject3DTree,
  generateSyntheticModel,
  type GroundTruthJoints,
  type SelfTestModelId,
} from './syntheticGenerator';

export type CheckStatus = 'PASS' | 'WARN' | 'FAIL' | 'NOT RUN';

export interface SelfTestRow {
  modelId: string;
  label: string;
  triCount: number;
  status: CheckStatus;
  stageMs: {
    s0: number;
    s1: number;
    s2: number;
    s3: number;
    s4: number;
    s5: number;
    total: number;
  };
  mainThreadBlockMs: number;
  heightMeters: number | null;
  minYMm: number | null;
  feetOffsetCm: number | null;
  orientationOk: boolean | null;
  upDetected: string | null;
  facingConf: number | null;
  capsuleRadiusCm: number | null;
  capsuleContained: number | null;
  capsuleOversize: number | null;
  proportion: string | null;
  poseType: string | null;
  hadSkeleton: boolean | null;
  landmarkErrorPct: number | null;
  symmetryErrorPct: number | null;
  boneCount: number | null;
  sanityPass: boolean | null;
  needsArmsConfirm: boolean | null;
  note: string;
}

export interface SelfTestSuiteResult {
  ranAt: string;
  rows: SelfTestRow[];
  passedCount: number;
  failedCount: number;
  notRunCount: number;
  allAcceptancePass: boolean;
  maxMainThreadBlockMs: number;
}

function makeMatrixTransformDot(mat: THREE.Matrix4, dir: THREE.Vector3, expected: THREE.Vector3): number {
  const rotMat = new THREE.Matrix3().setFromMatrix4(mat);
  const transformed = dir.clone().applyMatrix3(rotMat).normalize();
  return transformed.dot(expected);
}

function dist3(a: readonly number[], b: readonly number[]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function measureLandmarkErrorPct(
  points: Record<LandmarkName, { pos: [number, number, number] }>,
  truth: GroundTruthJoints,
  height: number,
  includeArms: boolean
): number {
  const checks: [LandmarkName, [number, number, number]][] = [
    ['hip_center', truth.hips],
    ['knee_l', truth.knee_l],
    ['knee_r', truth.knee_r],
    ['toe_l', truth.foot_l],
    ['toe_r', truth.foot_r],
  ];
  if (includeArms) {
    checks.push(
      ['shoulder_l', truth.shoulder_l],
      ['shoulder_r', truth.shoulder_r],
      ['wrist_l', truth.hand_l],
      ['wrist_r', truth.hand_r]
    );
  }
  let sumErr = 0;
  for (const [lmName, gtPos] of checks) {
    sumErr += dist3(points[lmName].pos, gtPos) / Math.max(0.1, height);
  }
  return Number(((sumErr / checks.length) * 100).toFixed(2));
}

/**
 * Measure main-thread event-loop stall using a short timer probe while running async worker tasks.
 * Only tracks event-loop drift when running inside a browser environment; returns 0 if unavailable.
 */
function startMainThreadStallProbe(): () => number {
  if (typeof window === 'undefined') {
    return () => 0;
  }
  let maxStall = 0;
  let last = performance.now();
  let active = true;
  const step = () => {
    if (!active) return;
    const now = performance.now();
    const gap = now - last - 16;
    if (gap > maxStall) maxStall = gap;
    last = now;
    window.setTimeout(step, 16);
  };
  const timer = window.setTimeout(step, 16);
  return () => {
    active = false;
    window.clearTimeout(timer);
    return Number(Math.max(0, maxStall).toFixed(2));
  };
}

export async function runPhase1SelfTests(options?: {
  includeMauTho?: boolean;
  mauThoBuffer?: ArrayBuffer | null;
  extraFiles?: { name: string; buffer: ArrayBuffer }[];
  useWorker?: boolean;
  onProgress?: (msg: string) => void;
}): Promise<SelfTestSuiteResult> {
  // Clear stage cache before benchmark so timings reflect real work
  pipelineCache.clear();

  const useWorker = options?.useWorker ?? true;
  const rows: SelfTestRow[] = [];
  const capsuleRadiusByModel = new Map<string, number>();

  const runOnClean = async (
    modelId: string,
    label: string,
    clean: CleanMesh,
    s0Ms: number,
    meta: {
      rawUp?: THREE.Vector3;
      rawForward?: THREE.Vector3;
      truthJointsMeters?: GroundTruthJoints;
      expectedProportion?: string;
      expectedPose?: string;
      expectHadSkeleton?: boolean;
      expectBrokenIssue?: boolean;
      baselineRadiusCompareId?: SelfTestModelId;
      checkPerfMainThread?: boolean;
    }
  ): Promise<SelfTestRow> => {
    let norm: NormalizedMesh | undefined;
    const tBlockStart = performance.now();
    const stopProbe = meta.checkPerfMainThread ? startMainThreadStallProbe() : null;

    const s1Res = await runS1Normalize(clean, { targetHeightMeters: 1.8 }, { useWorker });
    if (!s1Res.ok || !s1Res.data) {
      const stallMs = stopProbe ? stopProbe() : performance.now() - tBlockStart;
      clean.geometry.dispose();
      return {
        modelId,
        label,
        triCount: clean.triCount,
        status: 'FAIL',
        stageMs: { s0: s0Ms, s1: s1Res.ms, s2: 0, s3: 0, s4: 0, s5: 0, total: s0Ms + s1Res.ms },
        mainThreadBlockMs: stallMs,
        heightMeters: null,
        minYMm: null,
        feetOffsetCm: null,
        orientationOk: false,
        upDetected: null,
        facingConf: null,
        capsuleRadiusCm: null,
        capsuleContained: null,
        capsuleOversize: null,
        proportion: null,
        poseType: null,
        hadSkeleton: clean.hadSkeleton,
        landmarkErrorPct: null,
        symmetryErrorPct: null,
        boneCount: null,
        sanityPass: null,
        needsArmsConfirm: null,
        note: s1Res.errors.join(' ') || 'Lỗi S1 Normalize',
      };
    }
    norm = s1Res.data;

    const s3Res = await runS3Capsule(norm, undefined, { useWorker });
    if (!s3Res.ok || !s3Res.data) {
      const stallMs = stopProbe ? stopProbe() : performance.now() - tBlockStart;
      clean.geometry.dispose();
      norm.geometry.dispose();
      return {
        modelId,
        label,
        triCount: clean.triCount,
        status: 'FAIL',
        stageMs: {
          s0: s0Ms,
          s1: s1Res.ms,
          s2: 0,
          s3: s3Res.ms,
          s4: 0,
          s5: 0,
          total: Number((s0Ms + s1Res.ms + s3Res.ms).toFixed(2)),
        },
        mainThreadBlockMs: stallMs,
        heightMeters: norm.heightMeters,
        minYMm: norm.minY * 1000,
        feetOffsetCm: Math.hypot(norm.feetCenterXZ[0], norm.feetCenterXZ[1]) * 100,
        orientationOk: null,
        upDetected: norm.upAxisDetected,
        facingConf: norm.facingConfidence,
        capsuleRadiusCm: null,
        capsuleContained: null,
        capsuleOversize: null,
        proportion: null,
        poseType: null,
        hadSkeleton: clean.hadSkeleton,
        landmarkErrorPct: null,
        symmetryErrorPct: null,
        boneCount: null,
        sanityPass: null,
        needsArmsConfirm: null,
        note: s3Res.errors.join(' ') || 'Lỗi S3 Capsule',
      };
    }

    const s2Res = await runS2Analyze(norm, s3Res.data.analysis, { useWorker });
    const fullAnalysis = s2Res.data ?? s3Res.data.analysis;
    const s4Res = await runS4Landmarks(norm, fullAnalysis);
    const landmarks = s4Res.data;
    const s5Res = landmarks ? await runS5SkeletonFit(norm, fullAnalysis, landmarks) : null;
    const fit = s5Res?.data;

    const probeStall = stopProbe ? stopProbe() : Number((performance.now() - tBlockStart).toFixed(2));
    const mainThreadBlockMs =
      typeof window !== 'undefined' && useWorker
        ? probeStall
        : Number((s1Res.ms + s3Res.ms + s2Res.ms + s4Res.ms + (s5Res?.ms ?? 0)).toFixed(2));

    const totalMs = Number(
      (s0Ms + s1Res.ms + s3Res.ms + s2Res.ms + s4Res.ms + (s5Res?.ms ?? 0)).toFixed(2)
    );

    const { capsule } = s3Res.data;
    const analysis = fullAnalysis;
    capsuleRadiusByModel.set(modelId, capsule.radius);

    const heightErr = Math.abs(norm.heightMeters - 1.8) / 1.8;
    const minYMm = Math.abs(norm.minY * 1000);
    const feetOffsetCm = Math.hypot(norm.feetCenterXZ[0], norm.feetCenterXZ[1]) * 100;

    let orientationOk: boolean | null = null;
    if (meta.rawUp && meta.rawForward) {
      const upDot = makeMatrixTransformDot(norm.transformApplied, meta.rawUp, new THREE.Vector3(0, 1, 0));
      const fwdDot = makeMatrixTransformDot(
        norm.transformApplied,
        meta.rawForward,
        new THREE.Vector3(0, 0, 1)
      );
      orientationOk = upDot >= 0.96 && fwdDot >= 0.96;
    } else {
      orientationOk = Number.isFinite(norm.facingConfidence);
    }

    const capHeightDiff = Math.abs(capsule.height - norm.heightMeters) / Math.max(0.01, norm.heightMeters);
    const notes: string[] = [];
    let status: CheckStatus = 'PASS';

    if (heightErr > 0.005) {
      status = 'FAIL';
      notes.push(`Chiều cao ${norm.heightMeters.toFixed(3)}m lệch > 0.5%`);
    }
    if (minYMm > 1.0) {
      status = 'FAIL';
      notes.push(`minY = ${minYMm.toFixed(2)}mm > 1mm`);
    }
    if (feetOffsetCm > 1.0) {
      status = 'FAIL';
      notes.push(`Tâm chân lệch ${feetOffsetCm.toFixed(2)}cm > 1cm`);
    }
    if (orientationOk === false) {
      status = 'FAIL';
      notes.push(`Hướng sai (${norm.upAxisDetected}, conf=${norm.facingConfidence})`);
    }
    if (capHeightDiff > 0.01) {
      status = 'FAIL';
      notes.push(`Chiều cao capsule lệch ${(capHeightDiff * 100).toFixed(2)}% > 1%`);
    }
    if (capsule.containedRatio < 0.95) {
      status = 'FAIL';
      notes.push(`contained ${(capsule.containedRatio * 100).toFixed(1)}% < 95%`);
    }
    if (capsule.oversizeRatio > 1.3) {
      status = 'FAIL';
      notes.push(`oversize ${capsule.oversizeRatio.toFixed(2)} > 1.3`);
    }
    if (meta.baselineRadiusCompareId) {
      const baseR = capsuleRadiusByModel.get(meta.baselineRadiusCompareId);
      if (baseR && Math.abs(capsule.radius - baseR) / baseR > 0.05) {
        status = 'FAIL';
        notes.push(
          `Kiếm/tay đổi bán kính ${((Math.abs(capsule.radius - baseR) / baseR) * 100).toFixed(1)}% > 5%`
        );
      } else if (baseR) {
        notes.push(
          `Đổi bán kính so với ${meta.baselineRadiusCompareId}: ${((Math.abs(capsule.radius - baseR) / baseR) * 100).toFixed(2)}%`
        );
      }
    }
    if (meta.expectHadSkeleton && !clean.hadSkeleton) {
      status = 'FAIL';
      notes.push('Không phát hiện skeleton sẵn có');
    }
    if (meta.expectedProportion && analysis.proportion !== meta.expectedProportion) {
      status = 'FAIL';
      notes.push(`Nhận diện tỉ lệ "${analysis.proportion}" ≠ "${meta.expectedProportion}"`);
    }
    if (meta.expectedPose && analysis.poseType !== meta.expectedPose) {
      status = 'FAIL';
      notes.push(`Nhận diện pose "${analysis.poseType}" ≠ "${meta.expectedPose}"`);
    }

    // Phase P2 checks
    let landmarkErrorPct: number | null = null;
    const symmetryErrorPct = landmarks ? Number((landmarks.symmetryError * 100).toFixed(2)) : null;

    if (!s2Res.ok || !s4Res.ok || !landmarks || !fit) {
      status = 'FAIL';
      notes.push('Thiếu kết quả S2/S4/S5');
    } else {
      if (fit.bones.length !== 20) {
        status = 'FAIL';
        notes.push(`Số xương ${fit.bones.length} ≠ 20`);
      }
      if (!fit.sanityPassed) {
        status = 'FAIL';
        const failMsg = fit.sanityChecks
          .filter((c) => c.status === 'FAIL')
          .map((c) => c.id)
          .join(',');
        notes.push(`Sanity S5 FAIL (${failMsg})`);
      }
      if (analysis.symmetryScore >= 0.8 && landmarks.symmetryError > 0.015) {
        status = 'FAIL';
        notes.push(`Sai lệch đối xứng ${(landmarks.symmetryError * 100).toFixed(2)}% > 1.5%`);
      }
      if (meta.expectedPose === 'arms_down') {
        if (!landmarks.needsArmsConfirmation) {
          status = 'FAIL';
          notes.push('arms_down không yêu cầu xác nhận tay');
        }
        const armConfs = [
          landmarks.points.shoulder_l.confidence,
          landmarks.points.elbow_l.confidence,
          landmarks.points.wrist_l.confidence,
        ];
        if (Math.max(...armConfs) >= 0.7) {
          status = 'FAIL';
          notes.push('arms_down không hạ confidence tay < 0.7');
        }
      }
      if (meta.truthJointsMeters && meta.expectedPose !== 'arms_down') {
        landmarkErrorPct = measureLandmarkErrorPct(
          landmarks.points,
          meta.truthJointsMeters,
          norm.heightMeters,
          true
        );
        const maxAllowedPct = analysis.proportion === 'chibi' ? 4.0 : 3.0;
        if (landmarkErrorPct > maxAllowedPct) {
          status = 'FAIL';
          notes.push(`Sai số landmark ${landmarkErrorPct}% > ${maxAllowedPct}%`);
        }
      } else if (meta.truthJointsMeters) {
        landmarkErrorPct = measureLandmarkErrorPct(
          landmarks.points,
          meta.truthJointsMeters,
          norm.heightMeters,
          false
        );
      }
    }

    if (meta.expectBrokenIssue) {
      const hasZeroOrFewBones = (clean.existingBones?.length ?? 0) <= 4;
      if (!clean.hadSkeleton && !hasZeroOrFewBones) {
        status = 'FAIL';
        notes.push('Không phát hiện lỗi xương ở mẫu broken');
      } else {
        notes.push('Phát hiện xương lỗi/trùng (sẽ chấm Fail ở P4 Doctor)');
      }
    }
    if (meta.checkPerfMainThread && typeof window !== 'undefined' && useWorker && mainThreadBlockMs > 100) {
      status = 'FAIL';
      notes.push(`Chặn main-thread ${mainThreadBlockMs.toFixed(1)}ms > 100ms`);
    }

    if (notes.length === 0) {
      notes.push(
        `${analysis.proportion}, pose=${analysis.poseType}, 20 bones, sym=${symmetryErrorPct ?? 0}%`
      );
    }

    clean.geometry.dispose();
    norm.geometry.dispose();

    return {
      modelId,
      label,
      triCount: clean.triCount,
      status,
      stageMs: {
        s0: s0Ms,
        s1: s1Res.ms,
        s2: s2Res.ms,
        s3: s3Res.ms,
        s4: s4Res.ms,
        s5: s5Res?.ms ?? 0,
        total: totalMs,
      },
      mainThreadBlockMs,
      heightMeters: norm.heightMeters,
      minYMm: Number(minYMm.toFixed(3)),
      feetOffsetCm: Number(feetOffsetCm.toFixed(3)),
      orientationOk,
      upDetected: norm.upAxisDetected,
      facingConf: norm.facingConfidence,
      capsuleRadiusCm: Number((capsule.radius * 100).toFixed(1)),
      capsuleContained: Number((capsule.containedRatio * 100).toFixed(1)),
      capsuleOversize: capsule.oversizeRatio,
      proportion: analysis.proportion,
      poseType: analysis.poseType,
      hadSkeleton: clean.hadSkeleton,
      landmarkErrorPct,
      symmetryErrorPct,
      boneCount: fit?.bones.length ?? null,
      sanityPass: fit?.sanityPassed ?? null,
      needsArmsConfirm: landmarks?.needsArmsConfirmation ?? null,
      note: notes.join(' · '),
    };
  };

  for (const id of ALL_SYNTHETIC_TEST_IDS) {
    options?.onProgress?.(`Đang chạy kiểm thử P1+P2: ${id}...`);
    const fixture = generateSyntheticModel(id);
    const s0Res = await sanitizeObject3D(fixture.group, id, {
      inputHash: `selftest_${id}_v1`,
      useWorker,
    });
    disposeObject3DTree(fixture.group);

    if (!s0Res.ok || !s0Res.data) {
      rows.push({
        modelId: id,
        label: fixture.label,
        triCount: 0,
        status: 'FAIL',
        stageMs: { s0: s0Res.ms, s1: 0, s2: 0, s3: 0, s4: 0, s5: 0, total: s0Res.ms },
        mainThreadBlockMs: s0Res.ms,
        heightMeters: null,
        minYMm: null,
        feetOffsetCm: null,
        orientationOk: null,
        upDetected: null,
        facingConf: null,
        capsuleRadiusCm: null,
        capsuleContained: null,
        capsuleOversize: null,
        proportion: null,
        poseType: null,
        hadSkeleton: null,
        landmarkErrorPct: null,
        symmetryErrorPct: null,
        boneCount: null,
        sanityPass: null,
        needsArmsConfirm: null,
        note: s0Res.errors.join(' ') || 'S0 thất bại',
      });
      continue;
    }

    const row = await runOnClean(id, fixture.label, s0Res.data, s0Res.ms, {
      rawUp: fixture.rawUp,
      rawForward: fixture.rawForward,
      truthJointsMeters: fixture.truthJointsMeters,
      expectedProportion: fixture.expectedProportion,
      expectedPose: fixture.expectedPose,
      expectHadSkeleton: fixture.expectHadSkeleton,
      expectBrokenIssue: fixture.expectBrokenIssue,
      baselineRadiusCompareId: fixture.baselineRadiusCompareId,
      checkPerfMainThread: id === 'perf_50k',
    });
    rows.push(row);
  }

  // Real model slot: public/testdata/mau_tho.glb
  if (options?.includeMauTho !== false) {
    let buffer: ArrayBuffer | null = options?.mauThoBuffer ?? null;
    let fetchReason = '';
    if (!buffer && typeof fetch !== 'undefined' && typeof window !== 'undefined') {
      try {
        options?.onProgress?.('Đang nạp /testdata/mau_tho.glb...');
        const resp = await fetch('/testdata/mau_tho.glb');
        if (resp.ok) {
          const ct = resp.headers.get('content-type') || '';
          if (ct.includes('text/html')) {
            fetchReason = 'Server trả về HTML thay vì file GLB.';
          } else {
            buffer = await resp.arrayBuffer();
          }
        } else {
          fetchReason = `HTTP ${resp.status} khi tải /testdata/mau_tho.glb`;
        }
      } catch (err) {
        fetchReason = err instanceof Error ? err.message : 'Không tải được /testdata/mau_tho.glb';
      }
    } else if (!buffer) {
      fetchReason = 'Không có buffer mau_tho.glb trong môi trường kiểm thử này.';
    }

    if (!buffer) {
      rows.push({
        modelId: 'mau_tho',
        label: '11. mau_tho.glb (Model AI thật)',
        triCount: 0,
        status: 'NOT RUN',
        stageMs: { s0: 0, s1: 0, s2: 0, s3: 0, s4: 0, s5: 0, total: 0 },
        mainThreadBlockMs: 0,
        heightMeters: null,
        minYMm: null,
        feetOffsetCm: null,
        orientationOk: null,
        upDetected: null,
        facingConf: null,
        capsuleRadiusCm: null,
        capsuleContained: null,
        capsuleOversize: null,
        proportion: null,
        poseType: null,
        hadSkeleton: null,
        landmarkErrorPct: null,
        symmetryErrorPct: null,
        boneCount: null,
        sanityPass: null,
        needsArmsConfirm: null,
        note: fetchReason || 'Không tìm thấy public/testdata/mau_tho.glb',
      });
    } else {
      const s0Res = await runS0SanitizeFromBuffer(buffer, 'mau_tho.glb', { useWorker });
      if (!s0Res.ok || !s0Res.data) {
        rows.push({
          modelId: 'mau_tho',
          label: '11. mau_tho.glb (Model AI thật)',
          triCount: 0,
          status: 'FAIL',
          stageMs: { s0: s0Res.ms, s1: 0, s2: 0, s3: 0, s4: 0, s5: 0, total: s0Res.ms },
          mainThreadBlockMs: 0,
          heightMeters: null,
          minYMm: null,
          feetOffsetCm: null,
          orientationOk: null,
          upDetected: null,
          facingConf: null,
          capsuleRadiusCm: null,
          capsuleContained: null,
          capsuleOversize: null,
          proportion: null,
          poseType: null,
          hadSkeleton: null,
          landmarkErrorPct: null,
          symmetryErrorPct: null,
          boneCount: null,
          sanityPass: null,
          needsArmsConfirm: null,
          note: s0Res.errors.join(' '),
        });
      } else {
        const row = await runOnClean(
          'mau_tho',
          '11. mau_tho.glb (Model AI thật)',
          s0Res.data,
          s0Res.ms,
          { checkPerfMainThread: true }
        );
        rows.push(row);
      }
    }
  }

  // Extra real files ("Thêm model thật")
  for (const extra of options?.extraFiles ?? []) {
    options?.onProgress?.(`Đang kiểm thử ${extra.name}...`);
    const s0Res = await runS0SanitizeFromBuffer(extra.buffer, extra.name, { useWorker });
    if (!s0Res.ok || !s0Res.data) {
      rows.push({
        modelId: `user_${extra.name}`,
        label: `Model người dùng: ${extra.name}`,
        triCount: 0,
        status: 'FAIL',
        stageMs: { s0: s0Res.ms, s1: 0, s2: 0, s3: 0, s4: 0, s5: 0, total: s0Res.ms },
        mainThreadBlockMs: 0,
        heightMeters: null,
        minYMm: null,
        feetOffsetCm: null,
        orientationOk: null,
        upDetected: null,
        facingConf: null,
        capsuleRadiusCm: null,
        capsuleContained: null,
        capsuleOversize: null,
        proportion: null,
        poseType: null,
        hadSkeleton: null,
        landmarkErrorPct: null,
        symmetryErrorPct: null,
        boneCount: null,
        sanityPass: null,
        needsArmsConfirm: null,
        note: s0Res.errors.join(' '),
      });
    } else {
      rows.push(
        await runOnClean(`user_${extra.name}`, `Model: ${extra.name}`, s0Res.data, s0Res.ms, {
          checkPerfMainThread: true,
        })
      );
    }
  }

  const passedCount = rows.filter((r) => r.status === 'PASS').length;
  const failedCount = rows.filter((r) => r.status === 'FAIL').length;
  const notRunCount = rows.filter((r) => r.status === 'NOT RUN').length;
  const maxMainThreadBlockMs = rows.reduce(
    (max, r) => (r.mainThreadBlockMs > max ? r.mainThreadBlockMs : max),
    0
  );

  return {
    ranAt: new Date().toISOString(),
    rows,
    passedCount,
    failedCount,
    notRunCount,
    allAcceptancePass: failedCount === 0 && passedCount >= ALL_SYNTHETIC_TEST_IDS.length,
    maxMainThreadBlockMs: Number(maxMainThreadBlockMs.toFixed(2)),
  };
}

export type { SelfTestModelId };
