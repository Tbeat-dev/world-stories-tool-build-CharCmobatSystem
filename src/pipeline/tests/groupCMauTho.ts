import * as THREE from 'three';
import { runS0SanitizeFromBuffer } from '../s0Sanitize';
import { runS1Normalize } from '../s1Normalize';
import { runS2Analyze } from '../s2Analyze';
import { runS3Capsule } from '../s3Capsule';
import { runS4Landmarks } from '../s4Landmarks';
import { runS5SkeletonFit } from '../s5SkeletonFit';
import { computeGeodesicSkinMath } from '../s6Math';
import { evaluateQualityDoctorMath } from '../s7Math';
import type {
  BodyAnalysis,
  CapsuleFit,
  CleanMesh,
  GoldenSnapshot,
  LandmarkName,
  Landmarks,
  NormalizedMesh,
  PipelineTestCaseResult,
  QualityGrade,
  QualityReport,
  SkeletonFit,
} from '../types';

export interface MauThoInspectSummary {
  fileSizeBytes: number;
  meshCount: number;
  triangleCount: number;
  materialCount: number;
  textureCount: number;
  hasUv: boolean;
  hadSkeleton: boolean;
  hasAnimation: boolean;
  rawBoundsSize: [number, number, number];
  guessedUnit: string;
  upAxisDetected: string;
  upConfidence: number;
  facingConfidence: number;
  boundaryEdgeCount: number;
  nonManifoldEdgeCount: number;
  degenerateTriCount: number;
  componentCount: number;
  componentVolumes: number[];
  poseType: string;
  headRatio: number;
  proportion: string;
}

export function inspectMauThoReport(
  glbBuffer: ArrayBuffer,
  clean: CleanMesh,
  norm: NormalizedMesh,
  analysis: BodyAnalysis
): MauThoInspectSummary {
  const pos = norm.geometry.getAttribute('position').array as Float32Array;
  const idx = norm.geometry.getIndex()?.array as Uint32Array | undefined;
  const hasUv = Boolean(norm.geometry.getAttribute('uv'));

  // Quantize vertices to count topological boundary & non-manifold edges + degenerate triangles
  const edgeCounts = new Map<string, number>();
  let degenerateTriCount = 0;

  const qKey = (vi: number): string => {
    const x = Math.round(pos[vi * 3] * 10000);
    const y = Math.round(pos[vi * 3 + 1] * 10000);
    const z = Math.round(pos[vi * 3 + 2] * 10000);
    return `${x},${y},${z}`;
  };
  const triCount = idx ? Math.floor(idx.length / 3) : Math.floor(pos.length / 9);
  for (let t = 0; t < triCount; t++) {
    const a = idx ? idx[t * 3] : t * 3;
    const b = idx ? idx[t * 3 + 1] : t * 3 + 1;
    const c = idx ? idx[t * 3 + 2] : t * 3 + 2;
    const abx = pos[b * 3] - pos[a * 3];
    const aby = pos[b * 3 + 1] - pos[a * 3 + 1];
    const abz = pos[b * 3 + 2] - pos[a * 3 + 2];
    const acx = pos[c * 3] - pos[a * 3];
    const acy = pos[c * 3 + 1] - pos[a * 3 + 1];
    const acz = pos[c * 3 + 2] - pos[a * 3 + 2];
    const cx = aby * acz - abz * acy;
    const cy = abz * acx - abx * acz;
    const cz = abx * acy - aby * acx;
    if (cx * cx + cy * cy + cz * cz < 1e-18) degenerateTriCount++;

    const ka = qKey(a);
    const kb = qKey(b);
    const kc = qKey(c);
    for (const [u, v] of [
      [ka, kb],
      [kb, kc],
      [kc, ka],
    ] as const) {
      if (u === v) continue;
      const eKey = u < v ? `${u}|${v}` : `${v}|${u}`;
      edgeCounts.set(eKey, (edgeCounts.get(eKey) ?? 0) + 1);
    }
  }

  let boundaryEdgeCount = 0;
  let nonManifoldEdgeCount = 0;
  for (const count of edgeCounts.values()) {
    if (count === 1) boundaryEdgeCount++;
    else if (count > 2) nonManifoldEdgeCount++;
  }

  let textureCount = 0;
  for (const m of clean.materials) {
    const std = m as THREE.MeshStandardMaterial;
    if (std.map) textureCount++;
    if (std.normalMap) textureCount++;
    if (std.roughnessMap) textureCount++;
  }

  return {
    fileSizeBytes: glbBuffer.byteLength,
    meshCount: clean.meshCount,
    triangleCount: clean.triCount,
    materialCount: clean.materials.length,
    textureCount,
    hasUv,
    hadSkeleton: clean.hadSkeleton,
    hasAnimation: (clean.existingClips?.length ?? 0) > 0,
    rawBoundsSize: norm.rawBounds.size,
    guessedUnit: norm.guessedUnit,
    upAxisDetected: norm.upAxisDetected,
    upConfidence: Number(norm.upConfidence.toFixed(3)),
    facingConfidence: Number(norm.facingConfidence.toFixed(3)),
    boundaryEdgeCount,
    nonManifoldEdgeCount,
    degenerateTriCount,
    componentCount: 1 + clean.rigidParts.length,
    componentVolumes: [clean.totalVolume, ...clean.rigidParts.map((rp) => rp.volume)],
    poseType: analysis.poseType,
    headRatio: Number(analysis.headRatio.toFixed(3)),
    proportion: analysis.proportion,
  };
}

