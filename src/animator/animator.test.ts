import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { buildTemplateSkeleton } from '../rigging/AutoRigWorkflow';
import { buildMirroredThreeAnimationClip, buildThreeAnimationClip } from './ClipBuilder';
import {
  AnimatorUndoStack,
  createAuthoredClipFromBindPose,
  deleteKeySelections,
  duplicateKeySelections,
  findMirrorBoneName,
  makeLoopMatch,
  mirrorPoseSnapshot,
  moveKeySelections,
  sampleAuthoredClipAtFrame,
  setBonePosKey,
  setBoneRotKey,
  validateAndFilterAnimJson,
} from './KeyframeStore';
import { resolveHumanLimbChain, solveTwoBoneLimbIK } from './LimbIKSolver';
import type { PoseSnapshotMap } from './types';

function makeBindPose(): PoseSnapshotMap {
  return {
    root: { q: [0, 0, 0, 1], p: [0, 0, 0] },
    upper_arm_l: { q: [0, 0, 0, 1] },
    upper_arm_r: { q: [0, 0, 0, 1] },
    hand_l: { q: [0, 0, 0, 1] },
    hand_r: { q: [0, 0, 0, 1] },
  };
}

describe('Phase K KeyframeStore & Undo/Redo', () => {
  it('adds, moves, deletes, duplicates keys and protects frame 0', () => {
    let clip = createAuthoredClipFromBindPose('Swing Test', 60, makeBindPose());
    clip = setBoneRotKey(clip, 'upper_arm_r', 15, [0.5, 0, 0, 0.8660254]);
    expect(clip.bones.upper_arm_r.rot.map((k) => k.frame)).toEqual([0, 15]);

    clip = moveKeySelections(clip, [{ boneName: 'upper_arm_r', frame: 15 }], 10);
    expect(clip.bones.upper_arm_r.rot.map((k) => k.frame)).toEqual([0, 25]);

    clip = duplicateKeySelections(clip, [{ boneName: 'upper_arm_r', frame: 25 }], 15);
    expect(clip.bones.upper_arm_r.rot.map((k) => k.frame)).toEqual([0, 25, 40]);

    // Deleting frame 0 is ignored; deleting frame 25 removes it
    clip = deleteKeySelections(clip, [
      { boneName: 'upper_arm_r', frame: 0 },
      { boneName: 'upper_arm_r', frame: 25 },
    ]);
    expect(clip.bones.upper_arm_r.rot.map((k) => k.frame)).toEqual([0, 40]);

    clip = makeLoopMatch(clip);
    expect(clip.bones.upper_arm_r.rot.map((k) => k.frame)).toEqual([0, 40, 60]);
  });

  it('supports 100-step undo/redo command stack', () => {
    const stack = new AnimatorUndoStack();
    const initial = createAuthoredClipFromBindPose('UndoTest', 30, makeBindPose());
    stack.push(initial);
    const edited = setBonePosKey(initial, 'root', 15, [0, 0, 1.5]);

    const undone = stack.undo(edited);
    expect(undone?.bones.root.pos?.length).toBe(1);
    const redone = stack.redo(undone!);
    expect(redone?.bones.root.pos?.length).toBe(2);
  });

  it('mirrors left/right bones and quaternion axes accurately', () => {
    expect(findMirrorBoneName('upper_arm_l')).toBe('upper_arm_r');
    expect(findMirrorBoneName('mixamorigLeftHand')).toBe('mixamorigRightHand');

    const mirrored = mirrorPoseSnapshot({
      upper_arm_l: { q: [0.2, 0.3, -0.4, 0.83] },
      root: { q: [0, 0.5, 0, 0.866], p: [1.2, 0.5, 0.3] },
    });
    expect(mirrored.upper_arm_r.q).toEqual([0.2, -0.3, 0.4, 0.83]);
    expect(mirrored.root.p).toEqual([-1.2, 0.5, 0.3]);
  });

  it('samples slerp poses cleanly at fractional frames', () => {
    let clip = createAuthoredClipFromBindPose('SlerpTest', 30, makeBindPose());
    clip = setBoneRotKey(clip, 'upper_arm_r', 30, [0, 0, 0.7071067, 0.7071067]);
    const mid = sampleAuthoredClipAtFrame(clip, 15);
    expect(mid.upper_arm_r.q[2]).toBeGreaterThan(0.35);
    expect(mid.upper_arm_r.q[2]).toBeLessThan(0.42);
  });
});

describe('Phase K ClipBuilder & m2m-anim.json Validation', () => {
  it('converts AuthoredClip to THREE.AnimationClip with 30 FPS times and exact track names', () => {
    let clip = createAuthoredClipFromBindPose('  New  Slash ', 30, makeBindPose());
    clip = setBoneRotKey(clip, 'hand_r', 15, [0, 0.7071, 0, 0.7071]);
    clip = setBonePosKey(clip, 'root', 30, [0, 0, 2]);

    const threeClip = buildThreeAnimationClip(clip);
    expect(threeClip.name).toBe('New_Slash');
    expect(threeClip.duration).toBeCloseTo(1.0, 4);

    const handTrack = threeClip.tracks.find((t) => t.name === 'hand_r.quaternion');
    expect(handTrack).toBeDefined();
    expect(Array.from(handTrack!.times)).toEqual([0, 0.5]);

    const rootPosTrack = threeClip.tracks.find((t) => t.name === 'root.position');
    expect(rootPosTrack).toBeDefined();

    // Mirrored export compatibility
    const mirrored = buildMirroredThreeAnimationClip(threeClip);
    expect(mirrored.name).toBe('New_Slash_mirror');
    expect(mirrored.tracks.some((t) => t.name === 'hand_l.quaternion')).toBe(true);
  });

  it('validates m2m-anim.json with Vietnamese errors and missing-bone warnings', () => {
    const bad = validateAndFilterAnimJson({ version: 99 }, ['root']);
    expect(bad.valid).toBe(false);
    expect(bad.errors[0]).toContain('không được hỗ trợ');

    const authored = createAuthoredClipFromBindPose('Idle_Custom', 30, makeBindPose());
    const good = validateAndFilterAnimJson(
      { version: 1, skeletonType: 'human', clip: authored },
      ['root', 'hand_r']
    );
    expect(good.valid).toBe(true);
    expect(good.warnings.length).toBeGreaterThan(0);
    expect(Object.keys(good.file!.clip.bones)).toEqual(['root', 'hand_r']);
  });
});

describe('Phase K+ 2-Bone Analytic Limb IK', () => {
  it('solves hand_r target within arm reach and updates FK bone rotations', () => {
    const { skeleton, rootBone } = buildTemplateSkeleton('human', 1.75);
    rootBone.updateMatrixWorld(true);
    const chain = resolveHumanLimbChain(skeleton, 'arm_r');
    expect(chain).not.toBeNull();

    const target = new THREE.Vector3(-0.35, 1.35, 0.35);
    solveTwoBoneLimbIK(chain!, target);

    const endWorld = new THREE.Vector3().setFromMatrixPosition(chain!.end.matrixWorld);
    expect(endWorld.distanceTo(target)).toBeLessThan(0.08);
  });
});
