import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  analyzeImportedModel,
  autoWeightSkinGroup,
  buildUnriggedSampleMesh,
  type SkeletonType,
} from './AutoRigWorkflow';
import { WeaponSockets } from '../combat/WeaponSockets';
import { validateCombatFile } from '../combat/combatMath';
import type { CombatFile } from '../combat/types';
import { VfxSystem, type VfxBinding } from '../vfx/VfxSystem';
import { createDefaultVfxPresets } from '../vfx/VfxPresets';

/**
 * Deterministic PRNG (Mulberry32) so randomized model geometry is reproducible in CI
 * while still testing arbitrary dimensions, mesh counts, and nested transforms.
 */
function makeRng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s += 0x6d2b79f5;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generates an arbitrary unrigged procedural 3D character/creature Group
 * simulating a random uploaded `.glb` model with nested child meshes and varied scale.
 */
function generateRandomUnriggedModel(seed: number): THREE.Group {
  const rand = makeRng(seed);
  const group = new THREE.Group();
  group.name = `Random_Model_${seed}`;

  const mat = new THREE.MeshStandardMaterial({ color: 0x64748b });
  const height = 1.1 + rand() * 1.4; // 1.1m to 2.5m
  const partCount = 4 + Math.floor(rand() * 5); // 4 to 8 sub-meshes

  // Core torso mesh
  const torso = new THREE.Mesh(
    new THREE.BoxGeometry(0.32 + rand() * 0.2, height * 0.35, 0.2 + rand() * 0.12),
    mat
  );
  torso.name = 'Random_Torso';
  torso.position.set(0, height * 0.62, 0);
  group.add(torso);

  // Nested sub-group with limbs/accessories at varied offsets
  const limbGroup = new THREE.Group();
  limbGroup.name = 'Nested_Parts';
  limbGroup.position.set(0, height * 0.5, 0);
  group.add(limbGroup);

  for (let i = 0; i < partCount; i++) {
    const useCylinder = rand() > 0.45;
    const geo = useCylinder
      ? new THREE.CylinderGeometry(0.05 + rand() * 0.04, 0.04 + rand() * 0.04, height * 0.28, 8)
      : new THREE.SphereGeometry(0.09 + rand() * 0.08, 8, 6);

    const part = new THREE.Mesh(geo, mat);
    part.name = `Random_Part_${i}`;
    part.position.set(
      (rand() - 0.5) * 0.65,
      (rand() - 0.5) * height * 0.65,
      (rand() - 0.5) * 0.35
    );
    part.rotation.set(rand() * 0.4, rand() * 0.4, rand() * 0.4);
    limbGroup.add(part);
  }

  // Foot anchor near y = 0 so bounds height matches character height
  const baseFoot = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.14, 0.28), mat);
  baseFoot.name = 'Random_BaseFoot';
  baseFoot.position.set(0, 0.07, 0);
  group.add(baseFoot);

  return group;
}