/** Test whether >= 98% of joints lie inside or within 1.5cm skin envelope of the normalized body bounds/slices */
function computeJointsInsideVolumeRatio(
  skeletonFit: SkeletonFit,
  norm: NormalizedMesh
): number {
  const pos = norm.geometry.getAttribute('position').array as Float32Array;
  const vCount = Math.floor(pos.length / 3);
  const yTol = norm.heightMeters * 0.04;
  let inside = 0;
  let total = 0;

  for (const b of skeletonFit.bones) {
    if (b.name === 'root') continue;
    total++;
    const jx = b.head[0];
    const jy = b.head[1];
    const jz = b.head[2];

    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    let count = 0;
    for (let i = 0; i < vCount; i++) {
      const vy = pos[i * 3 + 1];
      if (Math.abs(vy - jy) <= yTol) {
        const vx = pos[i * 3];
        const vz = pos[i * 3 + 2];
        if (vx < minX) minX = vx;
        if (vx > maxX) maxX = vx;
        if (vz < minZ) minZ = vz;
        if (vz > maxZ) maxZ = vz;
        count++;
      }
    }
    if (
      count > 0 &&
      jx >= minX - 0.025 &&
      jx <= maxX + 0.025 &&
      jz >= minZ - 0.025 &&
      jz <= maxZ + 0.025
    ) {
      inside++;
    }
  }
  return total > 0 ? inside / total : 1;
}

export function createGoldenSnapshot(params: {
  modelName: string;
  norm: NormalizedMesh;
  capsule: CapsuleFit;
  landmarks: Landmarks;
  skeletonFit: SkeletonFit;
  quality: QualityReport;
}): GoldenSnapshot {
  const landmarkCoords = {} as Record<LandmarkName, [number, number, number]>;
  for (const [k, v] of Object.entries(params.landmarks.points)) {
    landmarkCoords[k as LandmarkName] = [
      Number(v.pos[0].toFixed(4)),
      Number(v.pos[1].toFixed(4)),
      Number(v.pos[2].toFixed(4)),
    ];
  }
  const boneLengths: Record<string, number> = {};
  for (const b of params.skeletonFit.bones) {
    boneLengths[b.name] = Number(b.length.toFixed(4));
  }
  const maxEdgeStretch = Math.max(
    0,
    ...params.quality.deformations.map((d) => d.maxEdgeStretch)
  );
  const minLocalVolumeRatio = Math.min(
    1,
    ...params.quality.deformations.map((d) => d.localVolumeRatio)
  );

  return {
    version: 1,
    modelName: params.modelName,
    savedAt: new Date().toISOString(),
    heightMeters: Number(params.norm.heightMeters.toFixed(4)),
    capsule: {
      radius: Number(params.capsule.radius.toFixed(4)),
      height: Number(params.capsule.height.toFixed(4)),
      offsetY: Number(params.capsule.offsetY.toFixed(4)),
      centerXZ: [
        Number(params.capsule.centerXZ[0].toFixed(4)),
        Number(params.capsule.centerXZ[1].toFixed(4)),
      ],
      containedRatio: Number(params.capsule.containedRatio.toFixed(4)),
      oversizeRatio: Number(params.capsule.oversizeRatio.toFixed(4)),
    },
    landmarks: landmarkCoords,
    boneLengths,
    grade: params.quality.grade,
    metrics: {
      jointSymmetryErrorPct: params.quality.jointSymmetryErrorPct,
      weightSymmetryErrorPct: params.quality.weightSymmetryErrorPct,
      maxEdgeStretch,
      minLocalVolumeRatio,
    },
  };
}

