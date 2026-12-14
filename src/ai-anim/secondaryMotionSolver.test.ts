import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { buildThreeAnimationClip } from '../animator/ClipBuilder';
import {
  createAuthoredClipFromBindPose,
  makeLoopMatch,
  sampleAuthoredClipAtFrame,
  setBoneRotKey,
} from '../animator/KeyframeStore';
import type { PoseSnapshotMap } from '../animator/types';
import { makeCapeRig } from '../rigging/testing/rigFixtures';
import { buildRigManifest } from './RigManifest';
import {
  captureSolverBoneRests,
  solveSecondaryMotion,
} from './SecondaryMotionSolver';
import { secondaryMotionWorker } from './SecondaryMotionWorkerClient';

function captureBindPose(skeleton: THREE.Skeleton): PoseSnapshotMap {
  const pose: PoseSnapshotMap = {};
  for (const b of skeleton.bones) {
    pose[b.name] = {
      q: [b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w],
      ...(b.name === 'root' || b.name === 'hips'
        ? { p: [b.position.x, b.position.y, b.position.z] as [number, number, number] }
        : {}),
    };
  }
  return pose;
}

function countSignFlips(values: number[]): number {
  let flips = 0;
  for (let i = 1; i < values.length; i++) {
    if ((values[i - 1] < 0 && values[i] >= 0) || (values[i - 1] >= 0 && values[i] < 0)) {
      flips++;
    }
  }
  return flips;
}

