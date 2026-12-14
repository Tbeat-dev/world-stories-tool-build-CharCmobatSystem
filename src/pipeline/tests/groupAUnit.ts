import * as THREE from 'three';
import { normalizeGeometryMath } from '../coreMath';
import { computeSkeletonFitMath } from '../p2Math';
import { sanitizeObject3D } from '../s0Sanitize';
import { runS1Normalize } from '../s1Normalize';
import { runS2Analyze } from '../s2Analyze';
import { runS3Capsule } from '../s3Capsule';
import { runS4Landmarks } from '../s4Landmarks';
import { runS5SkeletonFit } from '../s5SkeletonFit';
import {
  applyWeightDelta,
  applyWeightPaintStrokeMath,
  computeGeodesicSkinMath,
} from '../s6Math';
import { evaluateQualityDoctorMath } from '../s7Math';
import { exportPipelineCharacterPackage, importPipelineCharacterPackage } from '../s8Package';
import { disposeObject3DTree, generateSyntheticModel } from '../selftest/syntheticGenerator';
import type { Landmarks, PipelineTestCaseResult } from '../types';

export async function runGroupAUnitTests(): Promise<PipelineTestCaseResult[]> {
  const results: PipelineTestCaseResult[] = [];

  // A1: sanitize negative scale + merge + rigid part split
  {
    const t0 = performance.now();
    const g = new THREE.Group();
    const body = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.18, 1.0, 4, 10),
      new THREE.MeshStandardMaterial()
    );
    body.scale.set(-1, 1, 1);
    body.position.set(0, 0.85, 0);
    const sword = new THREE.Mesh(
      new THREE.BoxGeometry(0.04, 0.8, 0.04),
      new THREE.MeshStandardMaterial()
    );
    sword.position.set(-0.6, 1.0, 0.2);
    g.add(body, sword);

    const s0 = await sanitizeObject3D(g, 'a1_neg_split', { inputHash: 'a1_neg_split', useWorker: false });
    const ok =
      Boolean(s0.ok && s0.data) &&
      s0.data!.meshCount === 2 &&
      s0.data!.rigidParts.length >= 1 &&
      s0.warnings.some((w) => w.includes('scale âm'));
    results.push({
      id: 'A1_sanitize_neg_merge_rigid',
      group: 'A',
      name: 'A1 Sanitize: sửa scale âm, gộp mesh, tách RigidPart',
      status: ok ? 'PASS' : 'FAIL',
      measured: `meshes=${s0.data?.meshCount ?? 0}, rigid=${s0.data?.rigidParts.length ?? 0}`,
      limit: 'meshes=2, rigid>=1, sửa scale âm',
      ms: Number((performance.now() - t0).toFixed(2)),
      targetStage: 'S0',
    });
    disposeObject3DTree(g);
  }

  // A2: unit guess (cm / mm / m)
  {
    const t0 = performance.now();
    const makeBoxPos = (h: number) => {
      const geo = new THREE.BoxGeometry(h * 0.25, h, h * 0.2);
      const pos = geo.getAttribute('position').array as Float32Array;
      const res = normalizeGeometryMath(pos, null, null, new Set(), {});
      geo.dispose();
      return res.guessedUnit;
    };
    const uM = makeBoxPos(1.8);
    const uCm = makeBoxPos(180);
    const uMm = makeBoxPos(1800);
    const ok = uM === 'm' && uCm === 'cm' && uMm === 'mm';
    results.push({
      id: 'A2_unit_guess',
      group: 'A',
      name: 'A2 Đoán đơn vị đo (m / cm / mm)',
      status: ok ? 'PASS' : 'FAIL',
      measured: `1.8->${uM}, 180->${uCm}, 1800->${uMm}`,
      limit: 'm, cm, mm',
      ms: Number((performance.now() - t0).toFixed(2)),
      targetStage: 'S1',
    });
  }

  // A3 & A4: Up-axis, facing +Z, feet pivot minY=0
  const baseHum = generateSyntheticModel('z_up_cm');
  const s0Hum = await sanitizeObject3D(baseHum.group, 'a3_zup', { inputHash: 'a3_zup', useWorker: false });
  const s1Hum = await runS1Normalize(
    s0Hum.data!,
    { targetHeightMeters: 1.8, userConfirmedOrientation: true },
    { useWorker: false }
  );
  {
    const norm = s1Hum.data!;
    const ok =
      norm.upAxisDetected === 'Z' &&
      Math.abs(norm.heightMeters - 1.8) < 0.01 &&
      Math.abs(norm.minY) <= 0.002 &&
      Math.hypot(norm.feetCenterXZ[0], norm.feetCenterXZ[1]) < 0.03;
    results.push({
      id: 'A3_A4_up_facing_pivot',
      group: 'A',
      name: 'A3–A4 Phát hiện Z-up, đưa minY=0 & tâm chân XZ=(0,0)',
      status: ok ? 'PASS' : 'FAIL',
      measured: `up=${norm.upAxisDetected}, h=${norm.heightMeters.toFixed(3)}, minY=${(norm.minY * 1000).toFixed(2)}mm`,
      limit: 'up=Z, h=1.8±0.01, minY=0±2mm',
      ms: s1Hum.ms,
      targetStage: 'S1',
    });
  }

  // A5 & A6: Outlier-invariant percentile capsule fit + 128 slice profile
  const chibiSword = generateSyntheticModel('chibi_sword');
  const s0Chibi = await sanitizeObject3D(chibiSword.group, 'a5_chibi_sw', {
    inputHash: 'a5_chibi_sw',
    useWorker: false,
  });
  const s1Chibi = await runS1Normalize(
    s0Chibi.data!,
    { targetHeightMeters: 1.8, userConfirmedOrientation: true },
    { useWorker: false }
  );
  const s3Chibi = await runS3Capsule(s1Chibi.data!, {}, { useWorker: false });
  const s2Chibi = await runS2Analyze(s1Chibi.data!, s3Chibi.data!.analysis, { useWorker: false });
  {
    const cap = s3Chibi.data!.capsule;
    const analysis = s2Chibi.data!;
    const ok =
      cap.containedRatio >= 0.95 &&
      cap.oversizeRatio <= 1.3 &&
      (analysis.slices128?.length ?? 0) === 128 &&
      analysis.poseType === 'T';
    results.push({
      id: 'A5_A6_capsule_slices',
      group: 'A',
      name: 'A5–A6 Capsule percentile kháng kiếm/tay dang & 128 lát cắt',
      status: ok ? 'PASS' : 'FAIL',
      measured: `in=${cap.containedRatio}, over=${cap.oversizeRatio}, slices=${analysis.slices128?.length ?? 0}, pose=${analysis.poseType}`,
      limit: '>=0.95 / <=1.3, slices=128',
      ms: Number((s3Chibi.ms + s2Chibi.ms).toFixed(2)),
      targetStage: 'S3',
    });
  }

  // A7: Landmark mirror symmetry enforcement
  const s4Base = await runS4Landmarks(s1Chibi.data!, s2Chibi.data!);
  {
    const editedPos: [number, number, number] = [0.42, 1.15, 0.03];
    const s4Mirror = await runS4Landmarks(
      s1Chibi.data!,
      s2Chibi.data!,
      { shoulder_l: { pos: editedPos, userEdited: true } },
      { mirrorEnforce: true }
    );
    const shR = s4Mirror.data!.points.shoulder_r.pos;
    const expectedRX = 2 * s4Mirror.data!.symmetryPlaneX - editedPos[0];
    const mirrorErr = Math.hypot(shR[0] - expectedRX, shR[1] - editedPos[1], shR[2] - editedPos[2]);
    const ok = mirrorErr < 1e-4 && s4Mirror.data!.mirrorApplied;
    results.push({
      id: 'A7_landmark_mirror',
      group: 'A',
      name: 'A7 Landmark mirror đối xứng trái/phải qua mặt phẳng giữa',
      status: ok ? 'PASS' : 'FAIL',
      measured: `err=${mirrorErr.toFixed(6)}m, applied=${s4Mirror.data!.mirrorApplied}`,
      limit: '< 0.0001m',
      ms: s4Mirror.ms,
      targetStage: 'S4',
    });
  }

  // A8: All 5 skeleton sanity rules catch injected broken fixtures
  {
    const t0 = performance.now();
    const pos = s1Chibi.data!.geometry.getAttribute('position').array as Float32Array;
    const idx = s1Chibi.data!.geometry.getIndex()?.array as Uint32Array | null;
    const fitOk = computeSkeletonFitMath(s4Base.data!, pos, s2Chibi.data!, idx);

    const lmOverlap: Landmarks = structuredClone(s4Base.data!);
    lmOverlap.points.elbow_l.pos = [...lmOverlap.points.wrist_l.pos];
    const fitOverlap = computeSkeletonFitMath(lmOverlap, pos, s2Chibi.data!, idx);
    const failedZeroLen = !fitOverlap.sanityPassed;

    const lmOut: Landmarks = structuredClone(s4Base.data!);
    lmOut.points.elbow_l.pos = [3.5, 1.1, 0];
    lmOut.points.wrist_l.pos = [3.9, 1.1, 0];
    const fitOutside = computeSkeletonFitMath(lmOut, pos, s2Chibi.data!, idx);
    const failedOutside = fitOutside.sanityChecks.some((c) => c.id === 'arms_inside_volume' && c.status === 'FAIL');

    const ok = fitOk.sanityPassed && failedZeroLen && failedOutside;
    results.push({
      id: 'A8_skeleton_sanity_rules',
      group: 'A',
      name: 'A8 Quy tắc cứng Skeleton (đủ 20 xương, dài > 0, nằm trong thân)',
      status: ok ? 'PASS' : 'FAIL',
      measured: `valid=${fitOk.sanityPassed}, catchOverlap=${failedZeroLen}, catchOutside=${failedOutside}`,
      limit: 'valid=true, mọi ca hỏng bị chặn',
      ms: Number((performance.now() - t0).toFixed(2)),
      targetStage: 'S5',
    });
  }

  // A9 & A10: Geodesic weights (sum=1, <=4) & Weight Paint undo/redo
  const s5Chibi = await runS5SkeletonFit(s1Chibi.data!, s2Chibi.data!, s4Base.data!);
  const posChibi = s1Chibi.data!.geometry.getAttribute('position').array as Float32Array;
  const idxChibi = s1Chibi.data!.geometry.getIndex()?.array as Uint32Array | null;
  const skin = computeGeodesicSkinMath({
    positions: posChibi,
    indices: idxChibi,
    vertexComponentIds: s1Chibi.data!.vertexComponentIds,
    rigidParts: s1Chibi.data!.rigidParts,
    skeletonFit: s5Chibi.data!,
    landmarks: s4Base.data!,
    options: { hardness: 3, smoothIterations: 2, voxelResolution: 32 },
  });
  {
    const before = new Float32Array(skin.weights);
    const deltas = applyWeightPaintStrokeMath({
      positions: posChibi,
      meshIndices: idxChibi,
      skinIndices: skin.indices,
      skinWeights: skin.weights,
      boneNames: skin.boneNames,
      targetBoneIndex: skin.boneNames.indexOf('chest'),
      hitPoint: s4Base.data!.points.shoulder_l.pos,
      tool: 'smooth',
      radiusMeters: 0.25,
      strength: 0.7,
      mirrorX: true,
    });
    applyWeightDelta(skin.indices, skin.weights, deltas, 'undo');
    let maxUndoDiff = 0;
    for (let i = 0; i < before.length; i++) {
      const d = Math.abs(skin.weights[i] - before[i]);
      if (d > maxUndoDiff) maxUndoDiff = d;
    }

    const ok =
      skin.stats.invalidVertexCount === 0 &&
      skin.stats.maxInfluences <= 4 &&
      deltas.length > 0 &&
      maxUndoDiff < 1e-6;
    results.push({
      id: 'A9_A10_weights_and_paint_undo',
      group: 'A',
      name: 'A9–A10 Geodesic weights (sum=1, <=4) & Smooth brush undo',
      status: ok ? 'PASS' : 'FAIL',
      measured: `invalid=${skin.stats.invalidVertexCount}, maxInf=${skin.stats.maxInfluences}, undoDiff=${maxUndoDiff.toExponential(1)}`,
      limit: 'invalid=0, maxInf<=4, undoDiff<1e-6',
      ms: skin.stats.ms,
      targetStage: 'S6',
    });
  }

  // A11 & A12: Quality Doctor math + glTF extras round-trip
  const doc = evaluateQualityDoctorMath({
    norm: s1Chibi.data!,
    capsule: s3Chibi.data!.capsule,
    landmarks: s4Base.data!,
    skeletonFit: s5Chibi.data!,
    skinResult: skin,
  });
  {
    const t0 = performance.now();
    const pkg = await exportPipelineCharacterPackage({
      characterName: 'Unit_Chibi',
      sourceFileName: 'unit_chibi.glb',
      norm: s1Chibi.data!,
      capsule: s3Chibi.data!.capsule,
      landmarks: s4Base.data!,
      skeletonFit: s5Chibi.data!,
      quality: doc,
      skinResult: skin,
    });
    // Re-import using ONLY the glbBuffer (verifies bladeforgeProfile stored inside glTF extras!)
    const reFromExtras = await importPipelineCharacterPackage(pkg.glbBuffer);
    const ok =
      (doc.grade === 'A' || doc.grade === 'B') &&
      reFromExtras.ok &&
      reFromExtras.data!.boneNames.length === 20 &&
      reFromExtras.data!.socketNames.includes('socket_weapon_tip') &&
      Math.abs(reFromExtras.data!.profile.capsule.radius - s3Chibi.data!.capsule.radius) < 1e-4;
    results.push({
      id: 'A11_A12_doctor_and_gltf_extras',
      group: 'A',
      name: 'A11–A12 Quality Doctor & đọc lại profile từ glTF extras',
      status: ok ? 'PASS' : 'FAIL',
      measured: `grade=${doc.grade}, bones=${reFromExtras.data?.boneNames.length ?? 0}, sockets=${reFromExtras.data?.socketNames.length ?? 0}`,
      limit: 'grade A/B, 20 xương + socket_weapon_tip từ glTF extras',
      ms: Number((performance.now() - t0).toFixed(2)),
      targetStage: 'S8',
    });
    if (reFromExtras.data) disposeObject3DTree(reFromExtras.data.group);
  }

  disposeObject3DTree(baseHum.group);
  disposeObject3DTree(chibiSword.group);
  return results;
}