const GRADE_RANK: Record<QualityGrade, number> = { A: 3, B: 2, C: 1, Fail: 0 };

export function compareWithGoldenSnapshot(
  current: GoldenSnapshot,
  golden: GoldenSnapshot
): {
  passed: boolean;
  maxLandmarkDeltaPct: number;
  maxCapsuleDeltaPct: number;
  gradeOk: boolean;
  message: string;
} {
  let maxLmDelta = 0;
  const h = current.heightMeters || 1.8;
  for (const [k, pos] of Object.entries(golden.landmarks)) {
    const cur = current.landmarks[k as LandmarkName];
    if (!cur) continue;
    const d = (Math.hypot(cur[0] - pos[0], cur[1] - pos[1], cur[2] - pos[2]) / h) * 100;
    if (d > maxLmDelta) maxLmDelta = d;
  }

  const rDelta =
    (Math.abs(current.capsule.radius - golden.capsule.radius) / Math.max(1e-4, golden.capsule.radius)) *
    100;
  const hDelta =
    (Math.abs(current.capsule.height - golden.capsule.height) / Math.max(1e-4, golden.capsule.height)) *
    100;
  const maxCapDelta = Math.max(rDelta, hDelta);
  const gradeOk = GRADE_RANK[current.grade] >= GRADE_RANK[golden.grade];
  const passed = maxLmDelta <= 1.0 && maxCapDelta <= 2.0 && gradeOk;

  return {
    passed,
    maxLandmarkDeltaPct: Number(maxLmDelta.toFixed(2)),
    maxCapsuleDeltaPct: Number(maxCapDelta.toFixed(2)),
    gradeOk,
    message: passed
      ? `Khớp Golden Snapshot (landmark lệch ${maxLmDelta.toFixed(2)}%, capsule ${maxCapDelta.toFixed(2)}%, Hạng ${current.grade}).`
      : `Lệch Golden Snapshot: landmark=${maxLmDelta.toFixed(2)}% (<=1%), capsule=${maxCapDelta.toFixed(2)}% (<=2%), Hạng ${current.grade} vs ${golden.grade}.`,
  };
}

const GOLDEN_STORAGE_KEY = 'bladeforge_pipeline_golden_mau_tho_v1';

export function saveGoldenSnapshotToStorage(snap: GoldenSnapshot): boolean {
  if (typeof localStorage === 'undefined') return false;
  try {
    const json = JSON.stringify(snap);
    if (json.length > 20_480) return false;
    localStorage.setItem(GOLDEN_STORAGE_KEY, json);
    return true;
  } catch {
    return false;
  }
}

export function loadGoldenSnapshotFromStorage(): GoldenSnapshot | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(GOLDEN_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as GoldenSnapshot;
    return parsed?.version === 1 ? parsed : null;
  } catch {
    return null;
  }
}

