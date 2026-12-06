import type { CombatMoveDef, VfxBinding } from '../combat/types';

export type LlmProviderId = 'gemini' | 'anthropic';

export interface LlmGenerateJsonRequest {
  system: string;
  user: string;
  schema: object;
  maxTokens: number;
  signal: AbortSignal;
}

export interface LlmProvider {
  readonly id: LlmProviderId;
  generateJson(req: LlmGenerateJsonRequest): Promise<unknown>;
}

export interface AiSettings {
  provider: LlmProviderId;
  apiKey: string;
  model: string;
  maxLengthSec: number;
  rememberSession: boolean;
  persistLocalOptIn: boolean;
}

export const AI_HARD_LIMITS = {
  MAX_KEYFRAMES: 24,
  MAX_FRAMES: 600,
  MAX_CATALOG_CLIPS: 40,
  REQUEST_TIMEOUT_MS: 60_000,
  MAX_TOKENS: 2048,
  POSE_MAX_TOKENS: 8192,
} as const;

export interface GeminiErrorDetails {
  status?: number;
  host?: string;
  finishReason?: string;
  blockReason?: string;
  rawSnippet?: string;
  model?: string;
}

export interface AiPreviewPayload {
  system: string;
  user: string;
  estimatedChars: number;
  estimatedTokens: number;
}

export interface AiPipelineResult<T> {
  ok: boolean;
  data: T | null;
  errors: string[];
  errorDetails?: GeminiErrorDetails | null;
  retried: boolean;
  aborted: boolean;
}

// === PHASE AI-1: EDIT LIST ===
export interface EditListSegment {
  clip: string;
  from: number;
  to: number;
  speed: number;
  blend: number;
}

export interface EditList {
  version: 1;
  name: string;
  loop: boolean;
  segments: EditListSegment[];
}

export interface LibraryClipMeta {
  name: string;
  duration: number;
  source_type: 'default-library' | 'custom-import';
  tags: string[];
  skeletonType: string;
}

// === PHASE AI-2: POSE SCRIPT ===
export interface BoneRoleMap {
  hips: string | null;
  spine: string[];
  chest: string | null;
  neck: string | null;
  head: string | null;
  shoulder_l: string | null;
  upperarm_l: string | null;
  forearm_l: string | null;
  hand_l: string | null;
  shoulder_r: string | null;
  upperarm_r: string | null;
  forearm_r: string | null;
  hand_r: string | null;
  thigh_l: string | null;
  shin_l: string | null;
  foot_l: string | null;
  thigh_r: string | null;
  shin_r: string | null;
  foot_r: string | null;
}

export interface PoseScriptHips {
  height?: number;
  forward?: number;
  side?: number;
  yaw?: number;
  pitch?: number;
  roll?: number;
}

export interface PoseScriptSpine {
  pitch?: number;
  roll?: number;
  yaw?: number;
}

export interface PoseScriptLimb {
  upper?: [number, number, number];
  lower?: [number, number, number];
}

export interface PoseScriptKey {
  frame: number;
  hips?: PoseScriptHips;
  spine?: PoseScriptSpine;
  head?: PoseScriptSpine;
  arm_l?: PoseScriptLimb;
  arm_r?: PoseScriptLimb;
  leg_l?: PoseScriptLimb;
  leg_r?: PoseScriptLimb;
}

export interface PoseScript {
  version: 1;
  name: string;
  lengthFrames: number;
  loop: boolean;
  inPlace: boolean;
  keys: PoseScriptKey[];
}

// === PHASE AI-3: EDIT PLAN ===
export type EditOp =
  | { op: 'time_scale'; from: number; to: number; factor: number }
  | { op: 'amplitude'; group: 'arm_r' | 'arm_l' | 'legs' | 'spine' | 'head' | 'all'; factor: number }
  | { op: 'offset_pose'; frame: number; role: string; dir: [number, number, number] }
  | { op: 'anticipation'; frames: number; strength: number }
  | { op: 'hold'; frame: number; frames: number }
  | { op: 'ease'; from: number; to: number; mode: 'in' | 'out' | 'inout' }
  | { op: 'trim'; from: number; to: number }
  | { op: 'make_loop' }
  | { op: 'mirror' };

export interface EditPlan {
  version: 1;
  ops: EditOp[];
}

// === PHASE AI-4: COMBAT DRAFT ===
export interface CombatAnalysisOptions {
  activeRatio: number; // default 0.60
  cancelRecoveryPct: number; // default 0.25
  hitboxRadius: number; // default 0.15
  presetTier: 'light' | 'heavy';
}

export interface CombatAnnotationDraft {
  found: boolean;
  reason?: string;
  peakFrame: number;
  peakTime: number;
  peakSpeed: number;
  startupEnd: number;
  activeEnd: number;
  cancelStart: number;
  duration: number;
  hipDropDetected: boolean;
  suggestedDescription?: string;
  moveDraft: CombatMoveDef | null;
  vfxBindingsDraft: VfxBinding[];
}
