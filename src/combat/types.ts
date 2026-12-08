import type { AnimSkill } from '../animation/skills/types';

export type BoneNamingMode = 'default' | 'mixamo';

export interface SocketDef {
  name: string;
  bone: string;
  boneExport: string;
  position: [number, number, number];
  rotation: [number, number, number];
  scale: [number, number, number];
}

export type CombatInputType = 'light' | 'heavy' | 'dash';

export interface CombatHitboxDef {
  id: string;
  socket: string;
  bone: string;
  boneExport: string;
  shape: 'sphere' | 'capsule';
  offset: [number, number, number];
  radius: number;
  length: number;
  startTime: number;
  endTime: number;
  damage: number;
  knockback: number;
  hitStopMs: number;
}

export interface CombatMoveDef {
  id: string;
  name: string;
  animationName: string;
  input: CombatInputType;
  startupEnd: number;
  activeEnd: number;
  cancelStart: number;
  nextComboMoveId: string | null;
  mirrorOf: string | null;
  lungeDistance?: number;
  hitboxes: CombatHitboxDef[];
}

export type VfxType =
  | 'burst'
  | 'trail_particles'
  | 'weapon_ribbon'
  | 'shockwave_ring'
  | 'aura';

export type VfxTrigger = 'timeline' | 'on_hit_impact';

export interface VfxPreset {
  id: string;
  name: string;
  type: VfxType;
  colorStart: string;
  colorEnd: string;
  sizeStart: number;
  sizeEnd: number;
  count: number;
  lifetime: number;
  duration: number;
  speed: number;
  spread: number;
  gravity: number;
  followBone: boolean;
}

export interface VfxBinding {
  id: string;
  presetId: string;
  moveId: string;
  trigger: VfxTrigger;
  time: number;
  socket: string;
  socketTip?: string;
  offset: [number, number, number];
  rotation: [number, number, number];
}

export interface CombatFile {
  version: 1;
  meta: {
    character: string;
    skeletonType: string;
    unitScale: number;
    fps: 30;
    timeUnit: 'seconds';
    boneNaming: BoneNamingMode;
    createdWith: 'mesh2motion-combat';
  };
  sockets: SocketDef[];
  moves: CombatMoveDef[];
  vfxPresets: VfxPreset[];
  vfxBindings: VfxBinding[];
  /** Optional project-owned animation skills; absent in existing v1 files. */
  animationSkills?: AnimSkill[];
}

export interface ValidationIssue {
  severity: 'error' | 'warning';
  code: string;
  message: string;
}

export interface ValidationResult {
  valid: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
}

export type PropWeaponId = 'none' | 'longsword' | 'battle_axe' | 'halberd' | 'dagger';

export type StudioTab = 'rig' | 'animate' | 'sockets' | 'moves' | 'vfx' | 'export';

export type PlaytestStateName =
  | 'Idle'
  | 'Run'
  | 'Attack'
  | 'HitStop'
  | 'Dash'
  | 'Recover';

export const STANDARD_SOCKET_NAMES = [
  'socket_hand_r',
  'socket_hand_l',
  'socket_chest',
  'socket_root',
  'socket_weapon_base',
  'socket_weapon_tip',
] as const;

export type StandardSocketName = (typeof STANDARD_SOCKET_NAMES)[number];