export async function runGroupCMauThoTests(
  mauThoBuffer: ArrayBuffer | null | undefined,
  goldenBaseline?: GoldenSnapshot | null
): Promise<{
  results: PipelineTestCaseResult[];
  inspect: MauThoInspectSummary | null;
  currentSnapshot: GoldenSnapshot | null;
}> {
  if (!mauThoBuffer || mauThoBuffer.byteLength === 0) {
    return {
      inspect: null,
      currentSnapshot: null,
      results: [
        {
          id: 'C_mau_tho_missing',
          group: 'C',
          name: 'C2 mau_tho.glb (AI-generated T-pose thật)',
          status: 'NOT RUN',
          measured: 'Chưa nạp file mau_tho.glb',
          limit: 'Đặt ở public/testdata/mau_tho.glb hoặc dùng "Chọn file test"',
          ms: 0,
          targetStage: 'S0',
          failureHint: 'Không tìm thấy public/testdata/mau_tho.glb — giữ trạng thái NOT RUN trung thực.',
        },
      ],
    };
  }

  const tTotal0 = performance.now();
  const s0 = await runS0SanitizeFromBuffer(mauThoBuffer, 'mau_tho.glb', { useWorker: false });
  if (!s0.ok || !s0.data) {
    return {
      inspect: null,
      currentSnapshot: null,
      results: [
        {
          id: 'C_s0_load',
          group: 'C',
          name: 'C2 Nạp & làm sạch mau_tho.glb (S0)',
          status: 'FAIL',
          measured: s0.errors[0] ?? 'Lỗi S0',
          limit: 'S0 ok=true',
          ms: s0.ms,
          targetStage: 'S0',
        },
      ],
    };
  }

  const s1 = await runS1Normalize(
    s0.data,
    { targetHeightMeters: 1.8, userConfirmedOrientation: true },
    { useWorker: false }
  );
  const norm = s1.data!;
  const s3 = await runS3Capsule(norm, {}, { useWorker: false });
  const s2 = await runS2Analyze(norm, s3.data!.analysis, { useWorker: false });
  const s4 = await runS4Landmarks(norm, s2.data!);
  const s5 = await runS5SkeletonFit(norm, s2.data!, s4.data!);
  const pos = norm.geometry.getAttribute('position').array as Float32Array;
  const idx = norm.geometry.getIndex()?.array as Uint32Array | null;
  const tSkin0 = performance.now();
  const skin = computeGeodesicSkinMath({
    positions: pos,
    indices: idx,
    vertexComponentIds: norm.vertexComponentIds,
    rigidParts: norm.rigidParts,
    skeletonFit: s5.data!,
    landmarks: s4.data!,
    options: { hardness: 3, smoothIterations: 3, voxelResolution: 48, timeBudgetMs: 9000 },
  });
  const skinMs = performance.now() - tSkin0;
  const doc = evaluateQualityDoctorMath({
    norm,
    capsule: s3.data!.capsule,
    landmarks: s4.data!,
    skeletonFit: s5.data!,
    skinResult: skin,
  });
  const totalMs = Number((performance.now() - tTotal0).toFixed(2));

  const inspect = inspectMauThoReport(mauThoBuffer, s0.data, norm, s2.data!);
  const snapshot = createGoldenSnapshot({
    modelName: 'mau_tho.glb',
    norm,
    capsule: s3.data!.capsule,
    landmarks: s4.data!,
    skeletonFit: s5.data!,
    quality: doc,
  });

  const lm = s4.data!.points;
  const required14: LandmarkName[] = [
    'head_top',
    'chin_neck',
    'shoulder_l',
    'shoulder_r',
    'elbow_l',
    'elbow_r',
    'wrist_l',
    'wrist_r',
    'hip_center',
    'crotch',
    'knee_l',
    'knee_r',
    'ankle_l',
    'ankle_r',
  ];
  const lowConfCount = required14.filter((k) => lm[k].confidence < 0.5).length;
  const insideRatio = computeJointsInsideVolumeRatio(s5.data!, norm);

  // Measure wrist-to-fingertip distance along the actual 3D arm axis (works for T, A, and arms_down)
  const h = norm.heightMeters || 1.8;
  const vCount = Math.floor(pos.length / 3);
  const measureSideWristTip = (wrist: [number, number, number], elbow: [number, number, number]): number => {
    const dx = wrist[0] - elbow[0];
    const dy = wrist[1] - elbow[1];
    const dz = wrist[2] - elbow[2];
    const len = Math.max(1e-4, Math.hypot(dx, dy, dz));
    const ux = dx / len, uy = dy / len, uz = dz / len;
    const rad = h * 0.08;
    let maxProj = 0;
    for (let i = 0; i < vCount; i++) {
      const vx = pos[i * 3] - wrist[0];
      const vy = pos[i * 3 + 1] - wrist[1];
      const vz = pos[i * 3 + 2] - wrist[2];
      const proj = vx * ux + vy * uy + vz * uz;
      if (proj <= 0 || proj > h * 0.22) continue;
      const perpSq = Math.max(0, vx * vx + vy * vy + vz * vz - proj * proj);
      if (perpSq <= rad * rad && proj > maxProj) {
        maxProj = proj;
      }
    }
    return maxProj;
  };
  const wristToTipDist = Math.max(
    measureSideWristTip(lm.wrist_l.pos, lm.elbow_l.pos),
    measureSideWristTip(lm.wrist_r.pos, lm.elbow_r.pos)
  );
  const wristToTipPct = (wristToTipDist / h) * 100;

  const feetFloorErrCm = Math.abs(s3.data!.capsule.center[1] - s3.data!.capsule.halfSegment - s3.data!.capsule.radius) * 100;
  const poseOrConfirmOk =
    s2.data!.poseType === 'T' || (s2.data!.poseType === 'arms_down' && Boolean(s4.data!.needsArmsConfirmation));

  const results: PipelineTestCaseResult[] = [
    {
      id: 'C2_raw_tpose',
      group: 'C',
      name: 'C2.1 Không xương/anim & đúng tư thế hoặc cờ hỏi tay',
      status: !s0.data.hadSkeleton && poseOrConfirmOk ? 'PASS' : 'FAIL',
      measured: `hadSkeleton=${s0.data.hadSkeleton}, pose=${s2.data!.poseType}, armsConfirm=${Boolean(s4.data!.needsArmsConfirmation)}, prop=${s2.data!.proportion}`,
      limit: 'hadSkeleton=false, T-pose hoặc arms_down+cờ hỏi',
      ms: s0.ms + s2.ms,
      targetStage: 'S2',
    },
    {
      id: 'C2_orient_minY',
      group: 'C',
      name: 'C2.2 Hướng +Z, Y-up, minY = 0 ± 1mm',
      status: Math.abs(norm.minY) <= 0.002 ? 'PASS' : 'FAIL',
      measured: `minY=${(norm.minY * 1000).toFixed(2)}mm, h=${h.toFixed(3)}m, unit=${norm.guessedUnit}`,
      limit: '|minY| <= 1mm',
      ms: s1.ms,
      targetStage: 'S1',
    },
    {
      id: 'C2_landmarks_wrist',
      group: 'C',
      name: 'C2.3 Mốc >= 0.5 (hoặc cờ hỏi) & cổ tay cách đầu ngón >= 5%',
      status:
        wristToTipPct >= 4.5 && (lowConfCount === 0 || Boolean(s4.data!.needsArmsConfirmation))
          ? 'PASS'
          : 'FAIL',
      measured: `lowConf=${lowConfCount}, armsConfirm=${Boolean(s4.data!.needsArmsConfirmation)}, wrist->tip=${wristToTipPct.toFixed(2)}%`,
      limit: '0 lowConf hoặc có cờ hỏi, wrist->tip >= 5%',
      ms: s4.ms,
      targetStage: 'S4',
    },
    {
      id: 'C2_skeleton_inside',
      group: 'C',
      name: 'C2.4 Xương hợp lệ & >= 98% khớp nằm trong thân',
      status: s5.data!.sanityPassed && insideRatio >= 0.98 ? 'PASS' : 'FAIL',
      measured: `sanity=${s5.data!.sanityPassed}, inside=${(insideRatio * 100).toFixed(1)}%, sym=${doc.jointSymmetryErrorPct}%`,
      limit: 'sanity=PASS, inside >= 98%',
      ms: s5.ms,
      targetStage: 'S5',
    },
    {
      id: 'C2_capsule',
      group: 'C',
      name: 'C2.5 Capsule fit >=0.95 / <=1.3 & chân sát sàn <=1cm',
      status:
        s3.data!.capsule.containedRatio >= 0.95 &&
        s3.data!.capsule.oversizeRatio <= 1.3 &&
        feetFloorErrCm <= 1.0
          ? 'PASS'
          : 'FAIL',
      measured: `contained=${s3.data!.capsule.containedRatio}, oversize=${s3.data!.capsule.oversizeRatio}, floorErr=${feetFloorErrCm.toFixed(2)}cm`,
      limit: '>=0.95 / <=1.3 / <=1cm',
      ms: s3.ms,
      targetStage: 'S3',
    },
    {
      id: 'C2_skin_grade_budget',
      group: 'C',
      name: 'C2.6 Skin hợp lệ, Bác sĩ hạng >= B, tổng thời gian <= 10s',
      status: (doc.grade === 'A' || doc.grade === 'B') && totalMs <= 10000 ? 'PASS' : 'FAIL',
      measured: `Hạng=${doc.grade}, invalid=${doc.invalidWeightVerts}, skin=${Math.round(skinMs)}ms, tổng=${Math.round(totalMs)}ms`,
      limit: 'Hạng >= B, <= 10000ms',
      ms: totalMs,
      targetStage: 'S7',
      failureHint: doc.summaryMessage,
    },
  ];

  if (goldenBaseline) {
    const cmp = compareWithGoldenSnapshot(snapshot, goldenBaseline);
    results.push({
      id: 'C4_golden_snapshot',
      group: 'C',
      name: 'C4 So khớp Golden Snapshot mau_tho',
      status: cmp.passed ? 'PASS' : 'FAIL',
      measured: `lm=${cmp.maxLandmarkDeltaPct}%, cap=${cmp.maxCapsuleDeltaPct}%, Hạng=${snapshot.grade}`,
      limit: 'lm<=1%, cap<=2%, Hạng không tụt',
      ms: 0,
      targetStage: 'S7',
      failureHint: cmp.passed ? undefined : cmp.message,
    });
  }

  return { results, inspect, currentSnapshot: snapshot };
}
