import type * as THREE from 'three';

export interface StageResult<T> {
  ok: boolean;
  confidence: number;
  data?: T;
  warnings: string[];
  errors: string[];
  ms: number;
}

export type UnitScaleGuess = 'm' | 'cm' | 'mm';
export type AxisDirection = 'Y' | '-Y' | 'Z' | '-Z' | 'X' | '-X';
export type PoseType = 'T' | 'A' | 'arms_down' | 'other';
export type ProportionProfile = 'realistic' | 'chibi' | 'stocky';

export interface RigidPart {
  id: string;
  name: string;
  componentId: number;
  vertexStart: number;
  vertexCount: number;
  triangleCount: number;
  triangleIndices: Uint32Array;
  volume: number;
  volumeRatio: number;
  boundingBox: {
    min: [number, number, number];
    max: [number, number, number];
  };
  center: [number, number, number];
  attachedBoneRole?: string;
}

export interface CleanMesh {
  geometry: THREE.BufferGeometry;
  rigidParts: RigidPart[];
  hadSkeleton: boolean;
  existingBones?: string[];
  mappedBones?: Record<string, string>;
  existingSkinnedMeshCount?: number;
  triCount: number;
  meshCount: number;
  materials: THREE.Material[];
  sourceName: string;
  issues: string[];
  inputHash: string;
  /** Non-null when source already had a skeleton/animations that user can choose to keep */
  existingSkeletonRoot?: THREE.Group;
  existingClips?: THREE.AnimationClip[];
  /** Vertex-level component tag (main body = mainComponentId) */
  mainComponentId: number;
  vertexComponentIds: Int32Array;
  totalVolume: number;
}

export interface NormalizeOptions {
  unitOverride?: UnitScaleGuess;
  targetHeightMeters?: number;
  upAxisOverride?: AxisDirection;
  extraRotateYDeg?: 0 | 90 | 180 | 270;
  flipFacing180?: boolean;
  userConfirmedOrientation?: boolean;
}

export interface NormalizedMesh {
  geometry: THREE.BufferGeometry;
  heightMeters: number;
  transformApplied: THREE.Matrix4;
  facingConfidence: number;
  upConfidence: number;
  guessedUnit: UnitScaleGuess;
  unitApplied: UnitScaleGuess;
  upAxisDetected: AxisDirection;
  scaleFactor: number;
  feetCenterXZ: [number, number];
  minY: number;
  rawBounds: {
    min: [number, number, number];
    max: [number, number, number];
    size: [number, number, number];
  };
  rigidParts: RigidPart[];
  hadSkeleton: boolean;
  existingBones?: string[];
  mappedBones?: Record<string, string>;
  mainComponentId: number;
  vertexComponentIds: Int32Array;
  inputHash: string;
  orientationConfirmed: boolean;
  needsOrientationConfirm: boolean;
  /** World-space scale factor before target height override */
  unitToMeterScale: number;
}

export interface SliceProfile {
  yRatio: number;
  yMeters: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  width: number;
  depth: number;
  centroid: [number, number, number];
  blobCount: number;
}

export interface AppendageInfo {
  kind: 'arm_l' | 'arm_r' | 'tail_or_wing' | 'weapon_lobe';
  side?: 'L' | 'R';
  vertexCount: number;
}

export interface ArmPcaInfo {
  side: 'L' | 'R';
  origin: [number, number, number];
  axis: [number, number, number];
  length: number;
  handTip: [number, number, number];
  elbowBendPoint: [number, number, number];
  linearity: number;
}

export interface VoxelGridSummary {
  dims: [number, number, number];
  min: [number, number, number];
  voxelSize: number;
  surfaceCount: number;
  filledCount: number;
}

export interface BodyAnalysis {
  bounds: {
    min: [number, number, number];
    max: [number, number, number];
    size: [number, number, number];
  };
  slices: SliceProfile[];
  slices128?: SliceProfile[];
  poseType: PoseType;
  proportion: ProportionProfile;
  headRatio: number;
  coreMask: Uint8Array;
  appendages: AppendageInfo[];
  symmetryScore: number;
  symmetryPlaneX?: number;
  voxelGrid?: VoxelGridSummary;
  armPca?: {
    left?: ArmPcaInfo;
    right?: ArmPcaInfo;
  };
}

