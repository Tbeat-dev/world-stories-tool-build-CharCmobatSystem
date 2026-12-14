import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { pipelineCache } from './cache';
import {
  mapBoneRoleWithRigify,
  runS0SanitizeFromBuffer,
  sanitizeObject3D,
} from './s0Sanitize';
import { runS1Normalize } from './s1Normalize';
import { runS3Capsule } from './s3Capsule';
import { runS2Analyze } from './s2Analyze';
import { runS4Landmarks } from './s4Landmarks';
import { buildThreeSkeletonFromFit, runS5SkeletonFit } from './s5SkeletonFit';
import { runPhase1SelfTests } from './selftest/runPhase1SelfTests';
import { disposeObject3DTree, generateSyntheticModel } from './selftest/syntheticGenerator';

function makeColoredBox(w: number, h: number, d: number, x = 0, y = 0, z = 0): THREE.Mesh {
  const geo = new THREE.BoxGeometry(w, h, d, 2, 2, 2);
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0xcccccc }));
  mesh.position.set(x, y, z);
  return mesh;
}

describe('Phase P1 Pipeline (S0 Sanitize -> S1 Normalize -> S3 Capsule)', () => {
  it('S0 merges submeshes, fixes negative scale winding, drops cameras/lights, and separates small detached RigidParts', async () => {
    pipelineCache.clear();
    const root = new THREE.Group();
    const body = makeColoredBox(0.4, 1.8, 0.3, 0, 0.9, 0);
    // Negative X scale mesh to trigger determinant < 0 winding flip
    const negPart = makeColoredBox(0.18, 0.18, 0.18, 0.35, 1.3, 0);
    negPart.scale.set(-1, 1, 1);

    // Small disconnected accessory (< 5% volume, not touching body)
    const sword = makeColoredBox(0.06, 0.06, 0.25, 0.9, 1.0, 0.2);

    root.add(body, negPart, sword, new THREE.PerspectiveCamera(), new THREE.DirectionalLight());

    const res = await sanitizeObject3D(root, 'neg_scale_and_sword', {
      inputHash: 'test_s0_neg_scale',
      useWorker: false,
    });
    expect(res.ok).toBe(true);
    expect(res.data).toBeDefined();
    const clean = res.data!;
    expect(clean.meshCount).toBe(3);
    expect(clean.triCount).toBeGreaterThan(0);
    expect(clean.rigidParts.length).toBeGreaterThanOrEqual(1);
    expect(res.warnings.some((w) => w.includes('scale âm'))).toBe(true);
    expect(res.warnings.some((w) => w.includes('camera/đèn'))).toBe(true);
    clean.geometry.dispose();
    disposeObject3DTree(root);
  });

  it('S0 rejects corrupt GLB bytes, 0-triangle mesh, and NaN vertex coordinates', async () => {
    pipelineCache.clear();

    // Corrupt GLB buffer
    const corrupt = new TextEncoder().encode('not-a-glb-file-at-all').buffer;
    const corruptRes = await runS0SanitizeFromBuffer(corrupt, 'corrupt.glb', { useWorker: false });
    expect(corruptRes.ok).toBe(false);
    expect(corruptRes.errors.length).toBeGreaterThan(0);

    // 0 triangles mesh
    const emptyGroup = new THREE.Group();
    const emptyGeo = new THREE.BufferGeometry();
    emptyGeo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(0), 3));
    emptyGroup.add(new THREE.Mesh(emptyGeo));
    const emptyRes = await sanitizeObject3D(emptyGroup, 'empty_tris', {
      inputHash: 'test_empty_tris',
      useWorker: false,
    });
    expect(emptyRes.ok).toBe(false);
    expect(emptyRes.errors[0]).toContain('0 tam giác');
    emptyGeo.dispose();

    // NaN vertex coordinate
    const nanGroup = new THREE.Group();
    const nanGeo = new THREE.BoxGeometry(1, 1, 1);
    const nanPos = nanGeo.getAttribute('position') as THREE.BufferAttribute;
    nanPos.setX(0, Number.NaN);
    nanGroup.add(new THREE.Mesh(nanGeo));
    const nanRes = await sanitizeObject3D(nanGroup, 'nan_mesh', {
      inputHash: 'test_nan_mesh',
      useWorker: false,
    });
    expect(nanRes.ok).toBe(false);
    expect(nanRes.errors[0]).toContain('NaN');
    nanGeo.dispose();
  });

  it('S0 supports .obj text parsing via runS0SanitizeFromBuffer and maps Mixamo/Rigify bone roles', async () => {
    pipelineCache.clear();
    const objText = `
v -0.2 0.0 -0.1
v 0.2 0.0 -0.1
v 0.2 1.8 0.1
v -0.2 1.8 0.1
f 1 2 3
f 1 3 4
`;
    const objBuf = new TextEncoder().encode(objText).buffer;
    const objRes = await runS0SanitizeFromBuffer(objBuf, 'simple_quad.obj', { useWorker: false });
    expect(objRes.ok).toBe(true);
    expect(objRes.data?.triCount).toBe(2);
    objRes.data?.geometry.dispose();

    expect(mapBoneRoleWithRigify('mixamorig:LeftUpLeg')).toBe('thigh_l');
    expect(mapBoneRoleWithRigify('DEF-forearm.R')).toBe('forearm_r');
    expect(mapBoneRoleWithRigify('DEF-spine.004')).toBe('neck');
    expect(mapBoneRoleWithRigify('DEF-foot.L')).toBe('foot_l');
  });

  it('S1 normalizes cm Z-up models to 1.8m Y-up right-handed with minY=0 and feetCenterXZ~0, and hits cache on repeat call', async () => {
    pipelineCache.clear();
    const fx = generateSyntheticModel('z_up_cm');
    const s0 = await sanitizeObject3D(fx.group, 'z_up_cm', {
      inputHash: 'test_z_up_cm',
      useWorker: false,
    });
    expect(s0.ok).toBe(true);

    const s1 = await runS1Normalize(s0.data!, { targetHeightMeters: 1.8 }, { useWorker: false });
    expect(s1.ok).toBe(true);
    const norm = s1.data!;
    expect(norm.guessedUnit).toBe('cm');
    expect(Math.abs(norm.heightMeters - 1.8)).toBeLessThan(0.01);
    expect(Math.abs(norm.minY)).toBeLessThan(0.001);
    expect(Math.hypot(norm.feetCenterXZ[0], norm.feetCenterXZ[1])).toBeLessThan(0.01);
    const rotDet = norm.transformApplied.determinant() / Math.pow(norm.scaleFactor, 3);
    expect(rotDet).toBeGreaterThan(0.99);

    // Repeat identical call hits pure cache
    const s1Cached = await runS1Normalize(s0.data!, { targetHeightMeters: 1.8 }, { useWorker: false });
    expect(s1Cached.ms).toBe(0);
    expect(s1Cached.data).toBe(norm);

    s0.data!.geometry.dispose();
    norm.geometry.dispose();
    disposeObject3DTree(fx.group);
  });

  it('S3 fits robust capsule invariant to sword appendage and satisfies containedRatio >= 0.95 & oversizeRatio <= 1.3', async () => {
    pipelineCache.clear();
    const fxBase = generateSyntheticModel('chibi_T');
    const s0Base = await sanitizeObject3D(fxBase.group, 'chibi_T', {
      inputHash: 'cmp_chibi_T',
      useWorker: false,
    });
    const s1Base = await runS1Normalize(s0Base.data!, { targetHeightMeters: 1.8 }, { useWorker: false });
    const s3Base = await runS3Capsule(s1Base.data!, undefined, { useWorker: false });

    const fxSword = generateSyntheticModel('chibi_sword');
    const s0Sword = await sanitizeObject3D(fxSword.group, 'chibi_sword', {
      inputHash: 'cmp_chibi_sword',
      useWorker: false,
    });
    const s1Sword = await runS1Normalize(
      s0Sword.data!,
      { targetHeightMeters: 1.8 },
      { useWorker: false }
    );
    const s3Sword = await runS3Capsule(s1Sword.data!, undefined, { useWorker: false });

    expect(s3Base.ok).toBe(true);
    expect(s3Sword.ok).toBe(true);

    const rBase = s3Base.data!.capsule.radius;
    const rSword = s3Sword.data!.capsule.radius;
    const deltaRatio = Math.abs(rSword - rBase) / rBase;
    expect(deltaRatio).toBeLessThanOrEqual(0.05);

    expect(s3Sword.data!.capsule.containedRatio).toBeGreaterThanOrEqual(0.95);
    expect(s3Sword.data!.capsule.oversizeRatio).toBeLessThanOrEqual(1.3);
    expect(s3Base.data!.analysis.proportion).toBe('chibi');

    s0Base.data!.geometry.dispose();
    s1Base.data!.geometry.dispose();
    s0Sword.data!.geometry.dispose();
    s1Sword.data!.geometry.dispose();
    disposeObject3DTree(fxBase.group);
    disposeObject3DTree(fxSword.group);
  });

  it('runs full Phase P1+P2 self-test suite on all 10 procedural fixtures + public/testdata/mau_tho.glb', async () => {
    const glbPath = path.resolve(process.cwd(), 'public/testdata/mau_tho.glb');
    expect(fs.existsSync(glbPath)).toBe(true);
    const fileBuf = fs.readFileSync(glbPath);
    const arrayBuffer = fileBuf.buffer.slice(
      fileBuf.byteOffset,
      fileBuf.byteOffset + fileBuf.byteLength
    );

    const suite = await runPhase1SelfTests({
      includeMauTho: true,
      mauThoBuffer: arrayBuffer,
      useWorker: false,
    });

    // Print full table to test stdout so exact numbers are visible for reporting
    console.table(
      suite.rows.map((r) => ({
        model: r.modelId,
        tris: r.triCount,
        status: r.status,
        s0_ms: r.stageMs.s0,
        s1_ms: r.stageMs.s1,
        s2_ms: r.stageMs.s2,
        s3_ms: r.stageMs.s3,
        s4_ms: r.stageMs.s4,
        s5_ms: r.stageMs.s5,
        total_ms: r.stageMs.total,
        prop: r.proportion,
        pose: r.poseType,
        lm_pct: r.landmarkErrorPct,
        sym_pct: r.symmetryErrorPct,
        bones: r.boneCount,
        sanity: r.sanityPass,
        arms_ask: r.needsArmsConfirm,
        note: r.note,
      }))
    );

    expect(suite.rows.length).toBe(11);
    expect(suite.notRunCount).toBe(0);
    expect(suite.failedCount).toBe(0);
    expect(suite.allAcceptancePass).toBe(true);
  }, 45000);
});

