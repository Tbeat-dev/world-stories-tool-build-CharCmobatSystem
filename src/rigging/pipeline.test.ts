import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  analyzeImportedModel,
  autoWeightSkinGroup,
  buildTemplateSkeleton,
  buildUnriggedSampleMesh,
  getRigModelBounds,
  inspectExistingSkeleton,
  mapExistingBoneNamesToStandard,
  normalizeImportedModelPivot,
  resetSkeletonToBindPose,
  retargetClipRotationsToSkeleton,
  retargetClipTranslationsToSkeleton,
  type SkeletonType,
} from './AutoRigWorkflow';
import { DEFAULT_RIG_EXTRAS } from './RigTemplates';
import { WeaponSockets } from '../combat/WeaponSockets';
import { validateCombatFile } from '../combat/combatMath';
import type { CombatFile } from '../combat/types';
import { VfxSystem, type VfxBinding } from '../vfx/VfxSystem';
import { createDefaultVfxPresets } from '../vfx/VfxPresets';
import { exportCharacterGlb } from '../combat/CombatExport';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';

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
  it('blocks the None template before it can collapse every mesh onto a one-bone skeleton', () => {
    const model = buildUnriggedSampleMesh();
    const meshBefore = model.children.filter((child) => (child as THREE.Mesh).isMesh).length;

    expect(() => autoWeightSkinGroup(model, 'none')).toThrow(/Chưa chọn template/);
    expect(model.children.filter((child) => (child as THREE.Mesh).isMesh)).toHaveLength(meshBefore);
    expect(model.children.some((child) => (child as THREE.Bone).isBone)).toBe(false);
  });

  it('recognizes and maps one existing skeleton without replacing its mesh weights', () => {
    const group = new THREE.Group();
    const root = new THREE.Bone();
    root.name = 'mixamorig:Hips';
    const arm = new THREE.Bone();
    arm.name = 'mixamorig:LeftArm';
    root.add(arm);
    group.add(root);
    const skeleton = new THREE.Skeleton([root, arm]);
    const geometry = new THREE.BoxGeometry(0.2, 0.2, 0.2);
    const position = geometry.getAttribute('position');
    const indices = new Uint16Array(position.count * 4);
    const weights = new Float32Array(position.count * 4);
    for (let i = 0; i < position.count; i++) {
      indices[i * 4] = 1;
      weights[i * 4] = 1;
    }
    geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(indices, 4));
    geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights, 4));
    const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshBasicMaterial());
    mesh.name = 'Body';
    mesh.bind(skeleton);
    group.add(mesh);

    const beforeIndices = Array.from(geometry.getAttribute('skinIndex').array);
    const beforeWeights = Array.from(geometry.getAttribute('skinWeight').array);
    const inspection = inspectExistingSkeleton(group);
    const renameWarnings = mapExistingBoneNamesToStandard(skeleton);

    expect(inspection.blockingIssues).toEqual([]);
    expect(inspection.skeleton).toBe(skeleton);
    expect(inspection.skinnedMeshCount).toBe(1);
    expect(renameWarnings).toEqual([]);
    expect(root.name).toBe('hips');
    expect(arm.name).toBe('upper_arm_l');
    expect(Array.from(geometry.getAttribute('skinIndex').array)).toEqual(beforeIndices);
    expect(Array.from(geometry.getAttribute('skinWeight').array)).toEqual(beforeWeights);
    expect(mesh.skeleton).toBe(skeleton);
  });

  it('restores imported bones to their bind pose before displaying an existing rig', () => {
    const group = new THREE.Group();
    const root = new THREE.Bone(); root.name = 'root'; root.position.y = 0.1;
    const hips = new THREE.Bone(); hips.name = 'hips'; hips.position.y = 0.4;
    const head = new THREE.Bone(); head.name = 'head'; head.position.y = 0.7;
    group.add(root);
    root.add(hips);
    hips.add(head);
    group.updateMatrixWorld(true);
    const skeleton = new THREE.Skeleton([root, hips, head]);
    const bindHead = head.getWorldPosition(new THREE.Vector3()).clone();

    root.rotation.z = Math.PI;
    group.updateMatrixWorld(true);
    expect(head.getWorldPosition(new THREE.Vector3()).y).toBeLessThan(0);

    expect(resetSkeletonToBindPose(group, skeleton)).toBe(true);
    expect(head.getWorldPosition(new THREE.Vector3()).distanceTo(bindHead)).toBeCloseTo(0);
    expect(head.getWorldPosition(new THREE.Vector3()).y).toBeGreaterThan(hips.getWorldPosition(new THREE.Vector3()).y);
  });

  it('maps KayKit arm and leg names and retargets imported clip tracks to the canonical rig', () => {
    const sourceNames = [
      'root', 'hips', 'spine', 'chest',
      'upperarm.l', 'lowerarm.l', 'wrist.l', 'hand.l', 'handslot.l',
      'head', 'upperarm.r', 'lowerarm.r', 'wrist.r', 'hand.r', 'handslot.r',
      'upperleg.l', 'lowerleg.l', 'foot.l', 'toes.l',
      'upperleg.r', 'lowerleg.r', 'foot.r', 'toes.r',
    ];
    const bones = sourceNames.map((name) => { const bone = new THREE.Bone(); bone.name = name; return bone; });
    bones[0].add(bones[1]);
    for (let index = 2; index < bones.length; index++) bones[index - 1].add(bones[index]);
    const skeleton = new THREE.Skeleton(bones);
    const clips = [new THREE.AnimationClip('Walking_A', 1, [
      new THREE.QuaternionKeyframeTrack('lowerarml.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0, 1]),
      new THREE.QuaternionKeyframeTrack('upperlegl.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0, 1]),
      new THREE.QuaternionKeyframeTrack('toesl.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0, 1]),
    ])];

    expect(mapExistingBoneNamesToStandard(skeleton, clips)).toEqual([]);
    retargetClipTranslationsToSkeleton(skeleton, clips);

    expect(skeleton.bones.map((bone) => bone.name)).toEqual(expect.arrayContaining([
      'upper_arm_l', 'forearm_l', 'hand_l', 'thigh_l', 'shin_l', 'foot_l',
    ]));
    expect(clips[0].tracks.map((track) => track.name)).toEqual([
      'forearm_l.quaternion', 'thigh_l.quaternion', 'toes.l.quaternion',
    ]);
  });

  it('preserves a Barbarian-shaped 23-bone, 7-skinned-mesh rig and its weights', () => {
    const group = new THREE.Group();
    const bones: THREE.Bone[] = [];
    for (let index = 0; index < 23; index++) {
      const bone = new THREE.Bone();
      bone.name = index === 0 ? 'mixamorig:Hips' : `extra_${index}`;
      if (index === 0) group.add(bone);
      else bones[index - 1].add(bone);
      bones.push(bone);
    }
    const skeleton = new THREE.Skeleton(bones);
    const meshes: THREE.SkinnedMesh[] = [];
    for (let index = 0; index < 7; index++) {
      const geometry = new THREE.BoxGeometry(0.2, 0.2, 0.2);
      const position = geometry.getAttribute('position');
      const indices = new Uint16Array(position.count * 4);
      const weights = new Float32Array(position.count * 4);
      for (let vertex = 0; vertex < position.count; vertex++) weights[vertex * 4] = 1;
      geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(indices, 4));
      geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights, 4));
      const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshBasicMaterial());
      mesh.name = `Barbarian_Part_${index}`;
      mesh.bind(skeleton);
      group.add(mesh);
      meshes.push(mesh);
    }
    const weightSnapshots = meshes.map((mesh) => Array.from(mesh.geometry.getAttribute('skinWeight').array));

    const inspection = inspectExistingSkeleton(group);
    const nameWarnings = mapExistingBoneNamesToStandard(skeleton);

    expect(inspection.blockingIssues).toEqual([]);
    expect(inspection.skinnedMeshCount).toBe(7);
    expect(skeleton.bones).toHaveLength(23);
    expect(skeleton.bones[0].name).toBe('hips');
    expect(nameWarnings).toEqual([]);
    meshes.forEach((mesh, index) => {
      expect(mesh.skeleton).toBe(skeleton);
      expect(Array.from(mesh.geometry.getAttribute('skinWeight').array)).toEqual(weightSnapshots[index]);
    });
  });

  it('removes obsolete imported bones when replacing an existing rig with the Chibi template', () => {
    const group = new THREE.Group();
    const oldRoot = new THREE.Bone(); oldRoot.name = 'root';
    const oldHips = new THREE.Bone(); oldHips.name = 'hips'; oldHips.position.y = 0.5; oldRoot.add(oldHips);
    group.add(oldRoot);
    const oldSkeleton = new THREE.Skeleton([oldRoot, oldHips]);
    const geometry = new THREE.BoxGeometry(0.3, 0.5, 0.2);
    const vertices = geometry.getAttribute('position').count;
    const indices = new Uint16Array(vertices * 4);
    const weights = new Float32Array(vertices * 4);
    for (let vertex = 0; vertex < vertices; vertex++) { indices[vertex * 4] = 1; weights[vertex * 4] = 1; }
    geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(indices, 4));
    geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights, 4));
    const oldMesh = new THREE.SkinnedMesh(geometry, new THREE.MeshStandardMaterial());
    oldMesh.bind(oldSkeleton);
    group.add(oldMesh);

    const { skeleton, summary } = autoWeightSkinGroup(group, 'human', { templateId: 'chibi' });
    const bonesInScene: THREE.Bone[] = [];
    group.traverse((object) => { if ((object as THREE.Bone).isBone) bonesInScene.push(object as THREE.Bone); });

    expect(summary.valid).toBe(true);
    expect(summary.boneCount).toBe(20);
    expect(bonesInScene).toHaveLength(20);
    expect(bonesInScene.every((bone) => skeleton.bones.includes(bone))).toBe(true);
    expect(group.getObjectByName('root')).toBe(skeleton.bones[0]);
  });

  it('builds data-driven chibi templates at model scale and adds optional extra bone groups', () => {
    const small = buildTemplateSkeleton('human', 1.6, { templateId: 'chibi' }).skeleton;
    const large = buildTemplateSkeleton('human', 3.2, { templateId: 'chibi' }).skeleton;
    const extras = buildTemplateSkeleton('human', 1.6, {
      templateId: 'chibi-extras',
      extras: DEFAULT_RIG_EXTRAS,
    }).skeleton;
    const smallHips = small.bones.find((bone) => bone.name === 'hips')!;
    const largeHips = large.bones.find((bone) => bone.name === 'hips')!;
    const smallHead = small.bones.find((bone) => bone.name === 'head')!;
    const smallHeadY = smallHead.getWorldPosition(new THREE.Vector3()).y;

    expect(small.bones).toHaveLength(20);
    expect(extras.bones).toHaveLength(28);
    expect(extras.bones.map((bone) => bone.name)).toEqual(expect.arrayContaining([
      'ear_l', 'ear_r', 'tail_01', 'tail_02', 'tail_03', 'cape_01', 'cape_02', 'cape_03',
    ]));
    expect(largeHips.position.y / smallHips.position.y).toBeCloseTo(2);
    expect(smallHeadY / 1.6).toBeGreaterThan(0.68);
    expect(smallHeadY / 1.6).toBeLessThan(0.8);
  });

  it('anchors an auto-rig template to the model bounds when the mesh and group are offset', () => {
    const model = new THREE.Group();
    model.position.set(7, 3, -2);
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.8, 2, 0.6), new THREE.MeshStandardMaterial());
    body.position.set(2, 4, -1);
    model.add(body);
    model.updateMatrixWorld(true);
    const bounds = getRigModelBounds(model);

    const { skeleton, summary } = autoWeightSkinGroup(model, 'human', { templateId: 'chibi' });
    const root = skeleton.bones.find((bone) => bone.name === 'root')!;
    const hips = skeleton.bones.find((bone) => bone.name === 'hips')!;
    const height = bounds.getSize(new THREE.Vector3()).y;

    expect(summary.valid).toBe(true);
    expect(root.position.x).toBeCloseTo(2);
    expect(root.position.y).toBeCloseTo(3);
    expect(root.position.z).toBeCloseTo(-1);
    expect(hips.position.y).toBeCloseTo(height * 0.32);
  });

  it('normalizes a newly imported rig to a ground-centered pivot and keeps its skin bind', () => {
    const assetRoot = new THREE.Group();
    assetRoot.name = 'ImportedScene';
    const rootBone = new THREE.Bone(); rootBone.name = 'root'; rootBone.position.set(4, 0, -3);
    const geometry = new THREE.BoxGeometry(1, 2, 1);
    const vertexCount = geometry.getAttribute('position').count;
    const skinIndices = new Uint16Array(vertexCount * 4);
    const skinWeights = new Float32Array(vertexCount * 4);
    for (let vertex = 0; vertex < vertexCount; vertex++) skinWeights[vertex * 4] = 1;
    geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
    geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));
    const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshStandardMaterial());
    mesh.name = 'Body';
    mesh.position.set(4, 1, -3);
    assetRoot.add(rootBone, mesh);
    assetRoot.updateMatrixWorld(true);
    const skeleton = new THREE.Skeleton([rootBone]);
    mesh.bind(skeleton);

    const pivotRoot = normalizeImportedModelPivot(assetRoot, 'ImportedKnight');
    const bounds = getRigModelBounds(pivotRoot);
    pivotRoot.updateMatrixWorld(true);
    const worldBounds = new THREE.Box3().setFromObject(pivotRoot, true);
    const center = bounds.getCenter(new THREE.Vector3());

    expect(pivotRoot.name).toBe('ImportedKnight');
    expect(center.x).toBeCloseTo(0);
    expect(center.z).toBeCloseTo(0);
    expect(bounds.min.y).toBeCloseTo(0);
    expect(worldBounds.getSize(new THREE.Vector3()).y).toBeCloseTo(1.8);
    expect(pivotRoot.userData.importNormalizationScale).toBeCloseTo(0.9);
    expect(rootBone.getWorldPosition(new THREE.Vector3()).length()).toBeCloseTo(0);
    expect(mesh.skeleton).toBe(skeleton);

    rootBone.position.y += 2;
    pivotRoot.updateMatrixWorld(true);
    expect(resetSkeletonToBindPose(pivotRoot, skeleton)).toBe(true);
    expect(rootBone.getWorldPosition(new THREE.Vector3()).length()).toBeCloseTo(0);
  });

  it('retargets Idle and Run hips tracks to the Chibi bind pose without changing motion range', () => {
    const rootGroup = new THREE.Group();
    const { skeleton, rootBone } = buildTemplateSkeleton('human', 1.5, { templateId: 'chibi' });
    rootGroup.add(rootBone);
    const hips = skeleton.bones.find((bone) => bone.name === 'hips')!;
    const bindY = hips.position.y;
    const clips = ['Idle', 'Run'].map((name) => new THREE.AnimationClip(name, 1, [
      new THREE.VectorKeyframeTrack('mixamorig:Hips.position', [0, 1], [0, 1, 0, 0, 1.2, 0]),
    ]));

    retargetClipTranslationsToSkeleton(skeleton, clips);
    expect(clips.map((clip) => clip.name)).toEqual(['Idle', 'Run']);
    expect(clips.every((clip) => clip.tracks[0].name === 'hips.position')).toBe(true);
    for (const clip of clips) {
      const values = clip.tracks[0].values;
      expect(values[1]).toBeCloseTo(bindY);
      expect(values[4] - values[1]).toBeCloseTo(0.2);
      const mixer = new THREE.AnimationMixer(rootGroup);
      mixer.clipAction(clip).play();
      mixer.update(0);
      expect(hips.position.y).toBeCloseTo(bindY);
      mixer.update(0.5);
      expect(hips.position.y).toBeCloseTo(bindY + 0.1);
      mixer.stopAllAction();
    }
  });

  it('retargets absolute animation rotations from source bind axes onto target bind axes', () => {
    const sourceRoot = new THREE.Bone(); sourceRoot.name = 'root';
    const sourceArm = new THREE.Bone(); sourceArm.name = 'upperarm.l';
    sourceArm.rotation.z = 0.8;
    sourceRoot.add(sourceArm);
    const sourceGroup = new THREE.Group(); sourceGroup.add(sourceRoot); sourceGroup.updateMatrixWorld(true);
    const sourceSkeleton = new THREE.Skeleton([sourceRoot, sourceArm]);

    const targetRoot = new THREE.Bone(); targetRoot.name = 'root';
    const targetArm = new THREE.Bone(); targetArm.name = 'upper_arm_l';
    targetArm.rotation.x = -0.65;
    targetRoot.add(targetArm);
    const targetGroup = new THREE.Group(); targetGroup.add(targetRoot); targetGroup.updateMatrixWorld(true);
    const targetSkeleton = new THREE.Skeleton([targetRoot, targetArm]);

    const sourceBind = sourceArm.quaternion.clone();
    const targetBind = targetArm.quaternion.clone();
    const motionDelta = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0.35, 0));
    const sourceAnimated = sourceBind.clone().multiply(motionDelta);
    const clip = new THREE.AnimationClip('Idle', 1, [new THREE.QuaternionKeyframeTrack(
      'Rig_Medium|upperarm.l.quaternion',
      [0, 1],
      [...sourceBind.toArray(), ...sourceAnimated.toArray()]
    )]);

    retargetClipRotationsToSkeleton(sourceSkeleton, targetSkeleton, [clip]);
    retargetClipTranslationsToSkeleton(targetSkeleton, [clip]);
    const values = clip.tracks[0].values;
    const atRest = new THREE.Quaternion().fromArray(values, 0);
    const afterMotion = new THREE.Quaternion().fromArray(values, 4);
    const expectedMotion = targetBind.clone().multiply(motionDelta);

    expect(atRest.angleTo(targetBind)).toBeLessThan(1e-5);
    expect(afterMotion.angleTo(expectedMotion)).toBeLessThan(1e-3);
    const mixer = new THREE.AnimationMixer(targetGroup);
    mixer.clipAction(clip).play();
    mixer.update(0);
    expect(targetArm.quaternion.angleTo(targetBind)).toBeLessThan(1e-3);
    mixer.stopAllAction();
  });

  it('retargets cubic spline position keys without offsetting their tangent values', () => {
    const root = new THREE.Bone(); root.name = 'root';
    const spine = new THREE.Bone(); spine.name = 'spine'; spine.position.y = 0.4;
    const chest = new THREE.Bone(); chest.name = 'chest'; chest.position.y = 0.6;
    root.add(spine);
    spine.add(chest);
    const group = new THREE.Group(); group.add(root); group.updateMatrixWorld(true);
    const skeleton = new THREE.Skeleton([root, spine, chest]);
    const track = new THREE.VectorKeyframeTrack('mixamorig:Spine1.position', [0, 1], [
      0.1, 0.2, 0.3, 0, 0.2, 0, 0.4, 0.5, 0.6,
      0.7, 0.8, 0.9, 0, 0.3, 0, 1, 1.1, 1.2,
    ]);
    (track.createInterpolant as typeof track.createInterpolant & { isInterpolantFactoryMethodGLTFCubicSpline?: boolean })
      .isInterpolantFactoryMethodGLTFCubicSpline = true;
    const clip = new THREE.AnimationClip('Cubic', 1, [track]);

    retargetClipTranslationsToSkeleton(skeleton, [clip]);

    expect(track.name).toBe('chest.position');
    const rounded = (values: ArrayLike<number>) => Array.from(values, (value) => Math.round(value * 1e5) / 1e5);
    expect(rounded(track.values.slice(0, 3))).toEqual([0.1, 0.2, 0.3]);
    expect(track.values[4]).toBeCloseTo(0.6);
    expect(rounded(track.values.slice(6, 9))).toEqual([0.4, 0.5, 0.6]);
    expect(rounded(track.values.slice(9, 12))).toEqual([0.7, 0.8, 0.9]);
    expect(track.values[13]).toBeCloseTo(0.7);
  });

  it('exports and reloads a Chibi GLB with named Idle and Run clips and valid skin weights', async () => {
    const model = new THREE.Group();
    model.name = 'Chibi_RoundTrip';
    const material = new THREE.MeshStandardMaterial({ color: 0x788899 });
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.7, 0.35), material);
    body.name = 'Body';
    body.position.y = 0.42;
    model.add(body);
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.62, 0.55), material);
    head.name = 'Head';
    head.position.y = 1.05;
    model.add(head);
    const { skeleton, summary } = autoWeightSkinGroup(model, 'human', { templateId: 'chibi' });
    expect(summary.valid).toBe(true);
    const hips = skeleton.bones.find((bone) => bone.name === 'hips')!;
    const clips = ['Idle', 'Run'].map((name) => new THREE.AnimationClip(name, 0.8, [
      new THREE.VectorKeyframeTrack('hips.position', [0, 0.8], [...hips.position.toArray(), hips.position.x, hips.position.y + 0.12, hips.position.z]),
    ]));
    retargetClipTranslationsToSkeleton(skeleton, clips);
    model.updateMatrixWorld(true);
    const originalSize = new THREE.Box3().setFromObject(model, true).getSize(new THREE.Vector3());
    const exportRoot = new THREE.Group();
    exportRoot.userData.importNormalizationScale = 2;
    exportRoot.userData.importOriginalPivot = [1, 0, 0];
    exportRoot.userData.importOffsetGroupName = 'RoundTripOffset';
    exportRoot.scale.setScalar(2);
    const offsetGroup = new THREE.Group();
    offsetGroup.name = 'RoundTripOffset';
    offsetGroup.position.x = -1;
    offsetGroup.add(model);
    exportRoot.add(offsetGroup);

    const previousFileReader = globalThis.FileReader;
    class TestFileReader {
      result: ArrayBuffer | string | null = null;
      onloadend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readAsArrayBuffer(blob: Blob) {
        void blob.arrayBuffer().then((buffer) => { this.result = buffer; this.onloadend?.(); }, () => this.onerror?.());
      }
    }
    Object.defineProperty(globalThis, 'FileReader', { configurable: true, writable: true, value: TestFileReader });
    let loaded: GLTF;
    try {
      const blob = await exportCharacterGlb(exportRoot, clips, {
        characterName: 'Chibi_RoundTrip',
        skeletonOnly: false,
        boneNaming: 'default',
        includeMirroredMoves: false,
        selectedClipNames: ['Idle', 'Run'],
      });
      const loader = new GLTFLoader();
      loaded = await new Promise<GLTF>((resolve, reject) => {
        void blob.arrayBuffer().then((buffer) => loader.parse(buffer, '', resolve, reject), reject);
      });
      expect(exportRoot.scale.toArray()).toEqual([2, 2, 2]);
      expect(offsetGroup.position.toArray()).toEqual([-1, 0, 0]);
    } finally {
      Object.defineProperty(globalThis, 'FileReader', { configurable: true, writable: true, value: previousFileReader });
    }
    const loadedSkinnedMeshes: THREE.SkinnedMesh[] = [];
    loaded.scene.updateMatrixWorld(true);
    const exportedSize = new THREE.Box3().setFromObject(loaded.scene, true).getSize(new THREE.Vector3());
    expect(exportedSize.distanceTo(originalSize)).toBeLessThan(1e-4);
    loaded.scene.traverse((object) => {
      if ((object as THREE.SkinnedMesh).isSkinnedMesh) loadedSkinnedMeshes.push(object as THREE.SkinnedMesh);
    });
    expect(loaded.animations.map((clip) => clip.name)).toEqual(['Idle', 'Run']);
    expect(loadedSkinnedMeshes.length).toBeGreaterThan(0);
    expect(loadedSkinnedMeshes[0].skeleton.bones.map((bone) => bone.name)).toContain('hips');
    for (const mesh of loadedSkinnedMeshes) {
      const weights = mesh.geometry.getAttribute('skinWeight');
      const indices = mesh.geometry.getAttribute('skinIndex');
      for (let vertex = 0; vertex < weights.count; vertex++) {
        let sum = 0;
        for (let slot = 0; slot < weights.itemSize; slot++) {
          sum += weights.getComponent(vertex, slot);
          expect(indices.getComponent(vertex, slot)).toBeLessThan(mesh.skeleton.bones.length);
        }
        expect(sum).toBeCloseTo(1, 3);
      }
    }
  });

  it('keeps named props rigid, biases chibi head weights, and reports skin quality separately', () => {
    const model = new THREE.Group();
    const material = new THREE.MeshStandardMaterial({ color: 0x8899aa });
    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.6, 0.35), material);
    torso.name = 'Torso';
    torso.position.y = 0.78;
    model.add(torso);
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.85, 0.7), material);
    head.name = 'Head';
    head.position.y = 1.48;
    model.add(head);
    const prop = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.5, 0.12), material);
    prop.name = 'Sword_Prop';
    prop.position.set(0.62, 0.8, 0);
    model.add(prop);
    model.updateMatrixWorld(true);
    const originalPropCenter = new THREE.Box3().setFromObject(prop).getCenter(new THREE.Vector3());

    const { summary } = autoWeightSkinGroup(model, 'human', { templateId: 'chibi', headStiffness: 0.92 });
    const rigidProp = model.getObjectByName('Sword_Prop') as THREE.Mesh;
    const finalPropCenter = new THREE.Box3().setFromObject(rigidProp).getCenter(new THREE.Vector3());
    const headMesh = model.getObjectByName('Head') as THREE.SkinnedMesh;
    const indices = headMesh.geometry.getAttribute('skinIndex');
    const weights = headMesh.geometry.getAttribute('skinWeight');
    const headIndex = headMesh.skeleton.bones.findIndex((bone) => bone.name === 'head');
    const headWeight = Array.from({ length: weights.itemSize }, (_, slot) =>
      indices.getComponent(0, slot) === headIndex ? weights.getComponent(0, slot) : 0
    ).reduce((sum, weight) => sum + weight, 0);

    expect(summary.valid).toBe(true);
    expect(summary.softSkinnedMeshCount).toBe(2);
    expect(summary.rigidMeshCount).toBe(1);
    expect(rigidProp.parent?.name).toBe('hand_r');
    expect(finalPropCenter.distanceTo(originalPropCenter)).toBeLessThan(1e-5);
    expect(headWeight).toBeCloseTo(0.92, 2);
  });

  it('warns when more than 80 percent of the model vertices are dominated by one bone', () => {
    const model = new THREE.Group();
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(new Array(90).fill(0), 3));
    model.add(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial()));

    const { summary } = autoWeightSkinGroup(model, 'human');
    expect(summary.warnings).toEqual(expect.arrayContaining([expect.stringContaining('Skin dồn vào 1 xương')]));
  });

  it('runs the four representative rig profiles through template, skin, and weight validation', () => {
    const buildCharacter = (name: string, height: number, includeAccessory: boolean) => {
      const group = new THREE.Group();
      group.name = name;
      const material = new THREE.MeshStandardMaterial();
      const torso = new THREE.Mesh(new THREE.BoxGeometry(0.42 * height, 0.3 * height, 0.25 * height), material);
      torso.name = `${name}_Torso`;
      torso.position.y = 0.39 * height;
      group.add(torso);
      const head = new THREE.Mesh(new THREE.BoxGeometry(0.46 * height, 0.4 * height, 0.4 * height), material);
      head.name = `${name}_Head`;
      head.position.y = 0.78 * height;
      group.add(head);
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.1 * height, 0.28 * height, 0.12 * height), material);
      leg.name = `${name}_Leg`;
      leg.position.set(0.11 * height, 0.14 * height, 0);
      group.add(leg);
      if (includeAccessory) {
        const eye = new THREE.Mesh(new THREE.BoxGeometry(0.025 * height, 0.025 * height, 0.025 * height), material);
        eye.name = `${name}_Eye`;
        eye.position.set(0.12 * height, 0.82 * height, 0.18 * height);
        group.add(eye);
      }
      return group;
    };

    const profiles = [
      { name: 'Barbarian_Chibi', height: 2.4, template: 'chibi' as const, extras: false, accessory: true, expectedBones: 20 },
      { name: 'Human_Chibi', height: 1.1, template: 'chibi' as const, extras: false, accessory: false, expectedBones: 20 },
      { name: 'Chibi_Extras', height: 1.3, template: 'chibi-extras' as const, extras: true, accessory: true, expectedBones: 28 },
      { name: 'Realistic_Humanoid', height: 1.8, template: 'humanoid' as const, extras: false, accessory: false, expectedBones: 20 },
    ];

    for (const profile of profiles) {
      const model = buildCharacter(profile.name, profile.height, profile.accessory);
      const { skeleton, summary } = autoWeightSkinGroup(model, 'human', {
        templateId: profile.template,
        extras: DEFAULT_RIG_EXTRAS,
      });
      expect(summary.valid, profile.name).toBe(true);
      expect(summary.boneCount, profile.name).toBe(profile.expectedBones);
      expect(summary.rigidMeshCount, profile.name).toBe(profile.extras || profile.accessory ? 1 : 0);
      model.traverse((object) => {
        if (!(object as THREE.SkinnedMesh).isSkinnedMesh) return;
        const skinned = object as THREE.SkinnedMesh;
        expect(skinned.skeleton).toBe(skeleton);
        const weights = skinned.geometry.getAttribute('skinWeight');
        const indices = skinned.geometry.getAttribute('skinIndex');
        for (let vertex = 0; vertex < weights.count; vertex++) {
          let sum = 0;
          for (let slot = 0; slot < weights.itemSize; slot++) {
            sum += weights.getComponent(vertex, slot);
            expect(indices.getComponent(vertex, slot)).toBeLessThan(skeleton.bones.length);
          }
          expect(sum).toBeCloseTo(1, 4);
        }
      });
    }
  });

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
