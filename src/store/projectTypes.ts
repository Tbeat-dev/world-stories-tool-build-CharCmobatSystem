import type { AnimSkill } from '../animation/skills/types';
import type { BoneNamingMode, CombatInputType, VfxBinding, VfxPreset } from '../combat/types';
import type { QualityGrade } from '../pipeline/types';
import type { RigGroup } from '../rigging/RigGroups';

export type Status = 'raw' | 'rigged' | 'ready';

export interface Socket {
  id: string;
  name: string;
  boneName: string;
  boneExport?: string;
  offset: [number, number, number];
  rotation: [number, number, number];
  scale?: [number, number, number];
  needsCheck?: boolean;
}

export interface Character {
  id: string;
  name: string;
  modelRef: string;
  normalize: { scale: number; offset: [number, number, number] };
  rig: { boneCount: number; boneMapHash: string; template: string; groups?: RigGroup[] } | null;
  rigGrade?: QualityGrade;
  hitbox: { radius: number; halfSegment: number; center: [number, number, number] };
  sockets: Socket[];
  status: Status;
  needsCheck?: boolean;
}

export type AnimClipEventType = 'vfx' | 'hitboxOn' | 'hitboxOff' | 'sound';

export interface AnimClipEvent {
  id: string;
  frame: number;
  type: AnimClipEventType;
  refId?: string;
}

export interface AnimClip {
  id: string;
  name: string;
  characterId: string;
  boneMapHash: string;
  source: 'ai' | 'imported' | 'manual';
  aiMeta?: {
    prompt: string;
    createdAt: string;
    state: 'draft' | 'accepted';
  };
  duration: number;
  fps: number;
  loop: boolean;
  speed: number;
  tags: string[];
  events: AnimClipEvent[];
  tracks: unknown;
  needsCheck?: boolean;
}

export type AnimatorParamType = 'bool' | 'int' | 'float' | 'trigger';

export interface AnimatorParam {
  id: string;
  name: string;
  type: AnimatorParamType;
  default: number | boolean;
}

export interface AnimatorState {
  id: string;
  name: string;
  clipId: string | null;
  speed: number;
  loop: boolean;
  pos: [number, number];
}

export type TransitionConditionOp = '==' | '!=' | '>' | '<';

export interface TransitionCondition {
  paramId: string;
  op: TransitionConditionOp;
  value: number | boolean;
}

export interface Transition {
  id: string;
  from: string | 'ANY' | 'ENTRY';
  to: string | 'EXIT';
  hasExitTime: boolean;
  exitTime: number; // 0..1
  duration: number; // seconds for crossFade
  conditions: TransitionCondition[];
}

export interface AnimatorController {
  id: string;
  characterId: string;
  params: AnimatorParam[];
  states: AnimatorState[];
  transitions: Transition[];
  defaultStateId: string;
}

export type ItemType = 'weapon' | 'shield' | 'accessory';

export interface Item {
  id: string;
  name: string;
  type: ItemType;
  modelRef: string;
  socketId: string;
  stats: Record<string, number>;
  hitboxIds: string[];
}

export interface MoveHitbox {
  id: string;
  attach: { socketId?: string; boneName?: string };
  shape: 'sphere' | 'capsule' | unknown;
  offset: [number, number, number];
  radius: number;
  length: number;
  activeFrom: number; // frame index (30fps)
  activeTo: number;   // frame index (30fps)
  damage: number;
  knockback: number;
  hitStopMs: number;
}

export interface MoveVfxRef {
  id: string;
  vfxId: string;
  atFrame: number;
  socketId?: string;
  socketTip?: string;
  trigger: 'timeline' | 'on_hit_impact';
  offset?: [number, number, number];
  rotation?: [number, number, number];
}

export interface Move {
  id: string;
  name: string;
  characterId: string;
  clipId: string;
  triggerParamId: string;
  inputKind: CombatInputType;
  requiredItemId?: string;
  frames: { startup: number; active: number; recovery: number };
  cancelStartFrame: number;
  nextComboMoveId: string | null;
  mirrorOf: string | null;
  lungeDistance: number;
  hitboxes: MoveHitbox[];
  vfx: MoveVfxRef[];
  needsCheck?: boolean;
}

export interface InputBinding {
  id: string;
  key: string;
  paramId: string;
  kind: 'press' | 'hold' | 'axis';
}

export type PipelineStepId = 'character' | 'animation' | 'animator' | 'items_moves' | 'gameplay';

export const PIPELINE_STEPS: {
  id: PipelineStepId;
  order: number;
  label: string;
  shortLabel: string;
  guide: string;
}[] = [
  {
    id: 'character',
    order: 1,
    label: '1 Nhân vật',
    shortLabel: 'Nhân vật',
    guide: 'Nhập model, chuẩn hóa và hoàn tất Auto-Rig hoặc kiểm tra skeleton.',
  },
  {
    id: 'animation',
    order: 2,
    label: '2 Animation',
    shortLabel: 'Animation',
    guide: 'Tạo clip bằng AI, nhập từ file hoặc ghép thủ công vào thư viện.',
  },
  {
    id: 'animator',
    order: 3,
    label: '3 Animator',
    shortLabel: 'Animator',
    guide: 'Nối các State bằng Transition và kiểm tra chuyển động crossFade.',
  },
  {
    id: 'items_moves',
    order: 4,
    label: '4 Vật phẩm & Move',
    shortLabel: 'Vật phẩm & Move',
    guide: 'Gắn vũ khí vào socket và cấu hình Move, Hitbox, VFX.',
  },
  {
    id: 'gameplay',
    order: 5,
    label: '5 Gameplay',
    shortLabel: 'Gameplay',
    guide: 'Gán phím bấm tới tham số Animator, chạy Playtest và xuất gói combat.',
  },
];

export type StepBadgeStatus = 'empty' | 'in_progress' | 'valid' | 'error' | 'locked';

export interface StepGateResult {
  stepId: PipelineStepId;
  unlocked: boolean;
  reason: string | null;
  badge: StepBadgeStatus;
}

export interface ValidationIssueItem {
  id: string;
  severity: 'error' | 'warning';
  code: string;
  message: string;
  targetStep: PipelineStepId;
  targetEntityId?: string;
}

export interface ClipUsageSummary {
  clipId: string;
  clipName: string;
  stateIds: string[];
  stateNames: string[];
  moveIds: string[];
  moveNames: string[];
  totalRefs: number;
}

export interface SocketUsageSummary {
  socketId: string;
  socketName: string;
  itemIds: string[];
  itemNames: string[];
  moveHitboxCount: number;
  moveVfxCount: number;
  totalRefs: number;
}

export interface ProjectState {
  schemaVersion: number;
  character: Character;
  clips: AnimClip[];
  aiDrafts: AnimClip[];
  animator: AnimatorController;
  items: Item[];
  moves: Move[];
  inputBindings: InputBinding[];
  vfxPresets: VfxPreset[];
  vfxBindings: VfxBinding[];
  animationSkills: AnimSkill[];
  boneNaming: BoneNamingMode;
  selectedClipId: string | null;
  selectedSocketId: string | null;
  selectedItemId: string | null;
  selectedMoveId: string | null;
}

export interface CombatProjectPackageV2 {
  schemaVersion: 2;
  exportedAt: string;
  character: Character;
  clips: AnimClip[];
  animator: AnimatorController;
  items: Item[];
  moves: Move[];
  inputBindings: InputBinding[];
  vfxPresets: VfxPreset[];
  vfxBindings: VfxBinding[];
  animationSkills?: AnimSkill[];
  boneNaming: BoneNamingMode;
}
