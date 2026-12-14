import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { autoWeightSkinGroup } from './AutoRigWorkflow';
import { RigEditorController } from './RigEditorController';
import { makeCapeRig } from './testing/rigFixtures';
import { exportCharacterGlb } from '../combat/CombatExport';

// Node FileReader polyfill for binary GLTFExporter in Vitest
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

function makeMockTransformControls() {
  const controls: any = new THREE.EventDispatcher();
  controls.object = null;
  controls.dragging = false;
  controls.mode = 'translate';
  controls.getMode = () => controls.mode;
  controls.setMode = (mode: 'translate' | 'rotate' | 'scale') => { controls.mode = mode; };
  controls.setSpace = () => {};
  controls.attach = (object: THREE.Object3D) => { controls.object = object; };
  controls.detach = () => { controls.object = null; };
  return controls as TransformControls & {
    object: THREE.Object3D | null;
    dragging: boolean;
    mode: 'translate' | 'rotate' | 'scale';
  };
}

function makeMockCanvas(): HTMLCanvasElement {
  return {
    addEventListener() {},
    removeEventListener() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 400 }),
  } as unknown as HTMLCanvasElement;
}

function buildHumanoidWithWideCape(): THREE.Group {
  const group = new THREE.Group();
  group.name = 'Regression_Cape_Hero';
  const mat = new THREE.MeshStandardMaterial({ color: 0x3b82f6 });

  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.52, 0.24, 2, 4, 2), mat);
  torso.name = 'Torso';
  torso.position.set(0, 0.68, 0);

  const head = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.34, 0.34), mat);
  head.name = 'Head';
  head.position.set(0, 1.15, 0);

  const armL = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.44, 0.14), mat);
  armL.name = 'Arm_L';
  armL.position.set(0.32, 0.72, 0);

  const armR = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.44, 0.14), mat);
  armR.name = 'Arm_R';
  armR.position.set(-0.32, 0.72, 0);

  const legL = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.44, 0.16), mat);
  legL.name = 'Leg_L';
  legL.position.set(0.11, 0.22, 0);

  const legR = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.44, 0.16), mat);
  legR.name = 'Leg_R';
  legR.position.set(-0.11, 0.22, 0);

  const cape = new THREE.Mesh(new THREE.PlaneGeometry(0.56, 0.74, 4, 12), mat);
  cape.name = 'Hero_Cape';
  cape.position.set(0, 0.52, -0.18);

  group.add(torso, head, armL, armR, legL, legR, cape);
  group.updateMatrixWorld(true);
  return group;
}

function snapshotSkinAttributes(root: THREE.Object3D) {
  const snap = new Map<string, { indices: number[]; weights: number[] }>();
  root.traverse((obj) => {
    if (!(obj as THREE.SkinnedMesh).isSkinnedMesh) return;
    const mesh = obj as THREE.SkinnedMesh;
    const idx = mesh.geometry.getAttribute('skinIndex');
    const wgt = mesh.geometry.getAttribute('skinWeight');
    if (!idx || !wgt) return;
    snap.set(mesh.name, {
      indices: Array.from(idx.array as ArrayLike<number>),
      weights: Array.from(wgt.array as ArrayLike<number>),
    });
  });
  return snap;
}

function assertAllWeightsValid(root: THREE.Object3D, boneCount: number) {
  root.traverse((obj) => {
    if (!(obj as THREE.SkinnedMesh).isSkinnedMesh) return;
    const mesh = obj as THREE.SkinnedMesh;
    const idx = mesh.geometry.getAttribute('skinIndex');
    const wgt = mesh.geometry.getAttribute('skinWeight');
    const pos = mesh.geometry.getAttribute('position');
    expect(idx).toBeDefined();
    expect(wgt).toBeDefined();
    expect(idx.itemSize).toBeLessThanOrEqual(4);
    for (let vi = 0; vi < pos.count; vi++) {
      let sum = 0;
      let nonZeroCount = 0;
      for (let slot = 0; slot < idx.itemSize; slot++) {
        const bi = idx.getComponent(vi, slot);
        const w = wgt.getComponent(vi, slot);
        expect(Number.isFinite(w)).toBe(true);
        expect(Number.isNaN(w)).toBe(false);
        expect(w).toBeGreaterThanOrEqual(0);
        expect(bi).toBeGreaterThanOrEqual(0);
        expect(bi).toBeLessThan(boneCount);
        sum += w;
        if (w > 1e-6) nonZeroCount++;
      }
      expect(nonZeroCount).toBeLessThanOrEqual(4);
      expect(Math.abs(sum - 1)).toBeLessThanOrEqual(1e-3);
    }
  });
}

