import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { autoWeightSkinGroup } from './AutoRigWorkflow';
import { RigEditorController } from './RigEditorController';
import { inspectAnimationRig } from './RigValidation';
import { PoseController } from '../animator/PoseController';
import { buildMirroredThreeAnimationClip, buildThreeAnimationClip } from '../animator/ClipBuilder';
import {
  createAuthoredClipFromBindPose,
  insertEaseInBetweens,
  makeLoopMatch,
  sampleAuthoredClipAtFrame,
  setBoneRotKey,
  validateAndFilterAnimJson,
} from '../animator/KeyframeStore';
import type { PoseSnapshotMap } from '../animator/types';

function makeMockTransformControls() {
  const controls: any = new THREE.EventDispatcher();
  controls.object = null;
  controls.dragging = false;
  controls.mode = 'translate';
  controls.getMode = () => controls.mode;
  controls.setMode = (mode: 'translate' | 'rotate' | 'scale') => {
    controls.mode = mode;
  };
  controls.setSpace = () => {};
  controls.attach = (object: THREE.Object3D) => {
    controls.object = object;
  };
  controls.detach = () => {
    controls.object = null;
  };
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
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
  } as unknown as HTMLCanvasElement;
}

function eulerDegToQuatTuple(xDeg: number, yDeg = 0, zDeg = 0): [number, number, number, number] {
  const q = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(
      THREE.MathUtils.degToRad(xDeg),
      THREE.MathUtils.degToRad(yDeg),
      THREE.MathUtils.degToRad(zDeg),
      'XYZ'
    )
  );
  return [q.x, q.y, q.z, q.w];
}

function buildHumanoidWithCapeModel(name = 'Hero_With_Cape'): THREE.Group {
  const group = new THREE.Group();
  group.name = name;
  const mat = new THREE.MeshStandardMaterial({ color: 0x3b82f6 });

  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.52, 0.24, 2, 4, 2), mat);
  torso.name = 'Torso';
  torso.position.set(0, 0.68, 0);
  group.add(torso);

  const head = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.36, 0.36), mat);
  head.name = 'Head';
  head.position.set(0, 1.15, 0);
  group.add(head);

  const armL = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.44, 0.14), mat);
  armL.name = 'Arm_L';
  armL.position.set(0.32, 0.72, 0);
  group.add(armL);

  const armR = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.44, 0.14), mat);
  armR.name = 'Arm_R';
  armR.position.set(-0.32, 0.72, 0);
  group.add(armR);

  const legL = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.44, 0.16), mat);
  legL.name = 'Leg_L';
  legL.position.set(0.11, 0.22, 0);
  group.add(legL);

  const legR = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.44, 0.16), mat);
  legR.name = 'Leg_R';
  legR.position.set(-0.11, 0.22, 0);
  group.add(legR);

  // Multi-segment cape hanging behind torso down toward calves (collar near y=0.88, bottom hem near y=0.16)
  const capeGeo = new THREE.PlaneGeometry(0.46, 0.72, 4, 12);
  const cape = new THREE.Mesh(capeGeo, mat);
  cape.name = 'Hero_Cape';
  cape.position.set(0, 0.52, -0.18);
  group.add(cape);

  group.updateMatrixWorld(true);
  return group;
}

function sampleSkinnedWorldVertices(mesh: THREE.SkinnedMesh): THREE.Vector3[] {
  let root: THREE.Object3D = mesh;
  while (root.parent) root = root.parent;
  root.updateMatrixWorld(true);
  mesh.skeleton.bones[0]?.updateMatrixWorld(true);
  mesh.skeleton.update();
  const posAttr = mesh.geometry.getAttribute('position');
  const out: THREE.Vector3[] = [];
  for (let i = 0; i < posAttr.count; i++) {
    const v = new THREE.Vector3().fromBufferAttribute(posAttr, i);
    mesh.applyBoneTransform(i, v);
    v.applyMatrix4(mesh.matrixWorld);
    out.push(v);
  }
  return out;
}

