import * as THREE from 'three';
import { sanitizeObject3D } from '../s0Sanitize';
import { runS1Normalize } from '../s1Normalize';
import { runS2Analyze } from '../s2Analyze';
import { runS3Capsule } from '../s3Capsule';
import { runS4Landmarks } from '../s4Landmarks';
import { runS5SkeletonFit } from '../s5SkeletonFit';
import { buildSyntheticTestModels, disposeObject3DTree } from '../selftest/syntheticGenerator';
import type { LandmarkName, PipelineTestCaseResult } from '../types';
import { createSeededRng } from './seededRng';

export async function runGroupDInvarianceTests(seed = 20261209): Promise<PipelineTestCaseResult[]> {
  const results: PipelineTestCaseResult[] = [];
  const rng = createSeededRng(seed);
  const models = buildSyntheticTestModels();
  const baseModel = models.find((m) => m.id === 'humanoid_T')!;

  // Compute baseline without extra rotation
  const s0Base = await sanitizeObject3D(baseModel.group, 'd_base', { inputHash: 'd_base', useWorker: false });
  const s1Base = await runS1Normalize(s0Base.data!, { targetHeightMeters: 1.8, userConfirmedOrientation: true }, { useWorker: false });
  const s3Base = await runS3Capsule(s1Base.data!, {}, { useWorker: false });
  const s2Base = await runS2Analyze(s1Base.data!, s3Base.data!.analysis, { useWorker: false });
  const s4Base = await runS4Landmarks(s1Base.data!, s2Base.data!);
  const baseCapsule = s3Base.data!.capsule;
  const baseLandmarks = s4Base.data!.points;

  // 24 axis-aligned cube orientations: 6 faces for +Y up x 4 rotations around Y
  const axisOrientations: [number, number, number][] = [
    [0, 0, 0],
    [0, Math.PI / 2, 0],
    [0, Math.PI, 0],
    [0, (3 * Math.PI) / 2, 0],
    [Math.PI / 2, 0, 0],
    [Math.PI / 2, 0, Math.PI / 2],
    [Math.PI / 2, 0, Math.PI],
    [Math.PI / 2, 0, (3 * Math.PI) / 2],
    [-Math.PI / 2, 0, 0],
    [-Math.PI / 2, 0, Math.PI / 2],
    [-Math.PI / 2, 0, Math.PI],
    [-Math.PI / 2, 0, (3 * Math.PI) / 2],
    [Math.PI, 0, 0],
    [Math.PI, Math.PI / 2, 0],
    [Math.PI, Math.PI, 0],
    [Math.PI, (3 * Math.PI) / 2, 0],
    [0, 0, Math.PI / 2],
    [Math.PI / 2, Math.PI / 2, 0],
    [Math.PI, 0, Math.PI / 2],
    [-Math.PI / 2, Math.PI / 2, 0],
    [0, 0, -Math.PI / 2],
    [Math.PI / 2, -Math.PI / 2, 0],
    [Math.PI, 0, -Math.PI / 2],
    [-Math.PI / 2, -Math.PI / 2, 0],
  ];

  const t0 = performance.now();
  let maxCapsuleDeltaPct = 0;
  let maxLandmarkDeltaPct = 0;
  let highConfWrongOrientCount = 0;
  let checkedCount = 0;

  for (let i = 0; i < axisOrientations.length; i++) {
    const euler = axisOrientations[i];
    const scale = 0.01 * Math.pow(10000, rng.next()); // uniform log scale in [0.01, 100]
    const tx = rng.range(-5, 5);
    const ty = rng.range(-5, 5);
    const tz = rng.range(-5, 5);

    const g = new THREE.Group();
    const child = baseModel.group.clone(true);
    child.rotation.set(euler[0], euler[1], euler[2]);
    child.scale.setScalar(scale);
    child.position.set(tx, ty, tz);
    g.add(child);
    g.updateMatrixWorld(true);

    const expectedUp = new THREE.Vector3(0, 1, 0).applyEuler(child.rotation).normalize();
    const expectedFwd = new THREE.Vector3(0, 0, 1).applyEuler(child.rotation).normalize();

    const s0 = await sanitizeObject3D(g, `d_ori_${i}`, { inputHash: `d_ori_${i}_${scale.toFixed(4)}`, useWorker: false });
    // Run S1 WITHOUT userConfirmedOrientation to test confidence calibration on raw guess
    const s1Raw = await runS1Normalize(s0.data!, { targetHeightMeters: 1.8 }, { useWorker: false });
    const norm = s1Raw.data!;
    const minConf = Math.min(norm.upConfidence, norm.facingConfidence);

    // Transform expectedUp/expectedFwd through norm.transformApplied
    const rotMat = new THREE.Matrix3().setFromMatrix4(norm.transformApplied);
    // Normalize rotation matrix column lengths (strip scaleFactor)
    const testUp = expectedUp.clone().applyMatrix3(rotMat).normalize();
    const testFwd = expectedFwd.clone().applyMatrix3(rotMat).normalize();
    const upOk = testUp.dot(new THREE.Vector3(0, 1, 0)) > 0.9;
    const fwdOk = testFwd.dot(new THREE.Vector3(0, 0, 1)) > 0.9;

    if ((!upOk || !fwdOk) && minConf >= 0.7) {
      highConfWrongOrientCount++;
    }

    if (upOk && fwdOk) {
      const s3 = await runS3Capsule(norm, {}, { useWorker: false });
      const s2 = await runS2Analyze(norm, s3.data!.analysis, { useWorker: false });
      const s4 = await runS4Landmarks(norm, s2.data!);
      const rPct = (Math.abs(s3.data!.capsule.radius - baseCapsule.radius) / baseCapsule.radius) * 100;
      const hPct = (Math.abs(s3.data!.capsule.height - baseCapsule.height) / baseCapsule.height) * 100;
      maxCapsuleDeltaPct = Math.max(maxCapsuleDeltaPct, rPct, hPct);

      for (const k of ['shoulder_l', 'shoulder_r', 'hip_center', 'knee_l', 'knee_r'] as LandmarkName[]) {
        const a = s4.data!.points[k].pos;
        const b = baseLandmarks[k].pos;
        const lmPct = (Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) / 1.8) * 100;
        if (lmPct > maxLandmarkDeltaPct) maxLandmarkDeltaPct = lmPct;
      }
      checkedCount++;
    }
    disposeObject3DTree(g);
  }

  disposeObject3DTree(baseModel.group);

  results.push({
    id: 'D1_24_orientations_invariance',
    group: 'D',
    name: 'D1 Bất biến 24 hướng × scale (0.01..100x) × dịch chuyển',
    status: checkedCount > 0 && maxCapsuleDeltaPct <= 1.0 && maxLandmarkDeltaPct <= 1.0 ? 'PASS' : 'FAIL',
    measured: `${checkedCount}/24 khớp chuẩn, capsuleDelta=${maxCapsuleDeltaPct.toFixed(3)}%, lmDelta=${maxLandmarkDeltaPct.toFixed(3)}%`,
    limit: 'delta <= 1%',
    ms: Number((performance.now() - t0).toFixed(2)),
    targetStage: 'S1',
    failureHint: maxCapsuleDeltaPct > 1 || maxLandmarkDeltaPct > 1 ? 'Chuẩn hoá lệch >1% ở một hướng hoặc tỷ lệ.' : undefined,
  });

  results.push({
    id: 'D2_confidence_calibration',
    group: 'D',
    name: 'D2 Hiệu chỉnh độ tin cậy (sai hướng nhưng conf >= 0.7)',
    status: highConfWrongOrientCount === 0 ? 'PASS' : 'FAIL',
    measured: `${highConfWrongOrientCount} ca sai hướng có conf >= 0.7`,
    limit: 'Bắt buộc = 0',
    ms: 0,
    targetStage: 'S1',
    failureHint: highConfWrongOrientCount > 0 ? 'Heuristic tự đoán sai hướng mà báo tự tin cao — cần hạ confidence.' : undefined,
  });

  // D3: X-mirror flip test (+X must stay character's left after S0->S5)
  const mirrorBase = buildSyntheticTestModels().find((m) => m.id === 'humanoid_T')!;
  const tM = performance.now();
  const mirroredGroup = new THREE.Group();
  const cloned = mirrorBase.group.clone(true);
  cloned.scale.set(-1, 1, 1);
  mirroredGroup.add(cloned);
  mirroredGroup.updateMatrixWorld(true);
  const s0M = await sanitizeObject3D(mirroredGroup, 'd_mirror', { inputHash: 'd_mirror', useWorker: false });
  const s1M = await runS1Normalize(s0M.data!, { targetHeightMeters: 1.8, userConfirmedOrientation: true }, { useWorker: false });
  const s3M = await runS3Capsule(s1M.data!, {}, { useWorker: false });
  const s2M = await runS2Analyze(s1M.data!, s3M.data!.analysis, { useWorker: false });
  const s4M = await runS4Landmarks(s1M.data!, s2M.data!);
  const s5M = await runS5SkeletonFit(s1M.data!, s2M.data!, s4M.data!);
  const shL = s5M.data!.bones.find((b) => b.name === 'shoulder_l')!;
  const shR = s5M.data!.bones.find((b) => b.name === 'shoulder_r')!;
  const mirrorOk = shL.tail[0] > 0 && shR.tail[0] < 0;
  disposeObject3DTree(mirroredGroup);
  disposeObject3DTree(mirrorBase.group);

  results.push({
    id: 'D3_mirror_flip_x',
    group: 'D',
    name: 'D3 Lật trục X: xương _l vẫn nằm bên +X (trái nhân vật)',
    status: mirrorOk ? 'PASS' : 'FAIL',
    measured: `shoulder_l.tail.x=${shL.tail[0].toFixed(3)}, shoulder_r.tail.x=${shR.tail[0].toFixed(3)}`,
    limit: 'shoulder_l.x > 0 & shoulder_r.x < 0',
    ms: Number((performance.now() - tM).toFixed(2)),
    targetStage: 'S5',
    failureHint: mirrorOk ? undefined : 'Trái/phải bị đảo sau phép lật gương X.',
  });

  return results;
}
