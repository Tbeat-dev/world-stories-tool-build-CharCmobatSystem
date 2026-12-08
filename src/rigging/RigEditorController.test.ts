import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { RigEditorController } from './RigEditorController';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';

function makeTransformControls() {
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

function makeEditor() {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 50);
  camera.position.set(0, 1, 4);
  const canvas = {
    addEventListener() {},
    removeEventListener() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
  } as unknown as HTMLCanvasElement;
  const rootGroup = new THREE.Group();
  const root = new THREE.Bone(); root.name = 'root';
  const hips = new THREE.Bone(); hips.name = 'hips'; hips.position.y = 0.5; root.add(hips);
  const armL = new THREE.Bone(); armL.name = 'upper_arm_l'; armL.position.x = 0.2; hips.add(armL);
  const handL = new THREE.Bone(); handL.name = 'hand_l'; handL.position.x = 0.2; armL.add(handL);
  const armR = new THREE.Bone(); armR.name = 'upper_arm_r'; armR.position.x = -0.2; hips.add(armR);
  const head = new THREE.Bone(); head.name = 'head'; head.position.y = 0.35; hips.add(head);
  rootGroup.add(root);
  const skeleton = new THREE.Skeleton([root, hips, armL, handL, armR, head]);
  skeleton.calculateInverses();
  const geometry = new THREE.BoxGeometry(0.3, 0.5, 0.2);
  const positions = geometry.getAttribute('position');
  const indices = new Uint16Array(positions.count * 4);
  const weights = new Float32Array(positions.count * 4);
  for (let vertex = 0; vertex < positions.count; vertex++) {
    indices[vertex * 4] = 2;
    weights[vertex * 4] = 1;
  }
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(indices, 4));
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights, 4));
  const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshBasicMaterial());
  mesh.bind(skeleton);
  rootGroup.add(mesh);
  rootGroup.updateMatrixWorld(true);
  const helper = new THREE.SkeletonHelper(rootGroup);
  scene.add(rootGroup, helper);
  const transform = makeTransformControls();
  const selected: Array<string | null> = [];
  let playing = true;
  const editor = new RigEditorController(
    scene,
    camera,
    canvas,
    {} as OrbitControls,
    transform,
    { onSelectBone: (name) => selected.push(name), onStructureChanged: () => {} },
    () => playing,
    (value) => { playing = value; }
  );
  editor.setRig(rootGroup, skeleton, helper, []);
  return { editor, rootGroup, skeleton, armL, armR, handL, transform, mesh, getPlaying: () => playing, selected };
}