describe('End-to-End Pipeline: Upload Random Model -> Auto-Rig -> Add VFX', () => {
  it('TC-01: rejects broken uploaded models (empty mesh, micro scale, giant scale) with Vietnamese blocking errors', () => {
    const emptyGroup = new THREE.Group();
    const emptyReport = analyzeImportedModel(emptyGroup, 'Empty_Broken.glb');
    expect(emptyReport.meshCount).toBe(0);
    expect(emptyReport.blockingIssues.length).toBeGreaterThan(0);
    expect(emptyReport.blockingIssues[0]).toContain('Không tìm thấy lưới hình học');

    const microGroup = new THREE.Group();
    const microMesh = new THREE.Mesh(new THREE.BoxGeometry(0.01, 0.01, 0.01));
    microGroup.add(microMesh);
    const microReport = analyzeImportedModel(microGroup, 'Tiny_Scale.glb');
    expect(microReport.blockingIssues.some((e) => e.includes('quá nhỏ'))).toBe(true);

    const giantGroup = new THREE.Group();
    const giantMesh = new THREE.Mesh(new THREE.BoxGeometry(600, 600, 600));
    giantGroup.add(giantMesh);
    const giantReport = analyzeImportedModel(giantGroup, 'Giant_Scale.glb');
    expect(giantReport.blockingIssues.some((e) => e.includes('quá lớn'))).toBe(true);
  });

  it('TC-02: analyzes and auto-rigs randomized unrigged models with normalized 4-bone skin weights', () => {
    const seeds = [101, 404, 777, 2026];
    const skeletonTypes: SkeletonType[] = ['human', 'fox', 'dragon', 'kaiju'];

    seeds.forEach((seed, idx) => {
      const model = generateRandomUnriggedModel(seed);
      const report = analyzeImportedModel(model, model.name);

      expect(report.blockingIssues).toEqual([]);
      expect(report.meshCount).toBeGreaterThanOrEqual(6);
      expect(report.skinnedMeshCount).toBe(0);
      expect(report.triangleCount).toBeGreaterThan(50);

      const skType = skeletonTypes[idx];
      const { skeleton, summary } = autoWeightSkinGroup(model, skType);

      expect(summary.valid).toBe(true);
      expect(summary.unskinnedMeshNames).toEqual([]);
      expect(summary.skinnedMeshCount).toBe(report.meshCount);
      expect(summary.boneCount).toBeGreaterThan(10);

      // Verify every converted mesh is a SkinnedMesh with valid normalized weights
      let skinnedFound = 0;
      model.traverse((obj) => {
        if ((obj as THREE.SkinnedMesh).isSkinnedMesh) {
          skinnedFound++;
          const sm = obj as THREE.SkinnedMesh;
          expect(sm.skeleton).toBe(skeleton);
          const skinIdx = sm.geometry.getAttribute('skinIndex') as THREE.BufferAttribute;
          const skinW = sm.geometry.getAttribute('skinWeight') as THREE.BufferAttribute;
          expect(skinIdx).toBeDefined();
          expect(skinW).toBeDefined();

          for (let v = 0; v < skinW.count; v++) {
            const wSum =
              skinW.getX(v) + skinW.getY(v) + skinW.getZ(v) + skinW.getW(v);
            expect(wSum).toBeCloseTo(1.0, 4);
            for (const boneI of [
              skinIdx.getX(v),
              skinIdx.getY(v),
              skinIdx.getZ(v),
              skinIdx.getW(v),
            ]) {
              expect(boneI).toBeGreaterThanOrEqual(0);
              expect(boneI).toBeLessThan(skeleton.bones.length);
            }
          }
        }
      });
      expect(skinnedFound).toBe(report.meshCount);
    });
  });

  it('TC-03: binds WeaponSockets and fires timeline + impact VFX on an auto-rigged random model', () => {
    // 1. Upload random unrigged model (seeded) + sample unrigged mesh sanity
    const sampleReport = analyzeImportedModel(buildUnriggedSampleMesh(), 'Sample.glb');
    expect(sampleReport.blockingIssues).toEqual([]);

    const randomModel = generateRandomUnriggedModel(9001);
    const report = analyzeImportedModel(randomModel, randomModel.name);
    expect(report.blockingIssues).toEqual([]);

    // 2. Auto-Rig with 'human' skeleton
    const { skeleton, summary } = autoWeightSkinGroup(randomModel, 'human');
    expect(summary.valid).toBe(true);

    const scene = new THREE.Scene();
    scene.add(randomModel);

    // 3. Build combat sockets & equip weapon prop on the auto-rigged skeleton
    const sockets = new WeaponSockets(skeleton, 'default');
    sockets.equipWeaponProp('longsword');
    expect(sockets.getHasPropWarning()).toBe(false);
    expect(sockets.getSocketObject('socket_hand_r')).not.toBeNull();
    expect(sockets.getSocketObject('socket_weapon_base')).not.toBeNull();
    expect(sockets.getSocketObject('socket_weapon_tip')).not.toBeNull();

    // 4. Initialize VfxSystem and add VFX bindings onto the rigged character
    const vfx = new VfxSystem(scene, (name) => sockets.getSocketObject(name));
    const presets = createDefaultVfxPresets();
    const ribbonPreset = presets.find((p) => p.type === 'weapon_ribbon')!;
    const burstPreset = presets.find((p) => p.type === 'burst')!;
    const ringPreset = presets.find((p) => p.type === 'shockwave_ring')!;

    const bindings: VfxBinding[] = [
      {
        id: 'bind_tc_ribbon',
        presetId: ribbonPreset.id,
        moveId: 'move_auto_rig_slash',
        trigger: 'timeline',
        time: 0.1,
        socket: 'socket_weapon_base',
        socketTip: 'socket_weapon_tip',
        offset: [0, 0, 0],
        rotation: [0, 0, 0],
      },
      {
        id: 'bind_tc_ring',
        presetId: ringPreset.id,
        moveId: 'move_auto_rig_slash',
        trigger: 'timeline',
        time: 0.15,
        socket: 'socket_root',
        offset: [0, 0.05, 0],
        rotation: [0, 0, 0],
      },
      {
        id: 'bind_tc_hit',
        presetId: burstPreset.id,
        moveId: 'move_auto_rig_slash',
        trigger: 'on_hit_impact',
        time: 0.2,
        socket: 'socket_weapon_tip',
        offset: [0, 0, 0],
        rotation: [0, 0, 0],
      },
    ];

    vfx.setPresets(presets);
    vfx.setBindings(bindings);
    vfx.setActiveMove('move_auto_rig_slash');

    // Simulate rotating the right shoulder/arm across frames so weapon sockets sweep in 3D space
    const shoulder = skeleton.bones.find((b) => b.name === 'upper_arm_r');
    expect(shoulder).toBeDefined();

    let prevTime = 0;
    for (let step = 1; step <= 12; step++) {
      const currTime = step * 0.025; // 0.025s -> 0.30s
      shoulder!.rotation.x = -0.8 + step * 0.14;
      randomModel.updateMatrixWorld(true);
      vfx.update(0.025, prevTime, currTime, 0.75, true);
      prevTime = currTime;
    }

    // Trigger on_hit_impact burst & manual testFire
    const tipWorld = new THREE.Vector3();
    sockets.getSocketObject('socket_weapon_tip')!.getWorldPosition(tipWorld);
    vfx.triggerEvent('on_hit_impact', tipWorld, 'move_auto_rig_slash');
    vfx.update(0.016, 0.3, 0.316, 0.75, true);

    // Assert GPU particle pool & ribbon/ring meshes became active in the scene
    const particlePoints = scene.getObjectByName('VfxParticlePool') as THREE.Points;
    expect(particlePoints).toBeDefined();
    expect(particlePoints.geometry.drawRange.count).toBeGreaterThan(0);

    const ribbonMesh = scene.getObjectByName('VfxWeaponRibbon_0') as THREE.Mesh;
    expect(ribbonMesh.visible).toBe(true);
    expect(ribbonMesh.geometry.drawRange.count).toBeGreaterThan(0);

    const ringMesh = scene.getObjectByName('VfxShockwaveRing_0') as THREE.Mesh;
    expect(ringMesh.visible).toBe(true);

    // 5. Validate final CombatFile contract passes for export
    const combatFile: CombatFile = {
      version: 1,
      meta: {
        character: randomModel.name,
        skeletonType: 'human',
        unitScale: 1,
        fps: 30,
        timeUnit: 'seconds',
        boneNaming: 'default',
        createdWith: 'mesh2motion-combat',
      },
      sockets: sockets.exportSocketDefs(),
      moves: [
        {
          id: 'move_auto_rig_slash',
          name: 'Đòn Auto-Rig Test',
          animationName: 'Slash_Light_1',
          input: 'light',
          startupEnd: 0.12,
          activeEnd: 0.42,
          cancelStart: 0.36,
          nextComboMoveId: null,
          mirrorOf: null,
          hitboxes: [],
        },
      ],
      vfxPresets: presets,
      vfxBindings: bindings,
    };

    const validation = validateCombatFile(
      combatFile,
      { Slash_Light_1: 0.75 },
      sockets.exportSocketDefs().map((s) => s.name)
    );
    expect(validation.valid).toBe(true);
    expect(validation.errors).toHaveLength(0);

    // Clean disposal check
    vfx.seek(0);
    expect(particlePoints.geometry.drawRange.count).toBe(0);
    vfx.dispose();
    sockets.dispose();
  });
});
