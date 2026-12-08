import type { PoseScriptKey } from '../../ai-anim/types';

export type AnimSkillCategory =
  | 'locomotion'
  | 'idle'
  | 'gesture'
  | 'combat'
  | 'reaction'
  | 'emote';

export type AnimSkillSkeleton = 'humanoid' | 'custom';
export type AnimSkillBodyMask = 'full' | 'upper' | 'lower' | 'arm_r' | 'arm_l';
export type AnimSkillPoseKey = PoseScriptKey;

export type AnimSkillSource =
  | { type: 'clip'; clipId: string }
  | { type: 'poses'; keys: AnimSkillPoseKey[] };

export interface AnimSkill {
  id: string;
  name: string;
  aliases: string[];
  category: AnimSkillCategory;
  skeleton: AnimSkillSkeleton;
  duration: number;
  loop: boolean;
  bodyMask: AnimSkillBodyMask;
  source: AnimSkillSource;
  blendIn: number;
  blendOut: number;
  /** True only when the clip is intended to move the character root. */
  rootMotion: boolean;
}