describe('Phase P2 Pipeline (S2 Full -> S4 Landmarks -> S5 SkeletonFit)', () => {
  it('S2 builds ~64^3 voxel grid & 128 slices, detects chibi + 20 distinct non-overlapping bones', async () => {
    pipelineCache.clear();
    const fx = generateSyntheticModel('chibi_T');
    const s0 = await sanitizeObject3D(fx.group, 'p2_chibi_T', { inputHash: 'p2_chibi_T', useWorker: false });
    const s1 = await runS1Normalize(s0.data!, { targetHeightMeters: 1.8 }, { useWorker: false });
    const s3 = await runS3Capsule(s1.data!, undefined, { useWorker: false });
    const s2 = await runS2Analyze(s1.data!, s3.data!.analysis, { useWorker: false });

    expect(s2.ok).toBe(true);
    expect(s2.data!.proportion).toBe('chibi');
    expect(s2.data!.poseType).toBe('T');
    expect(s2.data!.slices128?.length).toBe(128);
    expect(s2.data!.voxelGrid?.dims.every((d) => d >= 8 && d <= 64)).toBe(true);
    expect(s2.data!.voxelGrid?.filledCount).toBeGreaterThan(100);

    const s4 = await runS4Landmarks(s1.data!, s2.data!);
    expect(s4.ok).toBe(true);
    expect(Object.keys(s4.data!.points).length).toBe(16);
    expect(s4.data!.symmetryError).toBeLessThan(0.015);

    const s5 = await runS5SkeletonFit(s1.data!, s2.data!, s4.data!);
    expect(s5.ok).toBe(true);
    expect(s5.data!.templateId).toBe('chibi');
    expect(s5.data!.bones.length).toBe(20);
    expect(s5.data!.sanityPassed).toBe(true);

    const built = buildThreeSkeletonFromFit(s5.data!);
    expect(built.skeleton.bones.length).toBe(20);
    expect(built.rootBone.name).toBe('root');

    s0.data!.geometry.dispose();
    s1.data!.geometry.dispose();
    disposeObject3DTree(fx.group);
  });

  it('S4 detects arms_down and requires user confirmation for shoulder/elbow/wrist', async () => {
    pipelineCache.clear();
    const fx = generateSyntheticModel('arms_down');
    const s0 = await sanitizeObject3D(fx.group, 'p2_arms_down', { inputHash: 'p2_arms_down', useWorker: false });
    const s1 = await runS1Normalize(s0.data!, { targetHeightMeters: 1.8 }, { useWorker: false });
    const s3 = await runS3Capsule(s1.data!, undefined, { useWorker: false });
    const s2 = await runS2Analyze(s1.data!, s3.data!.analysis, { useWorker: false });
    const s4 = await runS4Landmarks(s1.data!, s2.data!);

    expect(s2.data!.poseType).toBe('arms_down');
    expect(s4.data!.needsArmsConfirmation).toBe(true);
    expect(s4.data!.armsConfirmed).toBe(false);
    expect(s4.data!.points.shoulder_l.confidence).toBeLessThan(0.7);
    expect(s4.data!.points.elbow_l.confidence).toBeLessThan(0.7);
    expect(s4.data!.points.wrist_l.confidence).toBeLessThan(0.7);

    const s4Confirmed = await runS4Landmarks(s1.data!, s2.data!, undefined, { armsConfirmed: true });
    expect(s4Confirmed.data!.armsConfirmed).toBe(true);

    s0.data!.geometry.dispose();
    s1.data!.geometry.dispose();
    disposeObject3DTree(fx.group);
  });

  it('Editing a landmark updates SkeletonFit joints and out-of-volume arm placement triggers strict FAIL without silent fix', async () => {
    pipelineCache.clear();
    const fx = generateSyntheticModel('humanoid_T');
    const s0 = await sanitizeObject3D(fx.group, 'p2_edit_lm', { inputHash: 'p2_edit_lm', useWorker: false });
    const s1 = await runS1Normalize(s0.data!, { targetHeightMeters: 1.8 }, { useWorker: false });
    const s3 = await runS3Capsule(s1.data!, undefined, { useWorker: false });
    const s2 = await runS2Analyze(s1.data!, s3.data!.analysis, { useWorker: false });
    const s4Base = await runS4Landmarks(s1.data!, s2.data!);
    const s5Base = await runS5SkeletonFit(s1.data!, s2.data!, s4Base.data!);

    // Valid edit: nudge elbow slightly forward
    const origElbow = s4Base.data!.points.elbow_l.pos;
    const validElbow: [number, number, number] = [origElbow[0], origElbow[1] - 0.02, origElbow[2] + 0.04];
    const s4Edited = await runS4Landmarks(s1.data!, s2.data!, {
      elbow_l: { pos: validElbow, userEdited: true },
    });
    const s5Edited = await runS5SkeletonFit(s1.data!, s2.data!, s4Edited.data!);
    const baseForearm = s5Base.data!.bones.find((b) => b.name === 'forearm_l')!;
    const editedForearm = s5Edited.data!.bones.find((b) => b.name === 'forearm_l')!;
    expect(editedForearm.head[2]).not.toBeCloseTo(baseForearm.head[2], 3);
    expect(editedForearm.head[2]).toBeCloseTo(validElbow[2], 3);

    // Invalid edit: push wrist 1.2m outside body -> arms_inside_volume MUST strictly FAIL
    const s4Outside = await runS4Landmarks(s1.data!, s2.data!, {
      wrist_l: { pos: [2.0, 1.38, 0], userEdited: true },
    });
    const s5Outside = await runS5SkeletonFit(s1.data!, s2.data!, s4Outside.data!);
    expect(s5Outside.ok).toBe(false);
    expect(s5Outside.data!.sanityPassed).toBe(false);
    const armCheck = s5Outside.data!.sanityChecks.find((c) => c.id === 'arms_inside_volume');
    expect(armCheck?.status).toBe('FAIL');

    s0.data!.geometry.dispose();
    s1.data!.geometry.dispose();
    disposeObject3DTree(fx.group);
  });

  it('Skips mirror enforcement and emits warning when symmetryScore < 0.8', async () => {
    pipelineCache.clear();
    const fx = generateSyntheticModel('humanoid_T');
    const s0 = await sanitizeObject3D(fx.group, 'p2_asym', { inputHash: 'p2_asym', useWorker: false });
    const s1 = await runS1Normalize(s0.data!, { targetHeightMeters: 1.8 }, { useWorker: false });
    const s3 = await runS3Capsule(s1.data!, undefined, { useWorker: false });
    const s2 = await runS2Analyze(s1.data!, s3.data!.analysis, { useWorker: false });
    const asymAnalysis = { ...s2.data!, symmetryScore: 0.65 };

    const s4 = await runS4Landmarks(s1.data!, asymAnalysis);
    expect(s4.data!.mirrorApplied).toBe(false);
    expect(s4.warnings.some((w) => w.includes('bất đối xứng'))).toBe(true);

    s0.data!.geometry.dispose();
    s1.data!.geometry.dispose();
    disposeObject3DTree(fx.group);
  });
});