describe('RigEditorController', () => {
  it('keeps child world transforms when selected-bone-only mode is active and supports drag undo', () => {
    const { editor, armL, handL, transform, getPlaying } = makeEditor();
    editor.setEnabled(true);
    editor.selectBone('upper_arm_l');
    editor.setOnlySelectedBone(true);
    armL.updateMatrixWorld(true);
    const childWorldBefore = handL.getWorldPosition(new THREE.Vector3());
    const armPositionBefore = armL.position.clone();

    (transform as any).dispatchEvent({ type: 'mouseDown', mode: 'translate' });
    armL.position.x += 0.35;
    armL.updateMatrix();
    transform.object = armL;
    (transform as any).dispatchEvent({ type: 'objectChange' });
    (transform as any).dispatchEvent({ type: 'mouseUp', mode: 'translate' });

    expect(handL.getWorldPosition(new THREE.Vector3()).distanceTo(childWorldBefore)).toBeLessThan(1e-5);
    expect(armL.position.x).not.toBeCloseTo(armPositionBefore.x);
    editor.undo();
    expect(armL.position.x).toBeCloseTo(armPositionBefore.x);
    expect(getPlaying()).toBe(false);
    editor.setEnabled(false);
    expect(getPlaying()).toBe(true);
    editor.dispose();
  });

  it('supports mirror, reparent, add/delete, reset, and undo/redo without invalid skin indices', () => {
    const { editor, skeleton, armL, armR, transform, mesh } = makeEditor();
    editor.setEnabled(true);
    editor.setMirror(true);
    editor.selectBone('upper_arm_l');
    (transform as any).dispatchEvent({ type: 'mouseDown', mode: 'translate' });
    armL.position.x = 0.42;
    armL.updateMatrix();
    transform.object = armL;
    (transform as any).dispatchEvent({ type: 'objectChange' });
    (transform as any).dispatchEvent({ type: 'mouseUp', mode: 'translate' });
    expect(armR.position.x).toBeCloseTo(-0.42);
    editor.setMirror(false);

    const added = editor.addBone('tail_01', 'hips');
    expect(skeleton.bones.some((bone) => bone.name === added)).toBe(true);
    editor.reparentBone(added, 'head');
    expect(skeleton.bones.find((bone) => bone.name === added)?.parent?.name).toBe('head');
    editor.renameBone(added, 'tail_tip');
    expect(skeleton.bones.some((bone) => bone.name === 'tail_tip')).toBe(true);
    editor.deleteBone('tail_tip');
    expect(skeleton.bones.some((bone) => bone.name === 'tail_tip')).toBe(false);
    editor.undo();
    expect(skeleton.bones.some((bone) => bone.name === 'tail_tip')).toBe(true);
    editor.redo();
    expect(skeleton.bones.some((bone) => bone.name === 'tail_tip')).toBe(false);
    editor.resetAll();
    expect(skeleton.bones).toHaveLength(6);
    const skinIndices = mesh.geometry.getAttribute('skinIndex');
    for (let i = 0; i < skinIndices.count; i++) {
      for (let slot = 0; slot < skinIndices.itemSize; slot++) expect(skinIndices.getComponent(i, slot)).toBeLessThan(skeleton.bones.length);
    }
    editor.setEnabled(false);
    editor.dispose();
  });

  it('preserves attached accessory objects through bone delete and undo', () => {
    const { editor, rootGroup } = makeEditor();
    const ear = editor.addBone('ear_l', 'head');
    const head = rootGroup.getObjectByName('head') as THREE.Bone;
    const earBone = rootGroup.getObjectByName(ear) as THREE.Bone;
    const accessory = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), new THREE.MeshBasicMaterial());
    accessory.position.set(0.04, 0.03, 0.02);
    earBone.add(accessory);
    rootGroup.updateMatrixWorld(true);
    const worldBefore = accessory.getWorldPosition(new THREE.Vector3());

    editor.deleteBone(ear);
    expect(accessory.parent).toBe(head);
    expect(accessory.getWorldPosition(new THREE.Vector3()).distanceTo(worldBefore)).toBeLessThan(1e-5);
    editor.undo();
    expect(accessory.parent).toBe(earBone);
    expect(accessory.getWorldPosition(new THREE.Vector3()).distanceTo(worldBefore)).toBeLessThan(1e-5);
    editor.dispose();
  });

  it('keeps preview edits, undo history, and template reset baseline when the staged rig is committed', () => {
    const { editor, rootGroup, skeleton, armL, transform } = makeEditor();
    editor.setEnabled(true);
    editor.selectBone('upper_arm_l');
    (transform as any).dispatchEvent({ type: 'mouseDown', mode: 'translate' });
    armL.position.x = 0.48;
    armL.updateMatrix();
    transform.object = armL;
    (transform as any).dispatchEvent({ type: 'objectChange' });
    (transform as any).dispatchEvent({ type: 'mouseUp', mode: 'translate' });
    const replacementHelper = new THREE.SkeletonHelper(rootGroup);

    editor.setRig(rootGroup, skeleton, replacementHelper, []);
    expect(editor.isEnabled).toBe(true);
    expect(editor.undoCount).toBe(1);
    editor.resetAll();
    expect(armL.position.x).toBeCloseTo(0.2);
    editor.setEnabled(false);
    editor.dispose();
  });
});