export interface HurtboxSegment {
  name: 'head' | 'torso' | 'legs' | 'arms';
  radius: number;
  height: number;
  center: [number, number, number];
}

export interface CapsuleOverrides {
  radiusMeters?: number;
  heightMeters?: number;
  offsetYMeters?: number;
}

export interface CapsuleFit {
  radius: number;
  height: number;
  centerXZ: [number, number];
  offsetY: number;
  halfSegment: number;
  center: [number, number, number];
  hurtboxes: HurtboxSegment[];
  containedRatio: number;
  oversizeRatio: number;
  bboxComparison: {
    radius: number;
    height: number;
    center: [number, number, number];
  };
  coreVertexCount: number;
  excludedVertexCount: number;
  clamped: boolean;
  clampRangeMeters: [number, number];
  proportion: ProportionProfile;
}

export type LandmarkName =
  | 'head_top'
  | 'chin_neck'
  | 'shoulder_l'
  | 'shoulder_r'
  | 'elbow_l'
  | 'elbow_r'
  | 'wrist_l'
  | 'wrist_r'
  | 'hip_center'
  | 'crotch'
  | 'knee_l'
  | 'knee_r'
  | 'ankle_l'
  | 'ankle_r'
  | 'toe_l'
  | 'toe_r';

export interface LandmarkPoint {
  pos: [number, number, number];
  confidence: number;
  userEdited: boolean;
  reason?: string;
}

export interface Landmarks {
  points: Record<LandmarkName, LandmarkPoint>;
  mirrorApplied: boolean;
  symmetryError: number;
  symmetryPlaneX: number;
  proportion: ProportionProfile;
  poseType: PoseType;
  needsArmsConfirmation: boolean;
  armsConfirmed: boolean;
}

export interface SkeletonBoneFit {
  name: string;
  parent: string | null;
  head: [number, number, number];
  tail: [number, number, number];
  roll: number;
  length: number;
  confidence: number;
}

export interface SkeletonSanityCheck {
  id:
    | 'bone_count'
    | 'min_bone_length'
    | 'no_overlapping_joints'
    | 'chain_connected'
    | 'arms_inside_volume';
  status: 'PASS' | 'FAIL';
  message: string;
  offendingBones?: string[];
}

export interface SkeletonFit {
  bones: SkeletonBoneFit[];
  templateId: 'humanoid' | 'chibi';
  symmetryError: number;
  sanityPassed: boolean;
  sanityChecks: SkeletonSanityCheck[];
  poseType: PoseType;
  proportion: ProportionProfile;
}

export type WorkerProgressCallback = (info: {
  stage: 'S0' | 'S1' | 'S2' | 'S3' | 'S4' | 'S5' | 'S6' | 'S7' | 'S8';
  progress: number;
  message: string;
}) => void;

export interface SkinOptions {
  hardness?: number; // p in [1..5], default 3
  smoothIterations?: number; // 0..6, default 3
  voxelResolution?: number; // default 40..48
  timeBudgetMs?: number; // default 9000
}

export interface RigidPartBinding {
  partId: string;
  partName: string;
  componentId: number;
  boneRole: string;
  vertexCount: number;
  triangleCount: number;
}

export interface SkinResult {
  indices: Uint16Array; // length = vertexCount * 4
  weights: Float32Array; // length = vertexCount * 4
  boneNames: string[];
  vertexCount: number;
  rigidPartBindings: RigidPartBinding[];
  voxelDims: [number, number, number];
  budgetFallbackTriggered: boolean;
  hardnessUsed: number;
  smoothIterationsUsed: number;
  stats: {
    maxInfluences: number;
    invalidVertexCount: number;
    vertsWithBleed: number;
    constraintVertexCount: number;
    ms: number;
  };
}

