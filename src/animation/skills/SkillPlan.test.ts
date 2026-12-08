import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { sampleAuthoredClipAtFrame } from '../../animator/KeyframeStore';
import type { PoseSnapshotMap } from '../../animator/types';
import type { BoneRoleMap } from '../../ai-anim/types';
import { SkillRegistry } from './SkillRegistry';
import { buildOfflineAnimSkillPlan, validateAnimSkillPlan } from './SkillPlan';
import { bakeAnimSkillPlan } from './SkillPlanBaker';
import { STARTER_SKILLS } from './starterSkills';
import type { AnimSkill } from './types';

describe('Animation Skill Plan', () => {
  it('uses catalog aliases offline and layers a greeting over walk and stop', () => {
    const skills = new SkillRegistry(STARTER_SKILLS).getAll();
    const plan = buildOfflineAnimSkillPlan('đi bộ rồi dừng lại vẫy tay', skills, 4);

    expect(plan.missing).toEqual([]);
    expect(plan.tracks.find((track) => track.layer === 'base')?.items.map((item) => item.skill)).toEqual([
      'locomotion.walk',
      'locomotion.stop',
    ]);
    expect(plan.tracks.find((track) => track.layer === 'overlay')?.items).toMatchObject([
      { skill: 'gesture.wave_right' },
    ]);
    expect(plan.tracks.find((track) => track.layer === 'base')?.items[0].skill).not.toBe(
      'locomotion.run'
    );
  });

  it('marks unmatched offline actions as missing instead of choosing a similar skill', () => {
    const plan = buildOfflineAnimSkillPlan('làm động tác nhào lộn', STARTER_SKILLS, 4);
    expect(plan.tracks).toEqual([]);
    expect(plan.missing).toEqual(['làm động tác nhào lộn']);
  });

  it('keeps recognized offline actions and reports unmatched clauses separately', () => {
    const plan = buildOfflineAnimSkillPlan('đi bộ rồi nhào lộn', STARTER_SKILLS, 4);
    expect(plan.tracks.find((track) => track.layer === 'base')?.items[0].skill).toBe(
      'locomotion.walk'
    );
    expect(plan.missing).toEqual(['nhào lộn']);
  });

  it('drops unknown skills into missing and repairs time bounds without crashing', () => {
    const registry = new SkillRegistry(STARTER_SKILLS);
    const checked = validateAnimSkillPlan(
      {
        tracks: [
          {
            layer: 'base',
            items: [
              { skill: 'locomotion.walk', start: 0, duration: 8 },
              { skill: 'custom.unknown', start: 0, duration: 1 },
            ],
          },
        ],
        missing: [],
      },
      registry,
      4
    );

    expect(checked.valid).toBe(true);
    expect(checked.value?.tracks[0].items).toEqual([
      { skill: 'locomotion.walk', start: 0, duration: 4 },
    ]);
    expect(checked.value?.missing).toEqual(['custom.unknown']);
    expect(checked.warnings.length).toBeGreaterThan(0);
  });

  it('rejects overlapping items with the same body mask on one layer', () => {
    const checked = validateAnimSkillPlan(
      {
        tracks: [
          {
            layer: 'base',
            items: [
              { skill: 'locomotion.walk', start: 0, duration: 1.2 },
              { skill: 'locomotion.run', start: 1, duration: 0.6 },
            ],
          },
        ],
        missing: [],
      },
      new SkillRegistry(STARTER_SKILLS),
      4
    );

    expect(checked.valid).toBe(true);
    expect(checked.value?.tracks[0].items.map((item) => item.skill)).toEqual(['locomotion.walk']);
    expect(checked.warnings.join(' ')).toContain('bodyMask');
  });

  it('composites arm overlays onto the base clip while preserving other body parts', () => {
    const registry = new SkillRegistry(STARTER_SKILLS);
    const wave: AnimSkill = {
      id: 'custom.test_wave',
      name: 'Test Wave',
      aliases: ['test wave'],
      category: 'gesture',
      skeleton: 'humanoid',
      duration: 1,
      loop: false,
      bodyMask: 'arm_r',
      source: { type: 'clip', clipId: 'TestWave' },
      blendIn: 0.1,
      blendOut: 0.1,
      rootMotion: false,
    };
    registry.registerUserSkill(wave);

    const names = [
      'root', 'hips', 'spine', 'chest', 'neck', 'head',
      'shoulder_l', 'upper_arm_l', 'forearm_l', 'hand_l',
      'shoulder_r', 'upper_arm_r', 'forearm_r', 'hand_r',
      'thigh_l', 'shin_l', 'foot_l', 'thigh_r', 'shin_r', 'foot_r',
    ];
    const parentByName: Record<string, string> = {
      hips: 'root', spine: 'hips', chest: 'spine', neck: 'chest', head: 'neck',
      shoulder_l: 'chest', upper_arm_l: 'shoulder_l', forearm_l: 'upper_arm_l', hand_l: 'forearm_l',
      shoulder_r: 'chest', upper_arm_r: 'shoulder_r', forearm_r: 'upper_arm_r', hand_r: 'forearm_r',
      thigh_l: 'hips', shin_l: 'thigh_l', foot_l: 'shin_l',
      thigh_r: 'hips', shin_r: 'thigh_r', foot_r: 'shin_r',
    };
    const boneByName = new Map<string, THREE.Bone>();
    for (const name of names) boneByName.set(name, new THREE.Bone());
    for (const [name, bone] of boneByName) {
      bone.name = name;
      const parentName = parentByName[name];
      if (parentName) boneByName.get(parentName)!.add(bone);
    }
    const skeleton = new THREE.Skeleton(names.map((name) => boneByName.get(name)!));
    const bindPose: PoseSnapshotMap = Object.fromEntries(
      names.map((name) => [name, { q: [0, 0, 0, 1], p: [0, 0, 0] }])
    );
    const roleMap: BoneRoleMap = {
      hips: 'hips', spine: ['spine'], chest: 'chest', neck: 'neck', head: 'head',
      shoulder_l: 'shoulder_l', upperarm_l: 'upper_arm_l', forearm_l: 'forearm_l', hand_l: 'hand_l',
      shoulder_r: 'shoulder_r', upperarm_r: 'upper_arm_r', forearm_r: 'forearm_r', hand_r: 'hand_r',
      thigh_l: 'thigh_l', shin_l: 'shin_l', foot_l: 'foot_l',
      thigh_r: 'thigh_r', shin_r: 'shin_r', foot_r: 'foot_r',
    };
    const run = new THREE.AnimationClip('Run', 1, [
      new THREE.QuaternionKeyframeTrack('hips.quaternion', [0, 1], [0, 0, 0, 1, 0, 0.2474, 0, 0.9689]),
    ]);
    const waveClip = new THREE.AnimationClip('TestWave', 1, [
      new THREE.QuaternionKeyframeTrack('upper_arm_r.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0.7071, 0.7071]),
    ]);

    const result = bakeAnimSkillPlan({
      plan: {
        tracks: [
          { layer: 'base', items: [{ skill: 'locomotion.run', start: 0, duration: 1 }] },
          { layer: 'overlay', items: [{ skill: 'custom.test_wave', start: 0, duration: 0.8 }] },
        ],
        missing: [],
      },
      registry,
      libraryClips: [run, waveClip],
      bindPose,
      skeleton,
      roleMap,
    });

    expect(result.clip).not.toBeNull();
    expect(result.spans).toHaveLength(2);
    const middlePose = sampleAuthoredClipAtFrame(result.clip!, 15);
    expect(Math.abs(middlePose.upper_arm_r.q[2])).toBeGreaterThan(0.1);
    expect(Math.abs(middlePose.hips.q[1])).toBeGreaterThan(0.05);
    expect(Math.abs(middlePose.thigh_r.q[2])).toBeLessThan(1e-5);
  });
});

