import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createAuthoredClipFromBindPose } from '../../animator/KeyframeStore';
import type { BoneRoleMap } from '../../ai-anim/types';
import { SAMPLE_POSE_SCRIPTS } from '../../ai-anim/PoseScript';
import type { PoseSnapshotMap } from '../../animator/types';
import { SkillRegistry } from './SkillRegistry';
import {
  authoredClipToPoseScript,
  buildPoseAnimSkill,
  filterPoseScriptByBodyMask,
  inferSkillMetadata,
} from './SkillDraft';

describe('Animation Skill Draft', () => {
  it('infers an upper-body mask for a wave with a head nod', () => {
    expect(inferSkillMetadata('Vẫy tay phải chào thân thiện và gật nhẹ đầu')).toEqual({
      category: 'gesture',
      bodyMask: 'upper',
    });
  });

  it('keeps only groups allowed by the mask and removes hips translation', () => {
    const fullBody = filterPoseScriptByBodyMask(SAMPLE_POSE_SCRIPTS.slash, 'full');
    expect(fullBody.keys[0].hips?.forward).toBe(0);
    expect(fullBody.keys[0].hips?.side).toBe(0);

    const rightArm = filterPoseScriptByBodyMask(SAMPLE_POSE_SCRIPTS.slash, 'arm_r');
    expect(rightArm.keys.every((key) =>
      ['frame', 'arm_r'].every((group) => group in key) &&
      !['hips', 'spine', 'head', 'arm_l', 'leg_l', 'leg_r'].some((group) => group in key)
    )).toBe(true);
  });

  it('builds a reusable project skill with a collision-safe id', () => {
    const skill = buildPoseAnimSkill({
      script: SAMPLE_POSE_SCRIPTS.wave,
      requestedName: 'Vẫy tay phải',
      category: 'gesture',
      bodyMask: 'arm_r',
      existingIds: ['ai.vay.tay.phai'],
    });
    expect(skill).toMatchObject({
      id: 'ai.vay.tay.phai.2',
      category: 'gesture',
      bodyMask: 'arm_r',
      rootMotion: false,
      source: { type: 'poses' },
    });

    const registry = new SkillRegistry();
    registry.registerUserSkill(skill);
    expect(registry.getProjectSkills()).toEqual([skill]);
  });

  it('turns timeline keys back into a compact 3–6 pose script', () => {
    const hips = new THREE.Bone();
    hips.name = 'hips';
    const spine = new THREE.Bone();
    spine.name = 'spine';
    spine.position.y = 1;
    const head = new THREE.Bone();
    head.name = 'head';
    head.position.y = 1;
    const upperarm = new THREE.Bone();
    upperarm.name = 'upperarm_r';
    upperarm.position.x = 0.5;
    const forearm = new THREE.Bone();
    forearm.name = 'forearm_r';
    forearm.position.y = -0.5;
    const hand = new THREE.Bone();
    hand.name = 'hand_r';
    hand.position.y = -0.5;
    hips.add(spine);
    spine.add(head, upperarm);
    upperarm.add(forearm);
    forearm.add(hand);
    const skeleton = new THREE.Skeleton([hips, spine, head, upperarm, forearm, hand]);
    const bindPose: PoseSnapshotMap = Object.fromEntries(skeleton.bones.map((bone) => [
      bone.name,
      {
        q: [0, 0, 0, 1] as [number, number, number, number],
        p: [bone.position.x, bone.position.y, bone.position.z] as [number, number, number],
      },
    ]));
    const roleMap: BoneRoleMap = {
      hips: 'hips', spine: ['spine'], chest: null, neck: null, head: 'head',
      shoulder_l: null, upperarm_l: null, forearm_l: null, hand_l: null,
      shoulder_r: null, upperarm_r: 'upperarm_r', forearm_r: 'forearm_r', hand_r: 'hand_r',
      thigh_l: null, shin_l: null, foot_l: null, thigh_r: null, shin_r: null, foot_r: null,
    };
    const clip = createAuthoredClipFromBindPose('Timeline_Wave', 60, bindPose);
    const script = authoredClipToPoseScript({
      clip,
      skeleton,
      roleMap,
      bindPose,
      name: 'Timeline_Wave',
      loop: true,
      keyCount: 5,
    });

    expect(script.keys).toHaveLength(5);
    expect(script.keys[0].frame).toBe(0);
    expect(script.keys.at(-1)?.frame).toBe(60);
    expect(script.keys.every((key) => key.arm_r?.upper && key.arm_r.lower)).toBe(true);
  });
});