function assertBoneInversesExact(rootGroup: THREE.Group, skeleton: THREE.Skeleton) {
  rootGroup.updateMatrixWorld(true);
  for (let i = 0; i < skeleton.bones.length; i++) {
    const bone = skeleton.bones[i];
    bone.updateMatrixWorld(true);
    const expectedInv = bone.matrixWorld.clone().invert();
    const actualInv = skeleton.boneInverses[i];
    expect(actualInv).toBeDefined();
    for (let el = 0; el < 16; el++) {
      expect(Math.abs(actualInv.elements[el] - expectedInv.elements[el])).toBeLessThan(1e-5);
    }
  }
}

function sampleWorldVertices(mesh: THREE.SkinnedMesh): THREE.Vector3[] {
  let root: THREE.Object3D = mesh;
  while (root.parent) root = root.parent;
  root.updateMatrixWorld(true);
  mesh.skeleton.bones.forEach((b) => b.updateMatrixWorld(true));
  mesh.skeleton.update();
  const pos = mesh.geometry.getAttribute('position');
  const out: THREE.Vector3[] = [];
  for (let i = 0; i < pos.count; i++) {
    const v = new THREE.Vector3().fromBufferAttribute(pos, i);
    mesh.applyBoneTransform(i, v);
    v.applyMatrix4(mesh.matrixWorld);
    out.push(v);
  }
  return out;
}

function createMountedEditor(model: THREE.Group, skeleton: THREE.Skeleton) {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 50);
  const canvas = makeMockCanvas();
  const transform = makeMockTransformControls();
  const helper = new THREE.SkeletonHelper(model);
  scene.add(model, helper);
  const editor = new RigEditorController(
    scene,
    camera,
    canvas,
    {} as OrbitControls,
    transform,
    { onSelectBone: () => {}, onStructureChanged: () => {} },
    () => false,
    () => {}
  );
  editor.setRig(model, skeleton, helper, []);
  return { editor, transform, scene };
}