export interface WeightPaintDelta {
  vertexIndex: number;
  prevIndices: [number, number, number, number];
  prevWeights: [number, number, number, number];
  nextIndices: [number, number, number, number];
  nextWeights: [number, number, number, number];
}

export type WeightPaintTool = 'add' | 'subtract' | 'smooth';

export type QualityGrade = 'A' | 'B' | 'C' | 'Fail';

export interface QualityCheckItem {
  id: 'weights_valid' | 'bone_sanity' | 'symmetry' | 'capsule_fit' | 'orientation';
  label: string;
  value: string;
  limit: string;
  status: 'PASS' | 'WARN' | 'FAIL';
  fixAction?: 'auto_reskin' | 'edit_landmarks' | 'confirm_orientation' | 'edit_weights';
}

export type DeformationPoseId =
  | 'arm_raise_l_90'
  | 'elbow_bend_90'
  | 'knee_bend_90'
  | 'spine_bend_30'
  | 'head_yaw_60'
  | 'hip_abduction_30';

export interface DeformationPoseResult {
  poseId: DeformationPoseId;
  label: string;
  distantTorsoDispMeters: number;
  localVolumeRatio: number;
  maxEdgeStretch: number;
  status: 'PASS' | 'WARN' | 'FAIL';
}

export interface ProofAnimResult {
  passed: boolean;
  exploded: boolean;
  nanCount: number;
  maxDisplacementRatioHeight: number;
  durationSec: number;
}

export interface QualityReport {
  grade: QualityGrade;
  checks: QualityCheckItem[];
  deformations: DeformationPoseResult[];
  proof: ProofAnimResult;
  invalidWeightVerts: number;
  jointSymmetryErrorPct: number;
  weightSymmetryErrorPct: number;
  summaryMessage: string;
}

export interface CharacterProfile {
  version: 1;
  characterName: string;
  sourceFileName: string;
  inputHash: string;
  createdAt: string;
  heightMeters: number;
  normalize: {
    guessedUnit: UnitScaleGuess;
    unitApplied: UnitScaleGuess;
    upAxisDetected: AxisDirection;
    scaleFactor: number;
    feetCenterXZ: [number, number];
    minY: number;
  };
  capsule: {
    radius: number;
    height: number;
    offsetY: number;
    halfSegment: number;
    center: [number, number, number];
    containedRatio: number;
    oversizeRatio: number;
  };
  landmarks: Record<LandmarkName, [number, number, number]>;
  bones: SkeletonBoneFit[];
  rigidPartBindings: RigidPartBinding[];
  sockets: {
    name: string;
    boneName: string;
    offset: [number, number, number];
    rotation: [number, number, number];
  }[];
  skin: {
    hardness: number;
    smoothIterations: number;
    voxelResolution: number;
    vertexCount: number;
  };
  grade: QualityGrade;
}

export interface GoldenSnapshot {
  version: 1;
  modelName: string;
  savedAt: string;
  heightMeters: number;
  capsule: {
    radius: number;
    height: number;
    offsetY: number;
    centerXZ: [number, number];
    containedRatio: number;
    oversizeRatio: number;
  };
  landmarks: Record<LandmarkName, [number, number, number]>;
  boneLengths: Record<string, number>;
  grade: QualityGrade;
  metrics: {
    jointSymmetryErrorPct: number;
    weightSymmetryErrorPct: number;
    maxEdgeStretch: number;
    minLocalVolumeRatio: number;
  };
}

export type PipelineTestGroupId = 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H';

export interface PipelineTestCaseResult {
  id: string;
  group: PipelineTestGroupId;
  name: string;
  status: 'PASS' | 'WARN' | 'FAIL' | 'NOT RUN';
  measured: string;
  limit: string;
  ms: number;
  targetStage?: 'S0' | 'S1' | 'S2' | 'S3' | 'S4' | 'S5' | 'S6' | 'S7' | 'S8';
  failureHint?: string;
}

export interface VisualChecklistItem {
  id: string;
  label: string;
  checked: boolean;
}
