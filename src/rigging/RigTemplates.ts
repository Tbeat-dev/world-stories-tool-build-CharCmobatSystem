export type RigTemplateId = 'humanoid' | 'chibi' | 'chibi-extras' | 'custom';
export type RigExtraGroup = 'ears' | 'tail' | 'cape';
export type RigExtras = Record<RigExtraGroup, boolean>;

export interface RigBoneSpec {
  name: string;
  parent: string | null;
  /** Position relative to the parent, in fractions of the model bounding-box height. */
  position: [number, number, number];
}

export interface RigTemplateDefinition {
  id: RigTemplateId;
  label: string;
  baseSkeletonType: 'human';
  description: string;
  proportions: 'realistic' | 'chibi';
  bones: RigBoneSpec[];
}

const HUMANOID_BONES: RigBoneSpec[] = [
  { name: 'root', parent: null, position: [0, 0, 0] },
  { name: 'hips', parent: 'root', position: [0, 0.549, 0] },
  { name: 'spine', parent: 'hips', position: [0, 0.091, 0] },
  { name: 'chest', parent: 'spine', position: [0, 0.126, 0] },
  { name: 'neck', parent: 'chest', position: [0, 0.137, 0] },
  { name: 'head', parent: 'neck', position: [0, 0.057, 0] },
  { name: 'shoulder_l', parent: 'chest', position: [0.08, 0.103, 0] },
  { name: 'upper_arm_l', parent: 'shoulder_l', position: [0.063, -0.011, 0] },
  { name: 'forearm_l', parent: 'upper_arm_l', position: [0, -0.154, 0] },
  { name: 'hand_l', parent: 'forearm_l', position: [0, -0.137, 0] },
  { name: 'shoulder_r', parent: 'chest', position: [-0.08, 0.103, 0] },
  { name: 'upper_arm_r', parent: 'shoulder_r', position: [-0.063, -0.011, 0] },
  { name: 'forearm_r', parent: 'upper_arm_r', position: [0, -0.154, 0] },
  { name: 'hand_r', parent: 'forearm_r', position: [0, -0.137, 0] },
  { name: 'thigh_l', parent: 'hips', position: [0.063, -0.029, 0] },
  { name: 'shin_l', parent: 'thigh_l', position: [0, -0.24, 0] },
  { name: 'foot_l', parent: 'shin_l', position: [0, -0.234, 0.03] },
  { name: 'thigh_r', parent: 'hips', position: [-0.063, -0.029, 0] },
  { name: 'shin_r', parent: 'thigh_r', position: [0, -0.24, 0] },
  { name: 'foot_r', parent: 'shin_r', position: [0, -0.234, 0.03] },
];

const CHIBI_BONES: RigBoneSpec[] = [
  { name: 'root', parent: null, position: [0, 0, 0] },
  { name: 'hips', parent: 'root', position: [0, 0.32, 0] },
  { name: 'spine', parent: 'hips', position: [0, 0.06, 0] },
  { name: 'chest', parent: 'spine', position: [0, 0.065, 0] },
  { name: 'neck', parent: 'chest', position: [0, 0.02, 0] },
  { name: 'head', parent: 'neck', position: [0, 0.30, 0] },
  { name: 'shoulder_l', parent: 'chest', position: [0.17, 0.05, 0] },
  { name: 'upper_arm_l', parent: 'shoulder_l', position: [0.12, 0, 0] },
  { name: 'forearm_l', parent: 'upper_arm_l', position: [0.025, -0.08, 0] },
  { name: 'hand_l', parent: 'forearm_l', position: [0.025, -0.08, 0] },
  { name: 'shoulder_r', parent: 'chest', position: [-0.17, 0.05, 0] },
  { name: 'upper_arm_r', parent: 'shoulder_r', position: [-0.12, 0, 0] },
  { name: 'forearm_r', parent: 'upper_arm_r', position: [-0.025, -0.08, 0] },
  { name: 'hand_r', parent: 'forearm_r', position: [-0.025, -0.08, 0] },
  { name: 'thigh_l', parent: 'hips', position: [0.07, -0.02, 0] },
  { name: 'shin_l', parent: 'thigh_l', position: [0, -0.13, 0] },
  { name: 'foot_l', parent: 'shin_l', position: [0, -0.10, 0.04] },
  { name: 'thigh_r', parent: 'hips', position: [-0.07, -0.02, 0] },
  { name: 'shin_r', parent: 'thigh_r', position: [0, -0.13, 0] },
  { name: 'foot_r', parent: 'shin_r', position: [0, -0.10, 0.04] },
];

export const RIG_TEMPLATES: RigTemplateDefinition[] = [
  {
    id: 'humanoid',
    label: 'Humanoid',
    baseSkeletonType: 'human',
    description: 'Tỷ lệ người thật 7–8 đầu',
    proportions: 'realistic',
    bones: HUMANOID_BONES,
  },
  {
    id: 'chibi',
    label: 'Chibi',
    baseSkeletonType: 'human',
    description: 'Đầu lớn, cổ và tay chân ngắn',
    proportions: 'chibi',
    bones: CHIBI_BONES,
  },
  {
    id: 'chibi-extras',
    label: 'Chibi + Extras',
    baseSkeletonType: 'human',
    description: 'Chibi kèm nhóm bone phụ tùy chọn',
    proportions: 'chibi',
    bones: CHIBI_BONES,
  },
  {
    id: 'custom',
    label: 'Custom',
    baseSkeletonType: 'human',
    description: 'Bắt đầu từ Humanoid rồi chỉnh trong Rig Editor',
    proportions: 'realistic',
    bones: HUMANOID_BONES,
  },
];

export const DEFAULT_RIG_EXTRAS: RigExtras = { ears: true, tail: true, cape: true };

export function createExtraBoneSpecs(extras: RigExtras): RigBoneSpec[] {
  const result: RigBoneSpec[] = [];
  if (extras.ears) {
    result.push(
      { name: 'ear_l', parent: 'head', position: [0.15, 0.12, 0] },
      { name: 'ear_r', parent: 'head', position: [-0.15, 0.12, 0] }
    );
  }
  if (extras.tail) {
    result.push(
      { name: 'tail_01', parent: 'hips', position: [0, 0.01, -0.08] },
      { name: 'tail_02', parent: 'tail_01', position: [0, -0.015, -0.10] },
      { name: 'tail_03', parent: 'tail_02', position: [0, -0.02, -0.10] }
    );
  }
  if (extras.cape) {
    result.push(
      { name: 'cape_01', parent: 'chest', position: [0, -0.04, -0.10] },
      { name: 'cape_02', parent: 'cape_01', position: [0, -0.13, -0.015] },
      { name: 'cape_03', parent: 'cape_02', position: [0, -0.13, -0.015] }
    );
  }
  return result;
}

export function countTemplateBones(templateId: RigTemplateId, extras = DEFAULT_RIG_EXTRAS) {
  const definition = RIG_TEMPLATES.find((template) => template.id === templateId) ?? RIG_TEMPLATES[0];
  const extraBones = templateId === 'chibi-extras' ? createExtraBoneSpecs(extras).length : 0;
  return definition.bones.length + extraBones;
}
