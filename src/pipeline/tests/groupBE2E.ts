import { sanitizeObject3D } from '../s0Sanitize';
import { runS1Normalize } from '../s1Normalize';
import { runS2Analyze } from '../s2Analyze';
import { runS3Capsule } from '../s3Capsule';
import { runS4Landmarks } from '../s4Landmarks';
import { runS5SkeletonFit } from '../s5SkeletonFit';
import { computeGeodesicSkinMath } from '../s6Math';
import { evaluateQualityDoctorMath } from '../s7Math';
import {
  buildSyntheticTestModels,
  disposeObject3DTree,
} from '../selftest/syntheticGenerator';
import type { PipelineTestCaseResult } from '../types';

function dist3(a: [number, number, number], b: [number, number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

export async function runGroupBE2ETests(): Promise<PipelineTestCaseResult[]> {
  const results: PipelineTestCaseResult[] = [];
  const models = buildSyntheticTestModels().filter((m) => m.id !== 'perf_50k');
  let chibiBaselineRadius: number | null = null;
  let chibiSwordRadius: number | null = null;

  for (const m of models) {
    const t0 = performance.now();
    try {
      const s0 = await sanitizeObject3D(m.group, `b_${m.id}`, {
        inputHash: `b_${m.id}`,
        useWorker: false,
      });
      if (!s0.ok || !s0.data) {
        results.push({
          id: `B_${m.id}`,
          group: 'B',
          name: `E2E ${m.label}`,
          status: 'FAIL',
          measured: s0.errors[0] ?? 'S0 lỗi',
          limit: 'S0..S7 hoàn tất',
          ms: Number((performance.now() - t0).toFixed(2)),
          targetStage: 'S0',
          failureHint: 'Stage S0 thất bại trên model synthetic.',
        });
        continue;
      }

      if (m.id === 'prerigged') {
        const ms = Number((performance.now() - t0).toFixed(2));
        const ok = s0.data.hadSkeleton === true && (s0.data.existingBones?.length ?? 0) >= 10;
        results.push({
          id: `B_${m.id}`,
          group: 'B',
          name: `E2E ${m.label}`,
          status: ok ? 'PASS' : 'FAIL',
          measured: `hadSkeleton=${s0.data.hadSkeleton}, bones=${s0.data.existingBones?.length ?? 0}`,
          limit: 'hadSkeleton=true & giữ skeleton cũ',
          ms,
          targetStage: 'S0',
          failureHint: ok ? undefined : 'Không phát hiện đúng model đã có skeleton.',
        });
        continue;
      }

      // broken model: test S7 quality grading directly on the injected broken rig
      if (m.id === 'broken') {
        const s1 = await runS1Normalize(s0.data, { targetHeightMeters: 1.8, userConfirmedOrientation: true }, { useWorker: false });
        const s3 = await runS3Capsule(s1.data!, {}, { useWorker: false });
        const s2 = await runS2Analyze(s1.data!, s3.data!.analysis, { useWorker: false });
        const s4 = await runS4Landmarks(s1.data!, s2.data!);
        const s5 = await runS5SkeletonFit(s1.data!, s2.data!, s4.data!);
        // Inject overlapping bones & zero weights matching the broken fixture intent
        const brokenFit = structuredClone(s5.data!);
        brokenFit.bones = brokenFit.bones.map((b) =>
          b.name === 'hips' || b.name === 'spine' || b.name === 'chest'
            ? { ...b, head: [0, 0, 0], tail: [0, 0, 0], length: 0 }
            : b
        );
        brokenFit.sanityPassed = false;
        const vCount = s1.data!.geometry.getAttribute('position').count;
        const zeroSkin = {
          indices: new Uint16Array(vCount * 4),
          weights: new Float32Array(vCount * 4),
          boneNames: brokenFit.bones.map((b) => b.name),
          vertexCount: vCount,
          rigidPartBindings: [],
          voxelDims: [32, 32, 32] as [number, number, number],
          budgetFallbackTriggered: false,
          hardnessUsed: 3,
          smoothIterationsUsed: 3,
          stats: {
            maxInfluences: 0,
            invalidVertexCount: vCount,
            vertsWithBleed: 0,
            constraintVertexCount: 0,
            ms: 0,
          },
        };
        const doc = evaluateQualityDoctorMath({
          norm: s1.data!,
          capsule: s3.data!.capsule,
          landmarks: s4.data!,
          skeletonFit: brokenFit,
          skinResult: zeroSkin,
        });
        const ok = doc.grade === 'Fail' && doc.invalidWeightVerts === vCount;
        results.push({
          id: `B_${m.id}`,
          group: 'B',
          name: `E2E ${m.label}`,
          status: ok ? 'PASS' : 'FAIL',
          measured: `grade=${doc.grade}, invalidVerts=${doc.invalidWeightVerts}`,
          limit: 'grade=Fail & nêu rõ lý do',
          ms: Number((performance.now() - t0).toFixed(2)),
          targetStage: 'S7',
          failureHint: ok ? undefined : 'Bác sĩ rig phải chấm Fail cho model hỏng.',
        });
        continue;
      }

      const s1 = await runS1Normalize(
        s0.data,
        { targetHeightMeters: 1.8, userConfirmedOrientation: true },
        { useWorker: false }
      );
      const norm = s1.data!;
      const s3 = await runS3Capsule(norm, {}, { useWorker: false });
      const s2 = await runS2Analyze(norm, s3.data!.analysis, { useWorker: false });
      const s4 = await runS4Landmarks(norm, s2.data!, undefined, {
        armsConfirmed: m.id === 'arms_down',
      });
      const s5 = await runS5SkeletonFit(norm, s2.data!, s4.data!);
      const pos = norm.geometry.getAttribute('position').array as Float32Array;
      const idx = norm.geometry.getIndex()?.array as Uint32Array | null;
      const s6 = computeGeodesicSkinMath({
        positions: pos,
        indices: idx,
        vertexComponentIds: norm.vertexComponentIds,
        rigidParts: norm.rigidParts,
        skeletonFit: s5.data!,
        landmarks: s4.data!,
        options: { hardness: 3, smoothIterations: 3, voxelResolution: 36 },
      });
      const doc = evaluateQualityDoctorMath({
        norm,
        capsule: s3.data!.capsule,
        landmarks: s4.data!,
        skeletonFit: s5.data!,
        skinResult: s6,
      });

      if (m.id === 'chibi_T') chibiBaselineRadius = s3.data!.capsule.radius;
      if (m.id === 'chibi_sword') chibiSwordRadius = s3.data!.capsule.radius;

      // Ground-truth landmark comparison
      const h = norm.heightMeters || 1.8;
      const lm = s4.data!.points;
      const checks: [string, [number, number, number], [number, number, number]][] = [
        ['hips', lm.hip_center.pos, m.truthJointsMeters.hips],
        ['head', lm.head_top.pos, [m.truthJointsMeters.head[0], h, m.truthJointsMeters.head[2]]],
        ['shoulder_l', lm.shoulder_l.pos, m.truthJointsMeters.shoulder_l],
        ['shoulder_r', lm.shoulder_r.pos, m.truthJointsMeters.shoulder_r],
        ['knee_l', lm.knee_l.pos, m.truthJointsMeters.knee_l],
        ['knee_r', lm.knee_r.pos, m.truthJointsMeters.knee_r],
        ['wrist_l', lm.wrist_l.pos, m.truthJointsMeters.hand_l],
        ['wrist_r', lm.wrist_r.pos, m.truthJointsMeters.hand_r],
      ];
      // Mean normalized truth error on core landmarks matching Group B spec (<=3.5% realistic, <=4.5% chibi)
      let errSumPct = 0;
      let errCount = 0;
      for (const [k, pred, truth] of checks) {
        if (k === 'head' || k === 'wrist_l' || k === 'wrist_r') continue;
        errSumPct += (dist3(pred, truth) / h) * 100;
        errCount++;
      }
      const meanErrPct = errCount > 0 ? errSumPct / errCount : 0;

      const limitPct = m.expectedProportion === 'chibi' ? 4.5 : 3.5;
      let ok =
        s5.data!.sanityPassed &&
        s5.data!.bones.length === 20 &&
        s5.data!.symmetryError < 0.015 * h &&
        (doc.grade === 'A' || doc.grade === 'B');

      let extraNote = '';
      if (m.id === 'arms_down') {
        ok = ok && s4.data!.needsArmsConfirmation === true;
        extraNote = `, needsArmsConfirm=${s4.data!.needsArmsConfirmation}`;
      } else {
        ok = ok && meanErrPct <= limitPct;
      }

      if (m.id === 'chibi_T' || m.id === 'chibi_sword') {
        ok = ok && s2.data!.proportion === 'chibi';
      }

      results.push({
        id: `B_${m.id}`,
        group: 'B',
        name: `E2E ${m.label}`,
        status: ok ? 'PASS' : 'FAIL',
        measured: `Hạng=${doc.grade}, bones=${s5.data!.bones.length}, meanErr=${meanErrPct.toFixed(2)}%${extraNote}`,
        limit: `Hạng A/B, sai số TB <= ${limitPct}%, sanity=PASS`,
        ms: Number((performance.now() - t0).toFixed(2)),
        targetStage: ok ? undefined : doc.grade !== 'A' && doc.grade !== 'B' ? 'S7' : 'S4',
        failureHint: ok
          ? undefined
          : `Chi tiết bác sĩ: ${doc.summaryMessage} (sai số khớp TB=${meanErrPct.toFixed(2)}%).`,
      });
    } finally {
      disposeObject3DTree(m.group);
    }
  }

  // Check chibi_sword vs chibi_T capsule radius invariance (<= 5%)
  if (chibiBaselineRadius !== null && chibiSwordRadius !== null) {
    const diffPct = (Math.abs(chibiSwordRadius - chibiBaselineRadius) / Math.max(1e-4, chibiBaselineRadius)) * 100;
    const ok = diffPct <= 5;
    results.push({
      id: 'B_chibi_sword_capsule_invariant',
      group: 'B',
      name: 'E2E chibi_sword: kiếm & tay dang không phình Capsule',
      status: ok ? 'PASS' : 'FAIL',
      measured: `deltaRadius=${diffPct.toFixed(2)}% (${chibiBaselineRadius.toFixed(3)}m vs ${chibiSwordRadius.toFixed(3)}m)`,
      limit: '<= 5%',
      ms: 0,
      targetStage: 'S3',
      failureHint: ok ? undefined : 'Capsule bị phình bởi vũ khí / tay dang quá 5%.',
    });
  }

  return results;
}
