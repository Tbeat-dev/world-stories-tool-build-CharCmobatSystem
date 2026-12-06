export type KeyInterpolationMode = 'linear' | 'stepped';

export interface BoneRotKey {
  frame: number;
  q: [number, number, number, number];
}

export interface BonePosKey {
  frame: number;
  v: [number, number, number];
}

export interface AuthoredBoneChannel {
  rot: BoneRotKey[];
  pos?: BonePosKey[];
}

export interface AuthoredClip {
  name: string;
  fps: 30;
  lengthFrames: number;
  interpolation: KeyInterpolationMode;
  bones: Record<string, AuthoredBoneChannel>;
}

export interface AuthoredAnimFile {
  version: 1;
  skeletonType: string;
  clip: AuthoredClip;
}

export interface KeySelection {
  boneName: string;
  frame: number;
}

export interface PoseMapEntry {
  q: [number, number, number, number];
  p?: [number, number, number];
}

export type PoseSnapshotMap = Record<string, PoseMapEntry>;

export type IkLimbId = 'arm_l' | 'arm_r' | 'leg_l' | 'leg_r';

export interface IkLimbToggleState {
  arm_l: boolean;
  arm_r: boolean;
  leg_l: boolean;
  leg_r: boolean;
  pinFeet: boolean;
}