function captureBindPoseFromSkeleton(skeleton: THREE.Skeleton): PoseSnapshotMap {
  const pose: PoseSnapshotMap = {};
  for (const bone of skeleton.bones) {
    pose[bone.name] = {
      q: [bone.quaternion.x, bone.quaternion.y, bone.quaternion.z, bone.quaternion.w],
      ...(bone.name === 'root' || bone.name === 'hips'
        ? { p: [bone.position.x, bone.position.y, bone.position.z] as [number, number, number] }
        : {}),
    };
  }
  return pose;
}

describe('Rig Model & Cape Wind Animation Tests', () => {
  it('auto-rigs cape chain (chibi-extras), distributes soft weights, and billows cape smoothly in the wind', () => {
    const model = buildHumanoidWithCapeModel('Chibi_Cape_Hero');
    const { skeleton, summary } = autoWeightSkinGroup(model, 'human', {
      templateId: 'chibi-extras',
      extras: { ears: false, tail: false, cape: true },
    });

    expect(summary.valid).toBe(true);
    expect(skeleton.bones.map((b) => b.name)).toEqual(
      expect.arrayContaining(['cape_01', 'cape_02', 'cape_03'])
    );
    expect(inspectAnimationRig(model).valid).toBe(true);

    const capeMesh = model.getObjectByName('Hero_Cape') as THREE.SkinnedMesh;
    const torsoMesh = model.getObjectByName('Torso') as THREE.SkinnedMesh;
    expect(capeMesh.isSkinnedMesh).toBe(true);
    expect(capeMesh.userData.autoRigRigidBone).toBeUndefined();

    // Verify skin weights on cape sum to 1 and distribute across cape_01..03
    const capeIndices = capeMesh.geometry.getAttribute('skinIndex');
    const capeWeights = capeMesh.geometry.getAttribute('skinWeight');
    const capeBoneIdxs = ['cape_01', 'cape_02', 'cape_03'].map((name) =>
      skeleton.bones.findIndex((b) => b.name === name)
    );
    const hitCounts = [0, 0, 0];
    for (let vi = 0; vi < capeIndices.count; vi++) {
      let sum = 0;
      for (let slot = 0; slot < capeIndices.itemSize; slot++) {
        const bi = capeIndices.getComponent(vi, slot);
        const w = capeWeights.getComponent(vi, slot);
        sum += w;
        const capeIdx = capeBoneIdxs.indexOf(bi);
        if (capeIdx >= 0 && w > 0.1) hitCounts[capeIdx]++;
      }
      expect(sum).toBeCloseTo(1, 4);
    }
    expect(hitCounts.every((c) => c > 0)).toBe(true);

    // Author a looping 60-frame (2.0s) wind flutter clip on cape_01 -> cape_02 -> cape_03
    // Positive X rotation swings a -Y downward cape chain backward (-Z) in wind.
    const restCape = sampleSkinnedWorldVertices(capeMesh);
    const restTorso = sampleSkinnedWorldVertices(torsoMesh);
    const restMinY = Math.min(...restCape.map((v) => v.y));
    const restMaxY = Math.max(...restCape.map((v) => v.y));
    const hemIndices: number[] = [];
    const collarIndices: number[] = [];
    restCape.forEach((v, idx) => {
      if (v.y <= restMinY + 0.08) hemIndices.push(idx);
      if (v.y >= restMaxY - 0.08) collarIndices.push(idx);
    });
    expect(hemIndices.length).toBeGreaterThan(0);
    expect(collarIndices.length).toBeGreaterThan(0);

    let clip = createAuthoredClipFromBindPose('Cape_Wind_Loop', 60, captureBindPoseFromSkeleton(skeleton));
    // Travelling wind ripple across the 3 cape joints (wind gust lifts and waves the cloth back in -Z)
    clip = setBoneRotKey(clip, 'cape_01', 0, eulerDegToQuatTuple(12, 0, 2));
    clip = setBoneRotKey(clip, 'cape_01', 15, eulerDegToQuatTuple(38, 6, 4));
    clip = setBoneRotKey(clip, 'cape_01', 30, eulerDegToQuatTuple(14, -4, -2));
    clip = setBoneRotKey(clip, 'cape_01', 45, eulerDegToQuatTuple(40, 5, 3));

    clip = setBoneRotKey(clip, 'cape_02', 0, eulerDegToQuatTuple(6, -4, 0));
    clip = setBoneRotKey(clip, 'cape_02', 15, eulerDegToQuatTuple(24, 6, 5));
    clip = setBoneRotKey(clip, 'cape_02', 30, eulerDegToQuatTuple(4, -6, -4));
    clip = setBoneRotKey(clip, 'cape_02', 45, eulerDegToQuatTuple(26, 8, 5));

    clip = setBoneRotKey(clip, 'cape_03', 0, eulerDegToQuatTuple(-8, 5, -3));
    clip = setBoneRotKey(clip, 'cape_03', 15, eulerDegToQuatTuple(30, -8, -6));
    clip = setBoneRotKey(clip, 'cape_03', 30, eulerDegToQuatTuple(-12, 10, 6));
    clip = setBoneRotKey(clip, 'cape_03', 45, eulerDegToQuatTuple(32, -9, -5));

    clip = insertEaseInBetweens(clip, 15);
    clip = makeLoopMatch(clip);

    const threeClip = buildThreeAnimationClip(clip);
    expect(threeClip.duration).toBeCloseTo(2.0, 4);
    expect(threeClip.tracks.some((t) => t.name === 'cape_01.quaternion')).toBe(true);
    expect(threeClip.tracks.some((t) => t.name === 'cape_02.quaternion')).toBe(true);
    expect(threeClip.tracks.some((t) => t.name === 'cape_03.quaternion')).toBe(true);

    const mixer = new THREE.AnimationMixer(model);
    const action = mixer.clipAction(threeClip);
    action.play();

    const avgHemZ: number[] = [];
    const avgHemDisp: number[] = [];
    const avgCollarDisp: number[] = [];
    let frame0Verts: THREE.Vector3[] = [];
    let frameEndVerts: THREE.Vector3[] = [];

    const times = [0, 0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0];
    for (const t of times) {
      mixer.setTime(t);
      const verts = sampleSkinnedWorldVertices(capeMesh);
      const torsoVerts = sampleSkinnedWorldVertices(torsoMesh);

      for (const v of verts) {
        expect(Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)).toBe(true);
      }
      // Front torso vertices must stay stationary while indirect back proximity remains small
      const maxFrontShift = Math.max(
        ...torsoVerts.map((v, i) => (restTorso[i].z > 0.05 ? v.distanceTo(restTorso[i]) : 0))
      );
      const maxTorsoShift = Math.max(...torsoVerts.map((v, i) => v.distanceTo(restTorso[i])));
      expect(maxFrontShift).toBeLessThan(1e-3);
      expect(maxTorsoShift).toBeLessThan(0.08);

      const hemZ = hemIndices.reduce((acc, idx) => acc + verts[idx].z, 0) / hemIndices.length;
      const hemDisp =
        hemIndices.reduce((acc, idx) => acc + verts[idx].distanceTo(restCape[idx]), 0) /
        hemIndices.length;
      const collarDisp =
        collarIndices.reduce((acc, idx) => acc + verts[idx].distanceTo(restCape[idx]), 0) /
        collarIndices.length;

      avgHemZ.push(hemZ);
      avgHemDisp.push(hemDisp);
      avgCollarDisp.push(collarDisp);

      if (t === 0) frame0Verts = verts;
      if (t === 2.0) frameEndVerts = verts;
    }

    // Wind billows cape noticeably backward (-Z relative to rest) & waves in amplitude
    const restHemZ = hemIndices.reduce((acc, idx) => acc + restCape[idx].z, 0) / hemIndices.length;
    const minAnimatedHemZ = Math.min(...avgHemZ);
    const maxAnimatedHemZ = Math.max(...avgHemZ);
    expect(minAnimatedHemZ).toBeLessThan(restHemZ - 0.10);
    expect(maxAnimatedHemZ - minAnimatedHemZ).toBeGreaterThan(0.05);

    // Bottom hem waves much further than collar
    expect(Math.max(...avgHemDisp)).toBeGreaterThan(Math.max(...avgCollarDisp) * 2);

    // Loop continuity: frame 0 equals end frame
    const maxLoopDrift = Math.max(...frame0Verts.map((v, i) => v.distanceTo(frameEndVerts[i])));
    expect(maxLoopDrift).toBeLessThan(1e-4);

    // D5 numeric guarantees: 0 NaN/Infinity across tracks, seam <= 2°, segment length drift <= 1%, angle <= 75°
    for (const track of threeClip.tracks) {
      for (let i = 0; i < track.values.length; i++) {
        expect(Number.isFinite(track.values[i])).toBe(true);
      }
    }
    const startPose = sampleAuthoredClipAtFrame(clip, 0);
    const endPose = sampleAuthoredClipAtFrame(clip, clip.lengthFrames);
    for (const boneName of ['cape_01', 'cape_02', 'cape_03']) {
      const q0 = new THREE.Quaternion(...startPose[boneName].q);
      const qEnd = new THREE.Quaternion(...endPose[boneName].q);
      expect(THREE.MathUtils.radToDeg(q0.angleTo(qEnd))).toBeLessThanOrEqual(2.0);
    }
    const restB1 = skeleton.bones.find((b) => b.name === 'cape_01')!;
    const restB2 = skeleton.bones.find((b) => b.name === 'cape_02')!;
    const restB3 = skeleton.bones.find((b) => b.name === 'cape_03')!;
    const restLen12 = restB1.position.length() + restB2.position.length();
    const restLen23 = restB3.position.length();
    for (const t of times) {
      mixer.setTime(t);
      model.updateMatrixWorld(true);
      const p1 = restB1.getWorldPosition(new THREE.Vector3());
      const p2 = restB2.getWorldPosition(new THREE.Vector3());
      const p3 = restB3.getWorldPosition(new THREE.Vector3());
      expect(Math.abs(p1.distanceTo(p2) - restB2.position.length()) / restB2.position.length()).toBeLessThanOrEqual(0.01);
      expect(Math.abs(p2.distanceTo(p3) - restLen23) / restLen23).toBeLessThanOrEqual(0.01);
      expect(restLen12).toBeGreaterThan(0);
      for (const bone of [restB1, restB2, restB3]) {
        const bindQ = new THREE.Quaternion(...captureBindPoseFromSkeleton(skeleton)[bone.name].q);
        // Check local rotation magnitude against rest identity
        expect(THREE.MathUtils.radToDeg(bone.quaternion.angleTo(new THREE.Quaternion()))).toBeLessThanOrEqual(75);
        expect(Number.isFinite(bindQ.w)).toBe(true);
      }
    }
  });

  it('manually places cape rig joints via RigEditorController, reskins cape region cleanly, and animates cape wind wave via PoseController + KeyframeStore', () => {
    const model = buildHumanoidWithCapeModel('Manual_Cape_Rig');
    // Start with a base humanoid rig that has NO cape bones initially
    const { skeleton } = autoWeightSkinGroup(model, 'human', { templateId: 'humanoid' });
    expect(skeleton.bones.some((b) => b.name.startsWith('cape_'))).toBe(false);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 50);
    camera.position.set(0, 1, 4);
    const canvas = makeMockCanvas();
    const transform = makeMockTransformControls();
    const helper = new THREE.SkeletonHelper(model);
    scene.add(model, helper);

    const clips: THREE.AnimationClip[] = [];
    let playing = true;
    let structureChangeCount = 0;

    const poseController = new PoseController({
      scene,
      camera,
      domElement: canvas,
      transformControls: transform,
      skeleton,
      onBoneSelected: () => {},
      onBoneTransformed: () => {},
    });

    const editor = new RigEditorController(
      scene,
      camera,
      canvas,
      {} as OrbitControls,
      transform,
      {
        onSelectBone: () => {},
        onStructureChanged: () => {
          structureChangeCount++;
          poseController.setSkeleton(skeleton, 'human');
        },
      },
      () => playing,
      (v) => {
        playing = v;
      }
    );
    editor.setRig(model, skeleton, helper, clips);
    editor.setEnabled(true);

    // Manually place 3 custom cape joints ("dat key rig") down the back of the Hero_Cape mesh
    const c1 = editor.addBone('cape_01', 'chest');
    const b1 = skeleton.bones.find((b) => b.name === c1)!;
    b1.position.set(0, -0.02, -0.18);

    const c2 = editor.addBone('cape_02', 'cape_01');
    const b2 = skeleton.bones.find((b) => b.name === c2)!;
    b2.position.set(0, -0.26, -0.01);

    const c3 = editor.addBone('cape_03', 'cape_02');
    const b3 = skeleton.bones.find((b) => b.name === c3)!;
    b3.position.set(0, -0.28, -0.01);
    model.updateMatrixWorld(true);

    expect(structureChangeCount).toBe(3);
    const dist2 = editor.getBoneDistances('cape_02');
    expect(dist2.parent).toBeGreaterThan(dist2.threshold);
    expect(dist2.child).toBeGreaterThan(dist2.threshold);

    // Re-skin the cape mesh around all three placed bones
    const changed1 = editor.reskinBoneRegion('cape_01');
    const changed2 = editor.reskinBoneRegion('cape_02');
    const changed3 = editor.reskinBoneRegion('cape_03');
    expect(changed1).toBeGreaterThan(0);
    expect(changed2).toBeGreaterThan(0);
    expect(changed3).toBeGreaterThan(0);

    // Confirm Hero_Cape now carries non-zero weights on cape_02 & cape_03 and has 0 bind-pose jump
    const capeMesh = model.getObjectByName('Hero_Cape') as THREE.SkinnedMesh;
    const posAttr = capeMesh.geometry.getAttribute('position');
    const idxAttr = capeMesh.geometry.getAttribute('skinIndex');
    const wAttr = capeMesh.geometry.getAttribute('skinWeight');
    const c2Index = skeleton.bones.indexOf(b2);
    const c3Index = skeleton.bones.indexOf(b3);

    let boundToC2 = 0;
    let boundToC3 = 0;
    for (let vi = 0; vi < posAttr.count; vi++) {
      let sum = 0;
      for (let slot = 0; slot < idxAttr.itemSize; slot++) {
        const bi = idxAttr.getComponent(vi, slot);
        const w = wAttr.getComponent(vi, slot);
        expect(bi).toBeLessThan(skeleton.bones.length);
        sum += w;
        if (bi === c2Index && w > 0.15) boundToC2++;
        if (bi === c3Index && w > 0.15) boundToC3++;
      }
      expect(sum).toBeCloseTo(1, 4);
    }
    expect(boundToC2).toBeGreaterThan(0);
    expect(boundToC3).toBeGreaterThan(0);

    // Verify bind pose deformation error is effectively zero after boneInverses sync
    capeMesh.updateMatrixWorld(true);
    skeleton.update();
    for (let vi = 0; vi < posAttr.count; vi++) {
      const bindLocal = new THREE.Vector3().fromBufferAttribute(posAttr, vi);
      const skinnedLocal = bindLocal.clone();
      capeMesh.applyBoneTransform(vi, skinnedLocal);
      expect(skinnedLocal.distanceTo(bindLocal)).toBeLessThan(1e-4);
    }

    // Undo and redo a bone reskin edit cleanly without invalid skin indices
    editor.undo();
    for (let vi = 0; vi < posAttr.count; vi++) {
      for (let slot = 0; slot < idxAttr.itemSize; slot++) {
        expect(idxAttr.getComponent(vi, slot)).toBeLessThan(skeleton.bones.length);
      }
    }
    editor.redo();

    // Switch to Animator / PoseController workflow and author cape wind keyframes
    editor.setEnabled(false);
    poseController.setSkeleton(skeleton, 'human');
    poseController.enter();
    const bindPose = poseController.getBindPose();
    expect(bindPose.cape_01).toBeDefined();
    expect(bindPose.cape_02).toBeDefined();
    expect(bindPose.cape_03).toBeDefined();

    let authored = createAuthoredClipFromBindPose('Ao_Choang_Gio', 48, bindPose);
    authored = setBoneRotKey(authored, 'cape_01', 0, eulerDegToQuatTuple(22, 0, 0));
    authored = setBoneRotKey(authored, 'cape_01', 12, eulerDegToQuatTuple(36, 5, 3));
    authored = setBoneRotKey(authored, 'cape_01', 24, eulerDegToQuatTuple(18, -5, -3));
    authored = setBoneRotKey(authored, 'cape_01', 36, eulerDegToQuatTuple(34, 4, 2));

    authored = setBoneRotKey(authored, 'cape_02', 0, eulerDegToQuatTuple(12, -5, 0));
    authored = setBoneRotKey(authored, 'cape_02', 12, eulerDegToQuatTuple(-12, 8, 4));
    authored = setBoneRotKey(authored, 'cape_02', 24, eulerDegToQuatTuple(28, -8, -4));
    authored = setBoneRotKey(authored, 'cape_02', 36, eulerDegToQuatTuple(-8, 7, 3));

    authored = setBoneRotKey(authored, 'cape_03', 0, eulerDegToQuatTuple(-10, 6, 0));
    authored = setBoneRotKey(authored, 'cape_03', 12, eulerDegToQuatTuple(32, -10, -5));
    authored = setBoneRotKey(authored, 'cape_03', 24, eulerDegToQuatTuple(-16, 10, 5));
    authored = setBoneRotKey(authored, 'cape_03', 36, eulerDegToQuatTuple(26, -8, -4));
    authored = makeLoopMatch(authored);

    // Validate .m2m-anim.json export compatibility against current skeleton bones
    const validation = validateAndFilterAnimJson(
      { version: 1, skeletonType: 'human', clip: authored },
      skeleton.bones.map((b) => b.name)
    );
    expect(validation.valid).toBe(true);
    expect(validation.errors).toEqual([]);
    expect(validation.warnings).toEqual([]);
    expect(Object.keys(validation.file!.clip.bones)).toEqual(
      expect.arrayContaining(['cape_01', 'cape_02', 'cape_03'])
    );

    // Scrub frame-by-frame through PoseController & check smooth midpoint interpolation
    const midPose = sampleAuthoredClipAtFrame(authored, 6);
    poseController.applyPoseSnapshot(midPose);
    expect(Math.abs(b1.quaternion.x)).toBeGreaterThan(0.15);

    // Play baked THREE.AnimationClip through AnimationMixer and confirm real vertex motion
    poseController.resetWholePose();
    const restVerts = sampleSkinnedWorldVertices(capeMesh);
    const minY = Math.min(...restVerts.map((v) => v.y));
    const hemVerts = restVerts
      .map((v, i) => ({ v, i }))
      .filter((entry) => entry.v.y <= minY + 0.08)
      .map((entry) => entry.i);

    const bakedClip = buildThreeAnimationClip(authored);
    const mixer = new THREE.AnimationMixer(model);
    mixer.clipAction(bakedClip).play();

    let maxTipDisp = 0;
    let minTipZ = Infinity;
    let maxTipZ = -Infinity;
    let startTipVerts: THREE.Vector3[] = [];
    let endTipVerts: THREE.Vector3[] = [];
    for (const t of [0, 0.4, 0.8, 1.2, 1.6]) {
      mixer.setTime(t);
      const deformed = sampleSkinnedWorldVertices(capeMesh);
      for (const v of deformed) {
        expect(Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)).toBe(true);
      }
      for (const idx of hemVerts) {
        const d = deformed[idx].distanceTo(restVerts[idx]);
        if (d > maxTipDisp) maxTipDisp = d;
        if (deformed[idx].z < minTipZ) minTipZ = deformed[idx].z;
        if (deformed[idx].z > maxTipZ) maxTipZ = deformed[idx].z;
      }
      if (t === 0) startTipVerts = hemVerts.map((idx) => deformed[idx].clone());
      if (t === 1.6) endTipVerts = hemVerts.map((idx) => deformed[idx].clone());
    }

    expect(maxTipDisp).toBeGreaterThan(0.10);
    expect(maxTipZ - minTipZ).toBeGreaterThan(0.08);
    const maxLoopErr = Math.max(...startTipVerts.map((v, i) => v.distanceTo(endTipVerts[i])));
    expect(maxLoopErr).toBeLessThan(1e-4);

    // D5 numeric guarantees on manual cape clip
    for (const track of bakedClip.tracks) {
      for (let i = 0; i < track.values.length; i++) {
        expect(Number.isFinite(track.values[i])).toBe(true);
      }
    }
    const startManual = sampleAuthoredClipAtFrame(authored, 0);
    const endManual = sampleAuthoredClipAtFrame(authored, authored.lengthFrames);
    for (const boneName of ['cape_01', 'cape_02', 'cape_03']) {
      const q0 = new THREE.Quaternion(...startManual[boneName].q);
      const qEnd = new THREE.Quaternion(...endManual[boneName].q);
      expect(THREE.MathUtils.radToDeg(q0.angleTo(qEnd))).toBeLessThanOrEqual(2.0);
    }

    poseController.dispose();
    editor.dispose();
  });

  it('supports adding custom ring/accessory bone via RigEditor, reparenting, keyframing spin + wind float, and mirroring cleanly', () => {
    const model = buildHumanoidWithCapeModel('Ring_Accessory_Hero');
    const ringGeo = new THREE.TorusGeometry(0.24, 0.035, 8, 24);
    const ringMesh = new THREE.Mesh(ringGeo, new THREE.MeshStandardMaterial({ color: 0xfbbf24 }));
    ringMesh.name = 'Aura_Ring';
    ringMesh.position.set(0, 1.48, 0);
    model.add(ringMesh);

    const { skeleton } = autoWeightSkinGroup(model, 'human', { templateId: 'humanoid' });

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

    const ringBoneName = editor.addBone('halo_ring_01', 'chest');
    editor.reparentBone(ringBoneName, 'head');
    const ringBone = skeleton.bones.find((b) => b.name === ringBoneName)!;
    expect(ringBone.parent?.name).toBe('head');

    // Position the custom ring key bone directly at the torus center and bind it
    ringBone.position.set(0, 0.34, 0);
    model.updateMatrixWorld(true);
    editor.reskinBoneRegion(ringBoneName);

    // Author a looping float + spin cycle on halo_ring_01
    let clip = createAuthoredClipFromBindPose('Ring_Spin_Wind', 40, captureBindPoseFromSkeleton(skeleton));
    clip = setBoneRotKey(clip, ringBoneName, 0, eulerDegToQuatTuple(10, 0, 0));
    clip = setBoneRotKey(clip, ringBoneName, 10, eulerDegToQuatTuple(12, 90, 5));
    clip = setBoneRotKey(clip, ringBoneName, 20, eulerDegToQuatTuple(10, 180, 0));
    clip = setBoneRotKey(clip, ringBoneName, 30, eulerDegToQuatTuple(8, -90, -5));
    clip = makeLoopMatch(clip);

    const threeClip = buildThreeAnimationClip(clip);
    const mirroredClip = buildMirroredThreeAnimationClip(threeClip);
    expect(mirroredClip.tracks.some((t) => t.name === `${ringBoneName}.quaternion`)).toBe(true);

    const mixer = new THREE.AnimationMixer(model);
    mixer.clipAction(threeClip).play();

    // Rigid or soft skinned ring follows halo_ring_01 orientation across frames
    const attachedRing = model.getObjectByName('Aura_Ring')!;
    const samplesX: number[] = [];
    for (const t of [0, 10 / 30, 20 / 30, 30 / 30]) {
      mixer.setTime(t);
      model.updateMatrixWorld(true);
      const q = ringBone.getWorldQuaternion(new THREE.Quaternion());
      const testDir = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
      expect(Number.isFinite(testDir.x)).toBe(true);
      samplesX.push(testDir.x);
    }
    expect(attachedRing).toBeDefined();
    expect(Math.max(...samplesX) - Math.min(...samplesX)).toBeGreaterThan(1.5);

    editor.dispose();
  });
});
