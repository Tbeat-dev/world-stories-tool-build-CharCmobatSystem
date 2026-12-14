import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createInitialProjectState } from '../store/projectStore';
import { computeBoneMapHash, getStepGates } from '../store/projectValidation';
import { sanitizeObject3D } from './s0Sanitize';
import { runS1Normalize } from './s1Normalize';
import { runS2Analyze } from './s2Analyze';
import { runS3Capsule } from './s3Capsule';
import { runS4Landmarks } from './s4Landmarks';
import { runS5SkeletonFit } from './s5SkeletonFit';
import { applyWeightDelta, applyWeightPaintStrokeMath, computeGeodesicSkinMath, computeWeightHeatmapColors } from './s6Math';
import { evaluateQualityDoctorMath } from './s7Math';
import { exportPipelineCharacterPackage, importPipelineCharacterPackage } from './s8Package';
import { buildSyntheticTestModels, disposeObject3DTree } from './selftest/syntheticGenerator';
import { runFullTestSuite } from './tests/runFullTestSuite';

// Ensure GLTFExporter binary serialization works cleanly in Node Vitest when FileReader isn't provided globally
if (typeof globalThis.FileReader === 'undefined') {
  class NodeFileReaderPolyfill {
    public result: ArrayBuffer | string | null = null;
    public onloadend: (() => void) | null = null;
    public onload: (() => void) | null = null;
    public onerror: ((err: unknown) => void) | null = null;
    public readAsArrayBuffer(blob: Blob) {
      blob
        .arrayBuffer()
        .then((buf) => {
          this.result = buf;
          this.onload?.();
          this.onloadend?.();
        })
        .catch((err) => {
          this.onerror?.(err);
          this.onloadend?.();
        });
    }
    public readAsDataURL(blob: Blob) {
      blob
        .arrayBuffer()
        .then((buf) => {
          const b64 = Buffer.from(buf).toString('base64');
          this.result = `data:${blob.type || 'application/octet-stream'};base64,${b64}`;
          this.onload?.();
          this.onloadend?.();
        })
        .catch((err) => {
          this.onerror?.(err);
          this.onloadend?.();
        });
    }
  }
  (globalThis as unknown as { FileReader: unknown }).FileReader = NodeFileReaderPolyfill;
}

function loadMauThoBufferFromDisk(): ArrayBuffer | null {
  const candidates = [
    path.resolve(process.cwd(), 'public/testdata/mau_tho.glb'),
    path.resolve(process.cwd(), 'mau_tho.glb'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      const nodeBuf = fs.readFileSync(p);
      return nodeBuf.buffer.slice(nodeBuf.byteOffset, nodeBuf.byteOffset + nodeBuf.byteLength);
    }
  }
  return null;
}