describe('Skin & Skeleton Regression Guards (D4)', () => {
  it('1 & 2. leaves ALL outside-cape vertex weights untouched (<=1e-6) after adding cape + reskinBoneRegion, and keeps weights normalized <= 4 with 0 NaN', () => {
    const model = buildHumanoidWithWideCape();
    const { skeleton } = autoWeightSkinGroup(model, 'human', { templateId: 'humanoid' });
    const bodySnapBefore = snapshotSkinAttributes(model);
    const { editor } = createMountedEditor(model, skeleton);

    editor.addBone('cape_01', 'chest');
    skeleton.bones.find((b) => b.name === 'cape_01')!.position.set(0, -0.02, -0.18);
    editor.addBone('cape_02', 'cape_01');
    skeleton.bones.find((b) => b.name === 'cape_02')!.position.set(0, -0.26, -0.01);
    editor.addBone('cape_03', 'cape_02');
    skeleton.bones.find((b) => b.name === 'cape_03')!.position.set(0, -0.26, -0.01);
    model.updateMatrixWorld(true);
    editor.syncBoneInverses('cape_01');

    const reskinnedCount = editor.reskinBoneRegion('cape_01');
    expect(reskinnedCount).toBeGreaterThan(0);

    const afterSnap = snapshotSkinAttributes(model);
    for (const meshName of ['Torso', 'Head', 'Arm_L', 'Arm_R', 'Leg_L', 'Leg_R']) {
      const prev = bodySnapBefore.get(meshName)!;
      const next = afterSnap.get(meshName)!;
      expect(next.indices).toEqual(prev.indices);
      expect(next.weights.length).toBe(prev.weights.length);
      for (let i = 0; i < prev.weights.length; i++) {
        expect(Math.abs(next.weights[i] - prev.weights[i])).toBeLessThanOrEqual(1e-6);
      }
    }

    assertAllWeightsValid(model, skeleton.bones.length);
    editor.dispose();
  });

  it('3 & 4. keeps boneInverses exact across addBone, move/snap, deleteBone, dissolveBone, and restores skin/hierarchy cleanly on undo', () => {
    const model = buildHumanoidWithWideCape();
    const { skeleton } = autoWeightSkinGroup(model, 'human', { templateId: 'humanoid' });
    const { editor, transform } = createMountedEditor(model, skeleton);

    editor.addBone('cape_01', 'chest');
    const b1 = skeleton.bones.find((b) => b.name === 'cape_01')!;
    b1.position.set(0, -0.02, -0.18);
    editor.addBone('cape_02', 'cape_01');
    const b2 = skeleton.bones.find((b) => b.name === 'cape_02')!;
    b2.position.set(0, -0.26, -0.01);
    editor.addBone('cape_03', 'cape_02');
    const b3 = skeleton.bones.find((b) => b.name === 'cape_03')!;
    b3.position.set(0, -0.26, -0.01);
    model.updateMatrixWorld(true);
    editor.syncBoneInverses('cape_01');
    assertBoneInversesExact(model, skeleton);

    // Move via TransformControls drag lifecycle
    editor.setEnabled(true);
    editor.selectBone('cape_02');
    (transform as any).dispatchEvent({ type: 'mouseDown', mode: 'translate' });
    b2.position.z -= 0.04;
    b2.updateMatrix();
    transform.object = b2;
    (transform as any).dispatchEvent({ type: 'objectChange' });
    (transform as any).dispatchEvent({ type: 'mouseUp' });
    assertBoneInversesExact(model, skeleton);

    // Snap bone to nearest mesh
    editor.snapBoneToNearestMesh('cape_02');
    assertBoneInversesExact(model, skeleton);

    // Reskin cape region so cape_02 owns vertices
    editor.reskinBoneRegion('cape_01');
    const capeBeforeDissolve = snapshotSkinAttributes(model).get('Hero_Cape')!;
    const bonesBeforeDissolve = skeleton.bones.map((b) => b.name);
    const c3WorldBefore = b3.getWorldPosition(new THREE.Vector3());

    // Dissolve middle bone cape_02 -> merges weights cleanly into cape_01, reparents cape_03
    editor.dissolveBone('cape_02');
    expect(skeleton.bones.some((b) => b.name === 'cape_02')).toBe(false);
    expect(b3.parent?.name).toBe('cape_01');
    const c3WorldAfter = b3.getWorldPosition(new THREE.Vector3());
    expect(c3WorldAfter.distanceTo(c3WorldBefore)).toBeLessThan(1e-4);
    assertBoneInversesExact(model, skeleton);
    assertAllWeightsValid(model, skeleton.bones.length);

    // Delete tip bone cape_03
    editor.deleteBone('cape_03');
    expect(skeleton.bones.some((b) => b.name === 'cape_03')).toBe(false);
    assertBoneInversesExact(model, skeleton);
    assertAllWeightsValid(model, skeleton.bones.length);

    // Undo both deleteBone and dissolveBone -> restores exact bone list, hierarchy, attributes, boneInverses
    editor.undo();
    editor.undo();
    expect(skeleton.bones.map((b) => b.name)).toEqual(bonesBeforeDissolve);
    expect(b3.parent?.name).toBe('cape_02');
    const restoredCapeSnap = snapshotSkinAttributes(model).get('Hero_Cape')!;
    expect(restoredCapeSnap.indices).toEqual(capeBeforeDissolve.indices);
    restoredCapeSnap.weights.forEach((w, idx) => {
      expect(Math.abs(w - capeBeforeDissolve.weights[idx])).toBeLessThan(1e-6);
    });
    assertBoneInversesExact(model, skeleton);

    editor.dispose();
  });

  it('5. isolates cape skin weights from arms so raising upper_arm_l & upper_arm_r 90° causes 0 cape vertex displacement', () => {
    // Check A: makeCapeRig (6x3)
    const fixture = makeCapeRig({ bones: 6, lanes: 3, anchor: 'chest' });
    const restCape6x3 = sampleWorldVertices(fixture.capeMesh!);
    const armL = fixture.skeleton.bones.find((b) => b.name === 'upper_arm_l')!;
    const armR = fixture.skeleton.bones.find((b) => b.name === 'upper_arm_r')!;
    armL.rotation.z = Math.PI / 2;
    armR.rotation.z = -Math.PI / 2;
    const movedCape6x3 = sampleWorldVertices(fixture.capeMesh!);
    const maxDisp6x3 = Math.max(...restCape6x3.map((v, i) => v.distanceTo(movedCape6x3[i])));
    expect(maxDisp6x3).toBeLessThan(1e-6);

    // Check B: chibi-extras autoWeightSkinGroup on wide cape
    const autoModel = buildHumanoidWithWideCape();
    const { skeleton: autoSkel } = autoWeightSkinGroup(autoModel, 'human', {
      templateId: 'chibi-extras',
      extras: { cape: true, tail: false, ears: false },
    });
    const autoCapeMesh = autoModel.getObjectByName('Hero_Cape') as THREE.SkinnedMesh;
    const restAutoCape = sampleWorldVertices(autoCapeMesh);
    autoSkel.bones.find((b) => b.name === 'upper_arm_l')!.rotation.z = Math.PI / 2;
    autoSkel.bones.find((b) => b.name === 'upper_arm_r')!.rotation.z = -Math.PI / 2;
    const movedAutoCape = sampleWorldVertices(autoCapeMesh);
    const maxDispAuto = Math.max(...restAutoCape.map((v, i) => v.distanceTo(movedAutoCape[i])));
    expect(maxDispAuto).toBeLessThan(1e-6);

    // Check C: manual cape added + reskinBoneRegion
    const manualModel = buildHumanoidWithWideCape();
    const { skeleton: manualSkel } = autoWeightSkinGroup(manualModel, 'human', { templateId: 'humanoid' });
    const { editor } = createMountedEditor(manualModel, manualSkel);
    editor.addBone('cape_01', 'chest');
    manualSkel.bones.find((b) => b.name === 'cape_01')!.position.set(0, -0.02, -0.18);
    editor.addBone('cape_02', 'cape_01');
    manualSkel.bones.find((b) => b.name === 'cape_02')!.position.set(0, -0.26, -0.01);
    editor.addBone('cape_03', 'cape_02');
    manualSkel.bones.find((b) => b.name === 'cape_03')!.position.set(0, -0.26, -0.01);
    manualModel.updateMatrixWorld(true);
    editor.syncBoneInverses('cape_01');
    editor.reskinBoneRegion('cape_01');

    const manualCapeMesh = manualModel.getObjectByName('Hero_Cape') as THREE.SkinnedMesh;
    const restManualCape = sampleWorldVertices(manualCapeMesh);
    manualSkel.bones.find((b) => b.name === 'upper_arm_l')!.rotation.z = Math.PI / 2;
    manualSkel.bones.find((b) => b.name === 'upper_arm_r')!.rotation.z = -Math.PI / 2;
    const movedManualCape = sampleWorldVertices(manualCapeMesh);
    const maxDispManual = Math.max(...restManualCape.map((v, i) => v.distanceTo(movedManualCape[i])));
    expect(maxDispManual).toBeLessThan(1e-6);
    editor.dispose();
  });

  it('6. exports rigged cape model via exportCharacterGlb and reloads exact bone hierarchy, SkinnedMesh + Skeleton, and bbox within 0.5%', async () => {
    const fixture = makeCapeRig({ bones: 6, lanes: 3, anchor: 'chest' });
    fixture.rootGroup.updateMatrixWorld(true);
    const boxBefore = new THREE.Box3().setFromObject(fixture.rootGroup);
    const sizeBefore = boxBefore.getSize(new THREE.Vector3());

    const blob = await exportCharacterGlb(fixture.rootGroup, [], {
      characterName: 'CapeExportHero',
      skeletonOnly: false,
      boneNaming: 'default',
      includeMirroredMoves: false,
      selectedClipNames: [],
    });
    expect(blob.size).toBeGreaterThan(500);

    const buffer = await blob.arrayBuffer();
    const loader = new GLTFLoader();
    const parsed = await loader.parseAsync(buffer, '');

    parsed.scene.updateMatrixWorld(true);
    const loadedBones: THREE.Bone[] = [];
    const loadedSkinned: THREE.SkinnedMesh[] = [];
    parsed.scene.traverse((obj) => {
      if ((obj as THREE.Bone).isBone) loadedBones.push(obj as THREE.Bone);
      if ((obj as THREE.SkinnedMesh).isSkinnedMesh) loadedSkinned.push(obj as THREE.SkinnedMesh);
    });

    const origBoneNames = fixture.skeleton.bones.map((b) => b.name).sort();
    const loadedBoneNames = loadedBones.map((b) => b.name).sort();
    expect(loadedBoneNames).toEqual(origBoneNames);

    // Verify exact parent-child relationships for all cape bones
    for (const lane of fixture.groundTruth.laneBoneNames) {
      for (let i = 0; i < lane.length; i++) {
        const bone = loadedBones.find((b) => b.name === lane[i])!;
        expect(bone).toBeDefined();
        const expectedParent = i === 0 ? fixture.groundTruth.anchorBoneId : lane[i - 1];
        expect(bone.parent?.name).toBe(expectedParent);
      }
    }

    expect(loadedSkinned.length).toBeGreaterThanOrEqual(2);
    const loadedCape = loadedSkinned.find((m) => m.name === 'Hero_Cape');
    expect(loadedCape).toBeDefined();
    expect(loadedCape!.skeleton).toBeDefined();
    expect(loadedCape!.skeleton.bones.length).toBeGreaterThan(0);

    const boxAfter = new THREE.Box3().setFromObject(parsed.scene);
    const sizeAfter = boxAfter.getSize(new THREE.Vector3());
    expect(Math.abs(sizeAfter.x - sizeBefore.x) / Math.max(sizeBefore.x, 1e-4)).toBeLessThanOrEqual(0.005);
    expect(Math.abs(sizeAfter.y - sizeBefore.y) / Math.max(sizeBefore.y, 1e-4)).toBeLessThanOrEqual(0.005);
    expect(Math.abs(sizeAfter.z - sizeBefore.z) / Math.max(sizeBefore.z, 1e-4)).toBeLessThanOrEqual(0.005);
  });
});