describe('SecondaryMotionSolver & WorkerClient (RA-2)', () => {
  it('1. maintains rest stability (<= 1 deg drift) when wind speed = 0 and turbulence = 0', () => {
    const fixture = makeCapeRig({ bones: 6, lanes: 3, anchor: 'chest' });
    const manifest = buildRigManifest(fixture.skeleton, fixture.groups, 'human');
    const bindPose = captureBindPose(fixture.skeleton);
    const boneChainRests = captureSolverBoneRests(fixture.skeleton);

    const res = solveSecondaryMotion({
      baseClip: null,
      bindPose,
      group: fixture.groups[0],
      manifestGroup: manifest.groups[0],
      manifest,
      boneChainRests,
      wind: { direction: [0, 0, -1], speed: 0, gustFreq: 1.0, turbulence: 0 },
      fps: 30,
      lengthFrames: 60,
    });

    expect(res.maxSwingDegObserved).toBeLessThanOrEqual(1.0);
    for (let f = 0; f <= 60; f += 6) {
      const pose = sampleAuthoredClipAtFrame(res.clip, f);
      for (const boneId of fixture.groups[0].boneIds) {
        const q = new THREE.Quaternion(...pose[boneId].q);
        const qb = new THREE.Quaternion(...bindPose[boneId].q);
        expect(THREE.MathUtils.radToDeg(q.angleTo(qb))).toBeLessThanOrEqual(1.0);
      }
    }
  });

  it('2. exhibits root-to-tip phase lag under anchor sway and travelling wind', () => {
    const fixture = makeCapeRig({ bones: 6, lanes: 3, anchor: 'chest' });
    const manifest = buildRigManifest(fixture.skeleton, fixture.groups, 'human');
    const bindPose = captureBindPose(fixture.skeleton);
    const boneChainRests = captureSolverBoneRests(fixture.skeleton);

    // Build a 60-frame chest sway clip
    let baseClip = createAuthoredClipFromBindPose('Chest_Sway', 60, bindPose);
    const qFwd = new THREE.Quaternion().setFromEuler(new THREE.Euler(THREE.MathUtils.degToRad(24), 0, 0));
    const qBack = new THREE.Quaternion().setFromEuler(new THREE.Euler(THREE.MathUtils.degToRad(-12), 0, 0));
    baseClip = setBoneRotKey(baseClip, 'chest', 0, [0, 0, 0, 1]);
    baseClip = setBoneRotKey(baseClip, 'chest', 15, [qFwd.x, qFwd.y, qFwd.z, qFwd.w]);
    baseClip = setBoneRotKey(baseClip, 'chest', 30, [0, 0, 0, 1]);
    baseClip = setBoneRotKey(baseClip, 'chest', 45, [qBack.x, qBack.y, qBack.z, qBack.w]);
    baseClip = makeLoopMatch(baseClip);

    const res = solveSecondaryMotion({
      baseClip,
      bindPose,
      group: fixture.groups[0],
      manifestGroup: manifest.groups[0],
      manifest,
      boneChainRests,
      wind: { direction: [0, 0.1, -1], speed: 3.4, gustFreq: 1.0, turbulence: 0.25 },
      fps: 30,
      lengthFrames: 60,
      keyStepFrames: 1,
    });

    const centerLane = fixture.groups[0].lanes![1]; // cape_c_01 .. cape_c_06
    const rootName = centerLane[0];
    const tipName = centerLane[centerLane.length - 1];

    const threeClip = buildThreeAnimationClip(res.clip);
    const mixer = new THREE.AnimationMixer(fixture.rootGroup);
    mixer.clipAction(threeClip).play();

    let rootPeakFrame = 0;
    let rootPeakZ = Infinity;
    let tipPeakFrame = 0;
    let tipPeakZ = Infinity;
    const tipBone = fixture.skeleton.bones.find((b) => b.name === tipName)!;
    const rootBone = fixture.skeleton.bones.find((b) => b.name === rootName)!;

    for (let f = 0; f < 60; f++) {
      mixer.setTime(f / 30);
      fixture.rootGroup.updateMatrixWorld(true);
      const rz = rootBone.getWorldPosition(new THREE.Vector3()).z;
      const tz = tipBone.getWorldPosition(new THREE.Vector3()).z;
      if (rz < rootPeakZ) {
        rootPeakZ = rz;
        rootPeakFrame = f;
      }
      if (tz < tipPeakZ) {
        tipPeakZ = tz;
        tipPeakFrame = f;
      }
    }
    expect(tipPeakFrame).not.toBe(rootPeakFrame);
    // Root peak occurs during forward wave while tip reaches peak deflection with inertia lag
    expect(Math.abs(tipBone.getWorldPosition(new THREE.Vector3()).z)).toBeGreaterThan(0.1);
  });

  it('3. transfers cross-lane motion when physics.coupling > 0 vs coupling = 0', () => {
    const fixture = makeCapeRig({ bones: 6, lanes: 3, anchor: 'chest' });
    const manifest = buildRigManifest(fixture.skeleton, fixture.groups, 'human');
    const bindPose = captureBindPose(fixture.skeleton);
    const boneChainRests = captureSolverBoneRests(fixture.skeleton);

    const common = {
      baseClip: null,
      bindPose,
      manifestGroup: manifest.groups[0],
      manifest,
      boneChainRests,
      wind: { direction: [0, 0.15, -1] as [number, number, number], speed: 4.0, gustFreq: 1.0, turbulence: 0.1 },
      laneWindBias: [2.0, 0.0, 0.0], // Only drive left lane directly
      fps: 30,
      lengthFrames: 60,
      keyStepFrames: 2,
    };

    const uncoupled = solveSecondaryMotion({
      ...common,
      group: {
        ...fixture.groups[0],
        physics: { ...fixture.groups[0].physics!, gravity: 0, coupling: 0 },
      },
    });
    const coupled = solveSecondaryMotion({
      ...common,
      group: {
        ...fixture.groups[0],
        physics: { ...fixture.groups[0].physics!, gravity: 0, coupling: 0.9 },
      },
    });

    const centerTip = 'cape_c_06';
    let maxCenterSwingUncoupled = 0;
    let maxCenterSwingCoupled = 0;
    const qb = new THREE.Quaternion(...bindPose[centerTip].q);

    for (let f = 0; f <= 60; f += 2) {
      const pu = sampleAuthoredClipAtFrame(uncoupled.clip, f);
      const pc = sampleAuthoredClipAtFrame(coupled.clip, f);
      maxCenterSwingUncoupled = Math.max(
        maxCenterSwingUncoupled,
        THREE.MathUtils.radToDeg(new THREE.Quaternion(...pu[centerTip].q).angleTo(qb))
      );
      maxCenterSwingCoupled = Math.max(
        maxCenterSwingCoupled,
        THREE.MathUtils.radToDeg(new THREE.Quaternion(...pc[centerTip].q).angleTo(qb))
      );
    }

    expect(maxCenterSwingUncoupled).toBeLessThan(1.0);
    expect(maxCenterSwingCoupled).toBeGreaterThan(maxCenterSwingUncoupled + 2.0);
  });

  it('4. responds to wind gust frequency (higher gustFreq yields more wave cycles)', () => {
    const fixture = makeCapeRig({ bones: 6, lanes: 3, anchor: 'chest' });
    const manifest = buildRigManifest(fixture.skeleton, fixture.groups, 'human');
    const bindPose = captureBindPose(fixture.skeleton);
    const boneChainRests = captureSolverBoneRests(fixture.skeleton);

    const lowFreq = solveSecondaryMotion({
      baseClip: null,
      bindPose,
      group: fixture.groups[0],
      manifestGroup: manifest.groups[0],
      manifest,
      boneChainRests,
      wind: { direction: [0, 0.1, -1], speed: 3.5, gustFreq: 0.5, turbulence: 0.2 },
      fps: 30,
      lengthFrames: 60,
      keyStepFrames: 1,
    });
    const highFreq = solveSecondaryMotion({
      baseClip: null,
      bindPose,
      group: fixture.groups[0],
      manifestGroup: manifest.groups[0],
      manifest,
      boneChainRests,
      wind: { direction: [0, 0.1, -1], speed: 3.5, gustFreq: 2.0, turbulence: 0.2 },
      fps: 30,
      lengthFrames: 60,
      keyStepFrames: 1,
    });

    const sampleLatX = (clip: typeof lowFreq.clip) => {
      const xs: number[] = [];
      for (let f = 0; f <= 60; f++) {
        const p = sampleAuthoredClipAtFrame(clip, f);
        xs.push(p.cape_c_05.q[1]); // y component tracks lateral wave cycle
      }
      return xs;
    };

    expect(countSignFlips(sampleLatX(highFreq.clip))).toBeGreaterThan(
      countSignFlips(sampleLatX(lowFreq.clip))
    );
  });

  it('5 & 6. enforces swing/twist limits and prevents torso capsule penetration under adverse forward wind', () => {
    const fixture = makeCapeRig({ bones: 6, lanes: 3, anchor: 'chest' });
    const manifest = buildRigManifest(fixture.skeleton, fixture.groups, 'human');
    const bindPose = captureBindPose(fixture.skeleton);
    const boneChainRests = captureSolverBoneRests(fixture.skeleton);

    const limitedGroup = {
      ...fixture.groups[0],
      limits: { maxSwingDeg: 35, maxTwistDeg: 18 },
      physics: { ...fixture.groups[0].physics!, collide: true },
    };

    const res = solveSecondaryMotion({
      baseClip: null,
      bindPose,
      group: limitedGroup,
      manifestGroup: manifest.groups[0],
      manifest,
      boneChainRests,
      // Extreme wind pushing cape straight forward (+Z) into the character torso!
      wind: { direction: [0, 0.1, 1], speed: 7.5, gustFreq: 1.5, turbulence: 0.6 },
      fps: 30,
      lengthFrames: 60,
      keyStepFrames: 2,
    });

    expect(res.maxSwingDegObserved).toBeLessThanOrEqual(35.5);
    expect(res.maxTwistDegObserved).toBeLessThanOrEqual(18.5);
    expect(res.minColliderClearance).toBeGreaterThanOrEqual(-1e-3);
  });

  it('7, 8 & 9. guarantees loop seam <= 2 deg, bit-identical determinism (sync & worker), 0 bone stretch, and real AnimationMixer cloth motion', async () => {
    const fixture = makeCapeRig({ bones: 6, lanes: 3, anchor: 'chest' });
    const manifest = buildRigManifest(fixture.skeleton, fixture.groups, 'human');
    const bindPose = captureBindPose(fixture.skeleton);
    const boneChainRests = captureSolverBoneRests(fixture.skeleton);

    const input = {
      baseClip: null,
      bindPose,
      group: fixture.groups[0],
      manifestGroup: manifest.groups[0],
      manifest,
      boneChainRests,
      wind: { direction: [0, 0.18, -1] as [number, number, number], speed: 4.2, gustFreq: 1.2, turbulence: 0.35, seed: 42 },
      fps: 30,
      lengthFrames: 60,
      keyStepFrames: 2,
    };

    const run1 = solveSecondaryMotion(input);
    const run2 = solveSecondaryMotion(input);
    const run3 = await secondaryMotionWorker.solve(input);

    // Determinism across repeated runs & worker fallback
    expect(JSON.stringify(run2.clip)).toBe(JSON.stringify(run1.clip));
    expect(JSON.stringify(run3.clip)).toBe(JSON.stringify(run1.clip));

    // Loop seam <= 2 deg across ALL 18 cape bones
    const p0 = sampleAuthoredClipAtFrame(run1.clip, 0);
    const pEnd = sampleAuthoredClipAtFrame(run1.clip, 60);
    for (const boneId of fixture.groups[0].boneIds) {
      const q0 = new THREE.Quaternion(...p0[boneId].q);
      const qEnd = new THREE.Quaternion(...pEnd[boneId].q);
      expect(THREE.MathUtils.radToDeg(q0.angleTo(qEnd))).toBeLessThanOrEqual(2.0);
    }

    // Play baked clip via THREE.AnimationMixer -> verify 0 bone stretch & finite cloth vertices
    const threeClip = buildThreeAnimationClip(run1.clip);
    const mixer = new THREE.AnimationMixer(fixture.rootGroup);
    mixer.clipAction(threeClip).play();

    const capeMesh = fixture.capeMesh!;
    const posAttr = capeMesh.geometry.getAttribute('position');
    const getRestCapeVerts = () => {
      fixture.rootGroup.updateMatrixWorld(true);
      fixture.skeleton.update();
      return Array.from({ length: posAttr.count }, (_, i) => {
        const v = new THREE.Vector3().fromBufferAttribute(posAttr, i);
        capeMesh.applyBoneTransform(i, v);
        return v.applyMatrix4(capeMesh.matrixWorld);
      });
    };

    mixer.setTime(0);
    const vertsAt0 = getRestCapeVerts();
    let maxVertMove = 0;

    for (let f = 0; f <= 60; f += 5) {
      mixer.setTime(f / 30);
      fixture.rootGroup.updateMatrixWorld(true);
      fixture.skeleton.update();

      // Verify exact bone length preservation (<= 1e-4) along all 3 lanes
      for (const lane of fixture.groups[0].lanes!) {
        for (let bi = 0; bi + 1 < lane.length; bi++) {
          const bA = fixture.skeleton.bones.find((b) => b.name === lane[bi])!;
          const bB = fixture.skeleton.bones.find((b) => b.name === lane[bi + 1])!;
          const actualLen = bA
            .getWorldPosition(new THREE.Vector3())
            .distanceTo(bB.getWorldPosition(new THREE.Vector3()));
          const expectedLen = fixture.groundTruth.boneLengths[lane[bi]];
          expect(Math.abs(actualLen - expectedLen)).toBeLessThanOrEqual(1e-4);
        }
      }

      const deformed = getRestCapeVerts();
      for (let i = 0; i < deformed.length; i++) {
        const v = deformed[i];
        expect(Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)).toBe(true);
        maxVertMove = Math.max(maxVertMove, v.distanceTo(vertsAt0[i]));
      }
    }

    expect(maxVertMove).toBeGreaterThan(0.05);
  });
});