describe('Pipeline P3–P6: Skinning, Quality Doctor, One-Click Wizard, S8 Export, and Full P6 Suite', () => {
  it('P3 & P4: Geodesic skinning, hardness effect, arm-raise bleed < 2cm, rigid sword binding, Doctor grade A/B vs Fail, and Gates', async () => {
    const models = buildSyntheticTestModels();
    const chibiSword = models.find((m) => m.id === 'chibi_sword')!;

    const s0 = await sanitizeObject3D(chibiSword.group, 'p3_chibi_sword', {
      inputHash: 'p3_chibi_sword',
      useWorker: false,
    });
    const s1 = await runS1Normalize(
      s0.data!,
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

    const skinP1 = computeGeodesicSkinMath({
      positions: pos,
      indices: idx,
      vertexComponentIds: norm.vertexComponentIds,
      rigidParts: norm.rigidParts,
      skeletonFit: s5.data!,
      landmarks: s4.data!,
      options: { hardness: 1, smoothIterations: 3, voxelResolution: 40 },
    });
    const skinP5 = computeGeodesicSkinMath({
      positions: pos,
      indices: idx,
      vertexComponentIds: norm.vertexComponentIds,
      rigidParts: norm.rigidParts,
      skeletonFit: s5.data!,
      landmarks: s4.data!,
      options: { hardness: 5, smoothIterations: 3, voxelResolution: 40 },
    });

    expect(skinP1.stats.invalidVertexCount).toBe(0);
    expect(skinP5.stats.invalidVertexCount).toBe(0);
    expect(skinP5.stats.maxInfluences).toBeLessThanOrEqual(4);
    expect(skinP5.rigidPartBindings.length).toBeGreaterThanOrEqual(1);
    expect(skinP5.rigidPartBindings[0].boneRole).toBe('hand_r');

    // Hardness slider p=1 vs p=5 visibly changes the heatmap colors on influenced vertices
    const boneIdx = skinP5.boneNames.indexOf('upper_arm_l');
    const c1 = computeWeightHeatmapColors(skinP1.indices, skinP1.weights, boneIdx, skinP1.vertexCount);
    const c5 = computeWeightHeatmapColors(skinP5.indices, skinP5.weights, boneIdx, skinP5.vertexCount);
    let maxVertColorDiff = 0;
    let shiftedVertCount = 0;
    for (let v = 0; v < skinP5.vertexCount; v++) {
      const d =
        Math.abs(c1[v * 3] - c5[v * 3]) +
        Math.abs(c1[v * 3 + 1] - c5[v * 3 + 1]) +
        Math.abs(c1[v * 3 + 2] - c5[v * 3 + 2]);
      if (d > maxVertColorDiff) maxVertColorDiff = d;
      if (d > 0.02) shiftedVertCount++;
    }
    expect(maxVertColorDiff).toBeGreaterThan(0.05);
    expect(shiftedVertCount).toBeGreaterThanOrEqual(5);

    // Quality Doctor checks
    const doc = evaluateQualityDoctorMath({
      norm,
      capsule: s3.data!.capsule,
      landmarks: s4.data!,
      skeletonFit: s5.data!,
      skinResult: skinP5,
    });
    expect(['A', 'B']).toContain(doc.grade);
    const armRaise = doc.deformations.find((d) => d.poseId === 'arm_raise_l_90')!;
    expect(armRaise.distantTorsoDispMeters).toBeLessThan(0.02);
    expect(doc.proof.passed).toBe(true);

    // Gates check
    const rawProj = createInitialProjectState({
      characterName: 'Raw',
      boneNames: [],
      socketDefs: [],
      threeClips: [],
    });
    expect(getStepGates(rawProj).animation.unlocked).toBe(false);

    const readyProj = createInitialProjectState({
      characterName: 'Ready',
      boneNames: skinP5.boneNames,
      socketDefs: [],
      threeClips: [],
    });
    readyProj.character.status = 'ready';
    readyProj.character.rig = {
      boneCount: 20,
      boneMapHash: computeBoneMapHash(skinP5.boneNames),
      template: 'chibi',
    };
    readyProj.character.rigGrade = doc.grade;
    expect(getStepGates(readyProj).animation.unlocked).toBe(true);

    readyProj.character.rigGrade = 'Fail';
    expect(getStepGates(readyProj).animation.unlocked).toBe(false);

    disposeObject3DTree(chibiSword.group);
  }, 30_000);

  it('P5: Weight paint undo/redo exact restoration & S8 .glb + .profile.json round-trip', async () => {
    const models = buildSyntheticTestModels();
    const humanoid = models.find((m) => m.id === 'humanoid_T')!;
    const s0 = await sanitizeObject3D(humanoid.group, 'p5_hum', {
      inputHash: 'p5_hum',
      useWorker: false,
    });
    const s1 = await runS1Normalize(
      s0.data!,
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
    const skin = computeGeodesicSkinMath({
      positions: pos,
      indices: idx,
      vertexComponentIds: norm.vertexComponentIds,
      rigidParts: norm.rigidParts,
      skeletonFit: s5.data!,
      landmarks: s4.data!,
      options: { hardness: 3, smoothIterations: 3, voxelResolution: 36 },
    });

    const origWeights = new Float32Array(skin.weights);
    const chestPos = s4.data!.points.shoulder_l.pos;
    const targetBoneIdx = skin.boneNames.indexOf('chest');
    const deltas = applyWeightPaintStrokeMath({
      positions: pos,
      meshIndices: idx,
      skinIndices: skin.indices,
      skinWeights: skin.weights,
      boneNames: skin.boneNames,
      targetBoneIndex: targetBoneIdx,
      hitPoint: chestPos,
      tool: 'add',
      radiusMeters: 0.25,
      strength: 0.8,
      mirrorX: true,
    });
    expect(deltas.length).toBeGreaterThan(0);

    // Undo restores exact weights
    applyWeightDelta(skin.indices, skin.weights, deltas, 'undo');
    for (let i = 0; i < origWeights.length; i++) {
      expect(skin.weights[i]).toBeCloseTo(origWeights[i], 6);
    }

    // S8 Export & Re-import
    const doc = evaluateQualityDoctorMath({
      norm,
      capsule: s3.data!.capsule,
      landmarks: s4.data!,
      skeletonFit: s5.data!,
      skinResult: skin,
    });
    const pkg = await exportPipelineCharacterPackage({
      characterName: 'P5_Hero',
      sourceFileName: 'p5_hero.glb',
      norm,
      capsule: s3.data!.capsule,
      landmarks: s4.data!,
      skeletonFit: s5.data!,
      quality: doc,
      skinResult: skin,
    });
    const imported = await importPipelineCharacterPackage(pkg.glbBuffer, pkg.profileJson);
    expect(imported.ok).toBe(true);
    expect(imported.data!.boneNames.length).toBe(20);
    expect(imported.data!.profile.capsule.radius).toBeCloseTo(s3.data!.capsule.radius, 4);

    disposeObject3DTree(imported.data!.group);
    disposeObject3DTree(humanoid.group);
  }, 30_000);

  it('P6: Full Suite Groups A–H on synthetic fixtures + real public/testdata/mau_tho.glb', async () => {
    const mauThoBuf = loadMauThoBufferFromDisk();
    const report = await runFullTestSuite({
      groups: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'],
      mauThoBuffer: mauThoBuf,
    });

    // Log concise structured metrics table for diagnostic transparency
    const summaryRows = report.results.map(
      (r) => `[${r.group}] ${r.id}: ${r.status} | ${r.measured} (limit: ${r.limit}) [${r.ms}ms]`
    );
    console.info(`=== P6 FULL SUITE SUMMARY ===\n${summaryRows.join('\n')}`);
    if (report.mauThoInspect) {
      console.info('=== C1 MAU_THO INSPECT ===', JSON.stringify(report.mauThoInspect));
    }
    if (report.timings.length > 0) {
      console.info('=== GROUP G TIMINGS ===', JSON.stringify(report.timings));
    }

    expect(report.summary.fail).toBe(0);
    if (mauThoBuf) {
      expect(report.summary.notRun).toBe(0);
      expect(report.mauThoSnapshot?.grade).toMatch(/^[AB]$/);
    }
  }, 120_000);
});
