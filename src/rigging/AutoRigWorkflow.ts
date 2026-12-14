import * as THREE from 'three';
import { normBoneName } from './BoneNameUtils';
import {
  countTemplateBones,
  createExtraBoneSpecs,
  DEFAULT_RIG_EXTRAS,
  RIG_TEMPLATES,
  type RigExtras,
  type RigTemplateId,
} from './RigTemplates';

export type SkeletonType =
  | 'human'
  | 'fox'
  | 'bird'
  | 'dragon'
  | 'kaiju'
  | 'spider'
  | 'snake'
  | 'fish'
  | 'horse'
  | 'quadruped'
  | 'none';

export const SKELETON_TYPES: { id: SkeletonType; label: string }[] = [
  { id: 'human', label: 'Human (Nhân dạng chuẩn)' },
  { id: 'fox', label: 'Fox (Cáo / Thú 4 chân)' },
  { id: 'bird', label: 'Bird (Chim / Có cánh)' },
  { id: 'dragon', label: 'Dragon (Rồng)' },
  { id: 'kaiju', label: 'Kaiju (Quái thú khổng lồ)' },
  { id: 'spider', label: 'Spider (Nhện 8 chân)' },
  { id: 'snake', label: 'Snake (Rắn)' },
  { id: 'fish', label: 'Fish (Cá)' },
  { id: 'horse', label: 'Horse (Ngựa)' },
  { id: 'quadruped', label: 'Quadruped (Thú 4 chân chung)' },
  { id: 'none', label: 'None (Không gán khung xương)' },
];

export type RigProcessStep =
  | 'LoadModel'
  | 'LoadSkeleton'
  | 'EditSkeleton'
  | 'WeightSkin'
  | 'BindPose';

export interface ModelAnalysisReport {
  modelName: string;
  meshCount: number;
  skinnedMeshCount: number;
  existingBoneCount: number;
  triangleCount: number;
  vertexCount: number;
  boundsSize: [number, number, number];
  heightMeters: number;
  blockingIssues: string[];
  warnings: string[];
}

export interface RigQualitySummary {
  boneCount: number;
  skinnedMeshCount: number;
  softSkinnedMeshCount?: number;
  rigidMeshCount?: number;
  unskinnedMeshNames: string[];
  skeletonType: SkeletonType;
  valid: boolean;
  dominantVertexCounts?: Record<string, number>;
  blockingIssues?: string[];
  warnings?: string[];
}

export const AUTO_RIG_DEBUG_STORAGE_KEY = 'debugAutoRig';

function logAutoRigDebug(event: string, details: unknown) {
  try {
    if (typeof localStorage === 'undefined' || localStorage.getItem(AUTO_RIG_DEBUG_STORAGE_KEY) !== '1') return;
  } catch {
    return;
  }
  console.groupCollapsed(`[Auto-Rig] ${event}`);
  console.log(details);
  console.groupEnd();
}

const MIN_TEMPLATE_BONE_COUNTS: Record<SkeletonType, number> = {
  human: 20,
  fox: 21,
  bird: 17,
  dragon: 25,
  kaiju: 22,
  spider: 19,
  snake: 13,
  fish: 9,
  horse: 21,
  quadruped: 21,
  none: 0,
};

/**
 * Analyze an imported 3D model hierarchy matching Mesh2Motion's ModelAnalysisReport.
 * Blocks auto-progress with clear Vietnamese errors if the mesh is empty or invalidly scaled.
 */
export function analyzeImportedModel(root: THREE.Object3D, modelName: string): ModelAnalysisReport {
  let meshCount = 0;
  let skinnedMeshCount = 0;
  let existingBoneCount = 0;
  let triangleCount = 0;
  let vertexCount = 0;
  const meshDiagnostics: Array<Record<string, unknown>> = [];

  root.updateMatrixWorld(true);
  const box = new THREE.Box3();

  root.traverse((obj) => {
    if ((obj as THREE.Bone).isBone) {
      existingBoneCount++;
    }
    if ((obj as THREE.Mesh).isMesh && !obj.userData?.is_combat_gizmo) {
      const mesh = obj as THREE.Mesh;
      let meshVertexCount = 0;
      meshCount++;
      if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) {
        skinnedMeshCount++;
      }
      const geo = mesh.geometry;
      if (geo) {
        const pos = geo.attributes.position;
        if (pos) {
          meshVertexCount = pos.count;
          vertexCount += pos.count;
          triangleCount += geo.index ? Math.floor(geo.index.count / 3) : Math.floor(pos.count / 3);
        }
        geo.computeBoundingBox();
        if (geo.boundingBox) {
          const mb = geo.boundingBox.clone().applyMatrix4(mesh.matrixWorld);
          box.union(mb);
        }
      }
      meshDiagnostics.push({
        name: mesh.name || 'UnnamedMesh',
        type: (mesh as THREE.SkinnedMesh).isSkinnedMesh ? 'SkinnedMesh' : 'Mesh',
        vertices: meshVertexCount,
        bones: (mesh as THREE.SkinnedMesh).isSkinnedMesh
          ? (mesh as THREE.SkinnedMesh).skeleton.bones.map((bone) => bone.name)
          : [],
      });
    }
  });

  const size = new THREE.Vector3();
  if (!box.isEmpty()) {
    box.getSize(size);
  }

  const blockingIssues: string[] = [];
  const warnings: string[] = [];

  if (meshCount === 0) {
    blockingIssues.push('Không tìm thấy lưới hình học (Mesh) nào trong tệp đã nhập.');
  }
  if (triangleCount === 0 && meshCount > 0) {
    blockingIssues.push('Mô hình có Mesh nhưng không có tam giác hợp lệ (0 triangles).');
  }
  const maxDim = Math.max(size.x, size.y, size.z);
  if (meshCount > 0 && maxDim < 0.05) {
    blockingIssues.push(
      `Kích thước mô hình quá nhỏ (${maxDim.toFixed(4)}m < 0.05m). Có thể sai đơn vị mm/cm khi xuất.`
    );
  }
  if (maxDim > 500) {
    blockingIssues.push(
      `Kích thước mô hình quá lớn (${maxDim.toFixed(1)}m > 500m). Vui lòng thu nhỏ mô hình trước khi Auto-Rig.`
    );
  }

  if (existingBoneCount > 0 && skinnedMeshCount > 0) {
    warnings.push(
      `Mô hình đã có sẵn ${existingBoneCount} xương và ${skinnedMeshCount} SkinnedMesh — có thể dùng trực tiếp hoặc Auto-Rig lại.`
    );
  }
  if (triangleCount > 120000) {
    warnings.push(
      `Số lượng tam giác khá cao (${triangleCount.toLocaleString('vi-VN')}), quá trình skinning có thể chậm hơn.`
    );
  }

  const boneDiagnostics: Array<{ name: string; position: [number, number, number] }> = [];
  root.traverse((obj) => {
    if ((obj as THREE.Bone).isBone) {
      const position = new THREE.Vector3().setFromMatrixPosition(obj.matrixWorld);
      boneDiagnostics.push({ name: obj.name || 'UnnamedBone', position: [position.x, position.y, position.z] });
    }
  });
  logAutoRigDebug('Phân tích model', {
    modelName,
    meshCount,
    skinnedMeshCount,
    existingBoneCount,
    vertexCount,
    meshes: meshDiagnostics,
    bones: boneDiagnostics,
  });

  return {
    modelName,
    meshCount,
    skinnedMeshCount,
    existingBoneCount,
    triangleCount,
    vertexCount,
    boundsSize: [
      Number(size.x.toFixed(3)),
      Number(size.y.toFixed(3)),
      Number(size.z.toFixed(3)),
    ],
    heightMeters: Number(size.y.toFixed(3)),
    blockingIssues,
    warnings,
  };
}

/** Bounds in the model group's local coordinates, including each mesh transform. */
export function getRigModelBounds(rootGroup: THREE.Group): THREE.Box3 {
  rootGroup.updateMatrixWorld(true);
  const rootInverse = rootGroup.matrixWorld.clone().invert();
  const bounds = new THREE.Box3();
  const relative = new THREE.Matrix4();
  rootGroup.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh || mesh.userData?.is_combat_gizmo || mesh.userData?.excludeFromImportedBounds) return;
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    if (!mesh.geometry.boundingBox) return;
    relative.copy(rootInverse).multiply(mesh.matrixWorld);
    bounds.union(mesh.geometry.boundingBox.clone().applyMatrix4(relative));
  });
  return bounds;
}

/** Give newly imported models a ground-centered transform root and rebind their skin. */
export function normalizeImportedModelPivot(assetRoot: THREE.Group, modelName = assetRoot.name): THREE.Group {
  assetRoot.updateMatrixWorld(true);
  const detachedWeapons: { object: THREE.Object3D; parent: THREE.Object3D }[] = [];
  assetRoot.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh || (mesh as THREE.SkinnedMesh).isSkinnedMesh || mesh.userData?.is_combat_gizmo) return;
    let parent: THREE.Object3D | null = mesh.parent;
    while (parent && parent !== assetRoot) {
      if ((parent as THREE.Bone).isBone) return;
      parent = parent.parent;
    }
    if (/weapon|sword|shield|axe|hammer|dagger|bow|staff/i.test(mesh.name)) {
      mesh.userData.excludeFromImportedBounds = true;
      if (mesh.parent) detachedWeapons.push({ object: mesh, parent: mesh.parent });
    }
  });
  for (const { object } of detachedWeapons) object.removeFromParent();
  const bounds = new THREE.Box3().setFromObject(assetRoot, true);
  for (const { object, parent } of detachedWeapons) parent.add(object);
  if (bounds.isEmpty()) {
    const emptyRoot = new THREE.Group();
    emptyRoot.name = modelName || 'Imported_Model';
    emptyRoot.add(assetRoot);
    emptyRoot.userData.importNormalizationScale = 1;
    emptyRoot.userData.importOriginalPivot = [0, 0, 0];
    return emptyRoot;
  }

  const pivotWorld = bounds.getCenter(new THREE.Vector3());
  pivotWorld.y = bounds.min.y;
  const modelHeight = bounds.getSize(new THREE.Vector3()).y;
  const normalizationScale = modelHeight > 1e-6 ? 1.8 / modelHeight : 1;
  const pivotRoot = new THREE.Group();
  pivotRoot.name = modelName || assetRoot.name || 'Imported_Model';
  pivotRoot.scale.setScalar(normalizationScale);
  pivotRoot.userData.importNormalizationScale = normalizationScale;
  pivotRoot.userData.importOriginalPivot = pivotWorld.toArray();
  const offsetGroup = new THREE.Group();
  offsetGroup.name = `${pivotRoot.name}_PivotOffset`;
  offsetGroup.position.copy(pivotWorld).negate();
  pivotRoot.userData.importOffsetGroupName = offsetGroup.name;
  offsetGroup.add(assetRoot);
  pivotRoot.add(offsetGroup);
  pivotRoot.updateMatrixWorld(true);

  const skeletons = new Set<THREE.Skeleton>();
  pivotRoot.traverse((object) => {
    const mesh = object as THREE.SkinnedMesh;
    if (!mesh.isSkinnedMesh) return;
    mesh.updateMatrixWorld(true);
    mesh.bind(mesh.skeleton);
    skeletons.add(mesh.skeleton);
  });
  pivotRoot.updateMatrixWorld(true);
  for (const skeleton of skeletons) skeleton.update();
  return pivotRoot;
}

/** Restore imported bones from their inverse bind matrices before showing the rig. */
export function resetSkeletonToBindPose(rootGroup: THREE.Group, skeleton: THREE.Skeleton): boolean {
  if (skeleton.bones.length === 0 || skeleton.boneInverses.length !== skeleton.bones.length) return false;
  rootGroup.updateMatrixWorld(true);
  const indexByBone = new Map(skeleton.bones.map((bone, index) => [bone, index]));
  const bindWorld = skeleton.boneInverses.map((inverse) => inverse.clone().invert());
  for (const [index, bone] of skeleton.bones.entries()) {
    const parentBone = bone.parent as THREE.Bone | null;
    const parentIndex = parentBone?.isBone ? indexByBone.get(parentBone) : undefined;
    const parentWorld = parentIndex === undefined
      ? bone.parent?.matrixWorld ?? new THREE.Matrix4()
      : bindWorld[parentIndex];
    const bindLocal = parentWorld.clone().invert().multiply(bindWorld[index]);
    bindLocal.decompose(bone.position, bone.quaternion, bone.scale);
    bone.updateMatrix();
  }
  rootGroup.updateMatrixWorld(true);
  skeleton.update();
  return true;
}

/**
 * Build a template skeleton for any of the 11 Mesh2Motion skeleton types,
 * scaled proportionally to the target character height.
 */
export function buildTemplateSkeleton(
  skeletonType: SkeletonType,
  targetHeight = 1.75,
  templateOptions?: { templateId?: RigTemplateId; extras?: RigExtras; rootOrigin?: [number, number, number] }
): { skeleton: THREE.Skeleton; rootBone: THREE.Bone } {
  const scale = Math.max(0.25, targetHeight / 1.75);
  const bones: THREE.Bone[] = [];

  const mkBone = (
    name: string,
    parent: THREE.Bone | null,
    x: number,
    y: number,
    z: number
  ): THREE.Bone => {
    const b = new THREE.Bone();
    b.name = name;
    b.position.set(x * scale, y * scale, z * scale);
    if (parent) parent.add(b);
    bones.push(b);
    return b;
  };

  const root = mkBone('root', null, 0, 0, 0);
  if (templateOptions?.rootOrigin) root.position.fromArray(templateOptions.rootOrigin);

  const selectedTemplate = templateOptions?.templateId
    ? RIG_TEMPLATES.find((template) => template.id === templateOptions.templateId)
    : null;
  if (skeletonType === 'human' && selectedTemplate) {
    const extras = templateOptions?.extras ?? DEFAULT_RIG_EXTRAS;
    const specs = [
      ...selectedTemplate.bones.filter((bone) => bone.name !== 'root'),
      ...(selectedTemplate.id === 'chibi-extras' ? createExtraBoneSpecs(extras) : []),
    ];
    const bonesByName = new Map<string, THREE.Bone>([['root', root]]);
    for (const spec of specs) {
      const parent = spec.parent ? bonesByName.get(spec.parent) : root;
      if (!parent) throw new Error(`Template ${selectedTemplate.id} thiếu bone cha ${spec.parent}.`);
      const bone = mkBone(
        spec.name,
        parent,
        spec.position[0] * 1.75,
        spec.position[1] * 1.75,
        spec.position[2] * 1.75
      );
      bonesByName.set(spec.name, bone);
    }
    return { skeleton: new THREE.Skeleton(bones), rootBone: root };
  }

  if (skeletonType === 'none') {
    return { skeleton: new THREE.Skeleton(bones), rootBone: root };
  }

  if (skeletonType === 'snake' || skeletonType === 'fish') {
    let prev = mkBone('hips', root, 0, 0.25, 0);
    const segCount = skeletonType === 'snake' ? 10 : 6;
    for (let i = 1; i <= segCount; i++) {
      prev = mkBone(`spine_0${i}`, prev, 0, 0, -0.22);
    }
    mkBone('head', root, 0, 0.28, 0.28);
    return { skeleton: new THREE.Skeleton(bones), rootBone: root };
  }

  if (
    skeletonType === 'fox' ||
    skeletonType === 'horse' ||
    skeletonType === 'quadruped' ||
    skeletonType === 'dragon'
  ) {
    const hips = mkBone('hips', root, 0, 0.72, -0.25);
    const spine = mkBone('spine', hips, 0, 0.05, 0.26);
    const chest = mkBone('chest', spine, 0, 0.05, 0.26);
    const neck = mkBone('neck', chest, 0, 0.16, 0.18);
    mkBone('head', neck, 0, 0.12, 0.14);

    // Tail
    let tail = mkBone('tail_01', hips, 0, 0.02, -0.2);
    tail = mkBone('tail_02', tail, 0, -0.04, -0.22);
    mkBone('tail_03', tail, 0, -0.05, -0.22);

    // Front legs
    const flUpper = mkBone('upper_arm_l', chest, 0.16, -0.1, 0.05);
    const flLower = mkBone('forearm_l', flUpper, 0, -0.28, 0);
    mkBone('hand_l', flLower, 0, -0.28, 0.04);

    const frUpper = mkBone('upper_arm_r', chest, -0.16, -0.1, 0.05);
    const frLower = mkBone('forearm_r', frUpper, 0, -0.28, 0);
    mkBone('hand_r', frLower, 0, -0.28, 0.04);

    // Hind legs
    const blUpper = mkBone('thigh_l', hips, 0.16, -0.08, 0);
    const blLower = mkBone('shin_l', blUpper, 0, -0.32, -0.04);
    mkBone('foot_l', blLower, 0, -0.32, 0.06);

    const brUpper = mkBone('thigh_r', hips, -0.16, -0.08, 0);
    const brLower = mkBone('shin_r', brUpper, 0, -0.32, -0.04);
    mkBone('foot_r', brLower, 0, -0.32, 0.06);

    if (skeletonType === 'dragon') {
      const wingL = mkBone('wing_l', chest, 0.18, 0.12, -0.04);
      mkBone('wing_tip_l', wingL, 0.55, 0.22, -0.1);
      const wingR = mkBone('wing_r', chest, -0.18, 0.12, -0.04);
      mkBone('wing_tip_r', wingR, -0.55, 0.22, -0.1);
    }

    return { skeleton: new THREE.Skeleton(bones), rootBone: root };
  }

  if (skeletonType === 'spider') {
    const hips = mkBone('hips', root, 0, 0.45, 0);
    mkBone('head', hips, 0, 0.04, 0.25);
    for (let leg = 1; leg <= 4; leg++) {
      const zOff = (2.5 - leg) * 0.16;
      const l1 = mkBone(`leg_${leg}_l`, hips, 0.2, 0.05, zOff);
      mkBone(`leg_${leg}_tip_l`, l1, 0.4, -0.45, 0);
      const r1 = mkBone(`leg_${leg}_r`, hips, -0.2, 0.05, zOff);
      mkBone(`leg_${leg}_tip_r`, r1, -0.4, -0.45, 0);
    }
    return { skeleton: new THREE.Skeleton(bones), rootBone: root };
  }

  if (skeletonType === 'bird') {
    const hips = mkBone('hips', root, 0, 0.65, 0);
    const chest = mkBone('chest', hips, 0, 0.16, 0.08);
    const neck = mkBone('neck', chest, 0, 0.16, 0.06);
    mkBone('head', neck, 0, 0.12, 0.06);

    const wingL = mkBone('upper_arm_l', chest, 0.15, 0.05, 0);
    const wingMidL = mkBone('forearm_l', wingL, 0.3, 0.04, -0.04);
    mkBone('hand_l', wingMidL, 0.3, 0, -0.06);

    const wingR = mkBone('upper_arm_r', chest, -0.15, 0.05, 0);
    const wingMidR = mkBone('forearm_r', wingR, -0.3, 0.04, -0.04);
    mkBone('hand_r', wingMidR, -0.3, 0, -0.06);

    const legL = mkBone('thigh_l', hips, 0.1, -0.08, 0);
    const shinL = mkBone('shin_l', legL, 0, -0.28, 0);
    mkBone('foot_l', shinL, 0, -0.26, 0.05);

    const legR = mkBone('thigh_r', hips, -0.1, -0.08, 0);
    const shinR = mkBone('shin_r', legR, 0, -0.28, 0);
    mkBone('foot_r', shinR, 0, -0.26, 0.05);

    return { skeleton: new THREE.Skeleton(bones), rootBone: root };
  }

  // Default: 'human' & 'kaiju'
  const hips = mkBone('hips', root, 0, 0.96, 0);
  const spine = mkBone('spine', hips, 0, 0.16, 0);
  const chest = mkBone('chest', spine, 0, 0.22, 0);
  const neck = mkBone('neck', chest, 0, 0.24, 0);
  mkBone('head', neck, 0, 0.1, 0);

  const shoulderL = mkBone('shoulder_l', chest, 0.14, 0.18, 0);
  const upperArmL = mkBone('upper_arm_l', shoulderL, 0.11, -0.02, 0);
  const forearmL = mkBone('forearm_l', upperArmL, 0, -0.27, 0);
  mkBone('hand_l', forearmL, 0, -0.24, 0);

  const shoulderR = mkBone('shoulder_r', chest, -0.14, 0.18, 0);
  const upperArmR = mkBone('upper_arm_r', shoulderR, -0.11, -0.02, 0);
  const forearmR = mkBone('forearm_r', upperArmR, 0, -0.27, 0);
  mkBone('hand_r', forearmR, 0, -0.24, 0);

  const thighL = mkBone('thigh_l', hips, 0.11, -0.05, 0);
  const shinL = mkBone('shin_l', thighL, 0, -0.42, 0);
  mkBone('foot_l', shinL, 0, -0.41, 0);

  const thighR = mkBone('thigh_r', hips, -0.11, -0.05, 0);
  const shinR = mkBone('shin_r', thighR, 0, -0.42, 0);
  mkBone('foot_r', shinR, 0, -0.41, 0);

  if (skeletonType === 'kaiju') {
    const tail1 = mkBone('tail_01', hips, 0, -0.04, -0.2);
    mkBone('tail_02', tail1, 0, -0.06, -0.35);
  }

  return { skeleton: new THREE.Skeleton(bones), rootBone: root };
}

/**
 * Automatic inverse-distance skin weight solver converting static Meshes into SkinnedMeshes
 * bound to the placed skeleton, mirroring Mesh2Motion's WeightSkin step.
 */
export function autoWeightSkinGroup(
  rootGroup: THREE.Group,
  skeletonType: SkeletonType,
  options: {
    templateId?: RigTemplateId;
    extras?: RigExtras;
    headStiffness?: number;
    templateSkeleton?: { skeleton: THREE.Skeleton; rootBone: THREE.Bone };
  } = {}
): {
  skeleton: THREE.Skeleton;
  summary: RigQualitySummary;
} {
  const templateOptions = skeletonType === 'human' ? options : { ...options, templateId: undefined };
  rootGroup.updateMatrixWorld(true);
  const analysis = analyzeImportedModel(rootGroup, rootGroup.name);
  const initialModelBounds = getRigModelBounds(rootGroup);
  const initialModelSize = initialModelBounds.getSize(new THREE.Vector3());
  const modelHeightRoot = Math.max(initialModelSize.y, 0.2);
  const rootOrigin: [number, number, number] = [
    initialModelBounds.getCenter(new THREE.Vector3()).x,
    initialModelBounds.min.y,
    initialModelBounds.getCenter(new THREE.Vector3()).z,
  ];
  const { skeleton, rootBone } = templateOptions.templateSkeleton ?? buildTemplateSkeleton(
    skeletonType,
    Math.max(0.6, modelHeightRoot || analysis.heightMeters || 1.75),
    { ...templateOptions, rootOrigin }
  );

  const blockingIssues: string[] = [];
  const warnings: string[] = [];
  if (skeletonType === 'none') {
    blockingIssues.push('Chưa chọn template. Hãy chọn template hoặc dùng skeleton có sẵn.');
  }
  const minBoneCount = templateOptions.templateId
    ? countTemplateBones(templateOptions.templateId, templateOptions.extras)
    : MIN_TEMPLATE_BONE_COUNTS[skeletonType];
  if (skeletonType !== 'none' && skeleton.bones.length < minBoneCount) {
    blockingIssues.push(
      `Template ${templateOptions.templateId ?? skeletonType} chỉ tạo ${skeleton.bones.length}/${minBoneCount} xương tối thiểu.`
    );
  }
  if (blockingIssues.length > 0) {
    logAutoRigDebug('Chặn trước bước Skin', { skeletonType, boneCount: skeleton.bones.length, blockingIssues });
    throw new Error(blockingIssues.join(' '));
  }

  // Attach skeleton root to group and compute world bone positions
  if (rootBone.parent !== rootGroup) rootGroup.add(rootBone);
  rootGroup.updateMatrixWorld(true);

  const rootWorldInverse = rootGroup.matrixWorld.clone().invert();
  const modelBoundsRoot = new THREE.Box3().setFromObject(rootGroup).applyMatrix4(rootWorldInverse);
  const modelBottomY = modelBoundsRoot.min.y;
  const modelCenterX = modelBoundsRoot.getCenter(new THREE.Vector3()).x;
  const bonePositions: THREE.Vector3[] = skeleton.bones.map((b) =>
    new THREE.Vector3().setFromMatrixPosition(b.matrixWorld).applyMatrix4(rootWorldInverse)
  );

  const meshesToConvert: THREE.Mesh[] = [];
  rootGroup.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh && !obj.userData?.is_combat_gizmo) {
      meshesToConvert.push(obj as THREE.Mesh);
    }
  });

  const vWorld = new THREE.Vector3();
  const unskinnedMeshNames: string[] = [];
  let skinnedMeshCount = 0;
  let rigidMeshCount = 0;
  const dominantVertexCounts: Record<string, number> = Object.fromEntries(
    skeleton.bones.map((bone) => [bone.name, 0])
  );
  const meshWeightDiagnostics: Array<{ name: string; vertices: number; dominantBoneCounts: Record<string, number> }> = [];
  const rigidMeshDiagnostics: Array<{ name: string; bone: string; vertices: number }> = [];
  const isChibi = RIG_TEMPLATES.find((template) => template.id === templateOptions.templateId)?.proportions === 'chibi';
  const headStiffness = Math.max(0, Math.min(0.98, templateOptions.headStiffness ?? 0.92));
  const headBoneIndex = skeleton.bones.findIndex((bone) => bone.name === 'head');

  const hasCapeMeshInModel = meshesToConvert.some((m) => /cape|cloak|mantle/i.test(m.name));
  const hasTailMeshInModel = meshesToConvert.some((m) => /tail/i.test(m.name));
  const capeBoneIndices = new Set<number>();
  const tailBoneIndices = new Set<number>();
  const chestBoneIndex = skeleton.bones.findIndex((b) => /^chest$/i.test(b.name));
  const neckBoneIndex = skeleton.bones.findIndex((b) => /^neck$/i.test(b.name));
  const hipsBoneIndex = skeleton.bones.findIndex((b) => /^hips$/i.test(b.name));
  skeleton.bones.forEach((b, bi) => {
    if (/^cape/i.test(b.name)) capeBoneIndices.add(bi);
    if (/^tail/i.test(b.name)) tailBoneIndices.add(bi);
  });

  for (const mesh of meshesToConvert) {
    mesh.updateMatrixWorld(true);
    const sourcePosition = mesh.geometry.getAttribute('position');
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    const sourceBounds = mesh.geometry.boundingBox;
    const meshBounds = sourceBounds?.clone().applyMatrix4(mesh.matrixWorld);
    const meshCenterRoot = meshBounds
      ? meshBounds.getCenter(new THREE.Vector3()).applyMatrix4(rootWorldInverse)
      : new THREE.Vector3();
    const meshSize = meshBounds?.getSize(new THREE.Vector3()) ?? new THREE.Vector3();
    const meshSizeRoot = meshSize.applyMatrix4(new THREE.Matrix4().extractRotation(rootWorldInverse));
    const compactMesh = meshSizeRoot.length() <= Math.max(modelHeightRoot * 0.055, 0.025);
    const meshName = mesh.name.toLowerCase();
    const namedAccessory = /eye|hat|helmet|hair|ear|weapon|sword|shield|axe|hammer|dagger|prop|accessory|ornament|decoration|cape|tail/.test(meshName);
    const compactAccessory = !((mesh as THREE.SkinnedMesh).isSkinnedMesh) &&
      compactMesh && (sourcePosition?.count ?? 0) <= 2500 &&
      (meshCenterRoot.y - modelBottomY > modelHeightRoot * 0.52 || Math.abs(meshCenterRoot.x - modelCenterX) > modelHeightRoot * 0.16);
    const isCapeMesh = /cape|cloak|mantle/.test(meshName) && capeBoneIndices.size > 0;
    const isTailMesh = /tail/.test(meshName) && tailBoneIndices.size > 0;
    const extraBendableMesh = isCapeMesh || isTailMesh;

    if (!((mesh as THREE.SkinnedMesh).isSkinnedMesh) && !extraBendableMesh && (namedAccessory || compactAccessory)) {
      let hintedBone: THREE.Bone | undefined;
      if (/weapon|sword|shield|axe|hammer|dagger|prop/.test(meshName)) hintedBone = skeleton.bones.find((bone) => bone.name === 'hand_r');
      else if (/cape/.test(meshName)) hintedBone = skeleton.bones.find((bone) => bone.name === 'cape_01' || bone.name === 'chest');
      else if (/tail/.test(meshName)) hintedBone = skeleton.bones.find((bone) => bone.name === 'tail_01' || bone.name === 'hips');
      else if (/eye|hat|helmet|hair|ear/.test(meshName) || meshCenterRoot.y - modelBottomY >= modelHeightRoot * 0.58) {
        if (/ear/.test(meshName) && meshCenterRoot.x !== modelCenterX) {
          hintedBone = skeleton.bones.find((bone) => bone.name === (meshCenterRoot.x > modelCenterX ? 'ear_l' : 'ear_r'));
        }
        hintedBone ??= skeleton.bones.find((bone) => bone.name === 'head');
      }
      const targetBone = hintedBone ?? skeleton.bones.reduce((closest, bone, index) =>
        bonePositions[index].distanceToSquared(meshCenterRoot) < bonePositions[skeleton.bones.indexOf(closest)].distanceToSquared(meshCenterRoot)
          ? bone
          : closest
      , skeleton.bones[0]);
      const savedWorldMatrix = mesh.matrixWorld.clone();
      mesh.parent?.remove(mesh);
      targetBone.add(mesh);
      mesh.userData.autoRigRigidBone = targetBone.name;
      const localMatrix = targetBone.matrixWorld.clone().invert().multiply(savedWorldMatrix);
      localMatrix.decompose(mesh.position, mesh.quaternion, mesh.scale);
      mesh.updateMatrix();
      rootGroup.updateMatrixWorld(true);
      rigidMeshCount++;
      rigidMeshDiagnostics.push({ name: mesh.name || 'UnnamedMesh', bone: targetBone.name, vertices: sourcePosition?.count ?? 0 });
      continue;
    }

    // If already SkinnedMesh with valid weights and keeping existing skeleton wasn't requested,
    // re-skin its geometry onto our template skeleton cleanly.
    const geo = mesh.geometry.clone();
    // Bake mesh local transform into geometry relative to rootGroup so skin binds cleanly
    mesh.updateMatrixWorld(true);
    const relMatrix = new THREE.Matrix4()
      .copy(rootGroup.matrixWorld)
      .invert()
      .multiply(mesh.matrixWorld);
    geo.applyMatrix4(relMatrix);

    const posAttr = geo.attributes.position;
    if (!posAttr || posAttr.count === 0) {
      unskinnedMeshNames.push(mesh.name || 'UnnamedMesh');
      continue;
    }

    const skinIndices = new Uint16Array(posAttr.count * 4);
    const skinWeights = new Float32Array(posAttr.count * 4);
    const meshDominantCounts: Record<string, number> = Object.fromEntries(
      skeleton.bones.map((bone) => [bone.name, 0])
    );

    const candidateIndices: number[] = [];
    if (isCapeMesh) {
      capeBoneIndices.forEach((bi) => candidateIndices.push(bi));
      if (chestBoneIndex >= 0) candidateIndices.push(chestBoneIndex);
      if (neckBoneIndex >= 0) candidateIndices.push(neckBoneIndex);
    } else if (isTailMesh) {
      tailBoneIndices.forEach((bi) => candidateIndices.push(bi));
      if (hipsBoneIndex >= 0) candidateIndices.push(hipsBoneIndex);
    } else {
      for (let bi = 0; bi < bonePositions.length; bi++) {
        if (bi === 0 && bonePositions.length > 1) continue;
        if (hasCapeMeshInModel && capeBoneIndices.has(bi)) continue;
        if (hasTailMeshInModel && tailBoneIndices.has(bi)) continue;
        candidateIndices.push(bi);
      }
    }

    // Distance-based smooth envelope weight solver (top 4 nearest candidate bones)
    for (let vi = 0; vi < posAttr.count; vi++) {
      vWorld.fromBufferAttribute(posAttr, vi);

      // Track 4 closest bones
      const bestIdx = [0, 0, 0, 0];
      const bestDist = [Infinity, Infinity, Infinity, Infinity];

      for (const bi of candidateIndices) {
        const d = vWorld.distanceToSquared(bonePositions[bi]);
        if (d < bestDist[3]) {
          bestDist[3] = d;
          bestIdx[3] = bi;
          // Insertion sort up to slot 0
          for (let k = 3; k > 0; k--) {
            if (bestDist[k] < bestDist[k - 1]) {
              const td = bestDist[k - 1];
              bestDist[k - 1] = bestDist[k];
              bestDist[k] = td;
              const ti = bestIdx[k - 1];
              bestIdx[k - 1] = bestIdx[k];
              bestIdx[k] = ti;
            }
          }
        }
      }

      let wSum = 0;
      const weights = [0, 0, 0, 0];
      for (let k = 0; k < 4; k++) {
        if (!Number.isFinite(bestDist[k])) continue;
        const w = 1 / Math.pow(Math.sqrt(bestDist[k]) + 0.04, 3);
        weights[k] = w;
        wSum += w;
      }
      if (wSum <= 0) {
        weights[0] = 1;
        wSum = 1;
      }

      const base = vi * 4;
      let vertexWeights = weights;
      let vertexIndices = bestIdx;
      if (isChibi && headStiffness > 0 && headBoneIndex >= 0 && vWorld.y >= bonePositions[headBoneIndex].y - modelHeightRoot * 0.035) {
        const remaining = bestIdx.filter((boneIndex) => boneIndex !== headBoneIndex);
        const remainderWeight = 1 - headStiffness;
        const otherTotal = remaining.reduce((sum, boneIndex) => sum + (weights[bestIdx.indexOf(boneIndex)] ?? 0), 0);
        vertexIndices = [headBoneIndex, ...remaining.slice(0, 3), ...Array(Math.max(0, 3 - remaining.length)).fill(headBoneIndex)];
        vertexWeights = [headStiffness, ...remaining.slice(0, 3).map((boneIndex) =>
          otherTotal > 0 ? (weights[bestIdx.indexOf(boneIndex)] / otherTotal) * remainderWeight : 0
        ), ...Array(Math.max(0, 3 - remaining.length)).fill(0)];
      }
      let dominantIndex = bestIdx[0];
      let dominantWeight = -1;
      for (let k = 0; k < 4; k++) {
        skinIndices[base + k] = vertexIndices[k];
        skinWeights[base + k] = vertexWeights[k] / (isChibi && headStiffness > 0 && headBoneIndex >= 0 && vertexIndices[0] === headBoneIndex && vWorld.y >= bonePositions[headBoneIndex].y - modelHeightRoot * 0.035 ? 1 : wSum);
        if (skinWeights[base + k] > dominantWeight) {
          dominantWeight = skinWeights[base + k];
          dominantIndex = vertexIndices[k];
        }
      }
      const dominantBoneName = skeleton.bones[dominantIndex]?.name ?? 'UnknownBone';
      dominantVertexCounts[dominantBoneName] = (dominantVertexCounts[dominantBoneName] ?? 0) + 1;
      meshDominantCounts[dominantBoneName] = (meshDominantCounts[dominantBoneName] ?? 0) + 1;
    }

    geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
    geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));

    const skinned = new THREE.SkinnedMesh(geo, mesh.material);
    skinned.name = mesh.name || 'SkinnedCharacterMesh';
    skinned.castShadow = true;
    skinned.receiveShadow = true;
    skinned.bind(skeleton);

    const parent = mesh.parent ?? rootGroup;
    parent.remove(mesh);
    mesh.geometry.dispose();
    rootGroup.add(skinned);
    skinnedMeshCount++;
    meshWeightDiagnostics.push({
      name: skinned.name,
      vertices: posAttr.count,
      dominantBoneCounts: meshDominantCounts,
    });
  }

  const targetBoneSet = new Set(skeleton.bones);
  const obsoleteBones: THREE.Bone[] = [];
  rootGroup.traverse((object) => {
    if ((object as THREE.Bone).isBone && !targetBoneSet.has(object as THREE.Bone)) obsoleteBones.push(object as THREE.Bone);
  });
  const obsoleteBoneSet = new Set(obsoleteBones);
  for (const bone of obsoleteBones) {
    for (const child of [...bone.children]) {
      if (!(child as THREE.Bone).isBone) rootGroup.attach(child);
    }
  }
  for (const bone of obsoleteBones) {
    if (!bone.parent || !obsoleteBoneSet.has(bone.parent as THREE.Bone)) bone.removeFromParent();
  }
  if (obsoleteBones.length > 0) {
    warnings.push(`ÄÃ£ thay skeleton cÅ© báº±ng template má»›i vÃ  loáº¡i ${obsoleteBones.length} xÆ°Æ¡ng nguá»“n khÃ´ng cÃ²n dÃ¹ng.`);
  }

  const totalRiggedVertices = Object.values(dominantVertexCounts).reduce((sum, count) => sum + count, 0);
  for (const [boneName, count] of Object.entries(dominantVertexCounts)) {
    if (totalRiggedVertices > 0 && count / totalRiggedVertices > 0.8) {
      warnings.push(`Skin dồn vào 1 xương: ${boneName} nhận ${Math.round((count / totalRiggedVertices) * 100)}% vertex.`);
    }
  }

  rootGroup.updateMatrixWorld(true);
  const overlapThreshold = Math.max((analysis.heightMeters || 1) * 0.005, 0.001);
  const coincidentPairs = new Set<string>();
  for (const bone of skeleton.bones) {
    const parent = bone.parent;
    if (!(parent as THREE.Bone | null)?.isBone) continue;
    const parentBone = parent as THREE.Bone;
    const distance = bone.getWorldPosition(new THREE.Vector3()).distanceTo(
      parentBone.getWorldPosition(new THREE.Vector3())
    );
    if (distance < overlapThreshold) coincidentPairs.add(`${parentBone.name} ↔ ${bone.name}`);
  }
  for (const pair of coincidentPairs) warnings.push(`Hai xương gần trùng vị trí: ${pair}.`);

  const valid = skeleton.bones.length >= 2 && skinnedMeshCount + rigidMeshCount > 0 && unskinnedMeshNames.length === 0;
  if (!valid) {
    blockingIssues.push(
      `Kiểm tra chất lượng thất bại: ${skeleton.bones.length} xương, ${skinnedMeshCount} mesh đã skin, ${unskinnedMeshNames.length} mesh lỗi.`
    );
  }
  logAutoRigDebug('Kết quả WeightSkin', {
    boneCount: skeleton.bones.length,
    bones: skeleton.bones.map((bone) => ({
      name: bone.name,
      worldPosition: bone.getWorldPosition(new THREE.Vector3()).toArray(),
    })),
    skinnedMeshCount,
    rigidMeshCount,
    dominantVertexCounts,
    meshes: meshWeightDiagnostics,
    rigidMeshes: rigidMeshDiagnostics,
    blockingIssues,
    warnings,
  });

  return {
    skeleton,
    summary: {
      boneCount: skeleton.bones.length,
      skinnedMeshCount,
      softSkinnedMeshCount: skinnedMeshCount,
      rigidMeshCount,
      unskinnedMeshNames,
      skeletonType,
      valid,
      dominantVertexCounts,
      blockingIssues,
      warnings,
    },
  };
}

export interface ExistingSkeletonInspection {
  skeleton: THREE.Skeleton | null;
  skinnedMeshCount: number;
  dominantVertexCounts: Record<string, number>;
  blockingIssues: string[];
  warnings: string[];
}

/** Find one shared, already-skinned skeleton without replacing geometry or weights. */
export function inspectExistingSkeleton(root: THREE.Object3D): ExistingSkeletonInspection {
  const skeletons = new Set<THREE.Skeleton>();
  let skinnedMeshCount = 0;
  root.traverse((obj) => {
    if ((obj as THREE.SkinnedMesh).isSkinnedMesh) {
      const mesh = obj as THREE.SkinnedMesh;
      skinnedMeshCount++;
      if (mesh.skeleton) skeletons.add(mesh.skeleton);
    }
  });

  const blockingIssues: string[] = [];
  const warnings: string[] = [];
  const dominantVertexCounts: Record<string, number> = {};
  const meshDiagnostics: Array<Record<string, unknown>> = [];
  if (skinnedMeshCount === 0 || skeletons.size === 0) {
    blockingIssues.push('Model chưa có SkinnedMesh và skeleton dùng được.');
  } else if (skeletons.size > 1) {
    blockingIssues.push(`Model có ${skeletons.size} skeleton khác nhau; luồng hiện tại chỉ nhận một skeleton chung.`);
  }

  const skeleton = skeletons.size === 1 ? [...skeletons][0] : null;
  if (skeleton && skeleton.bones.length < 2) {
    blockingIssues.push(`Skeleton có sẵn chỉ có ${skeleton.bones.length} xương.`);
  }
  if (skeleton) {
    const seen = new Set<string>();
    for (const bone of skeleton.bones) {
      dominantVertexCounts[bone.name] = 0;
      const key = bone.name.trim().toLowerCase();
      if (!key || seen.has(key)) warnings.push(`Tên xương trùng hoặc rỗng: "${bone.name}".`);
      seen.add(key);
    }

    root.updateMatrixWorld(true);
    root.traverse((obj) => {
      if (!(obj as THREE.SkinnedMesh).isSkinnedMesh) return;
      const mesh = obj as THREE.SkinnedMesh;
      const positions = mesh.geometry.getAttribute('position');
      const indices = mesh.geometry.getAttribute('skinIndex');
      const weights = mesh.geometry.getAttribute('skinWeight');
      const perMesh: Record<string, number> = {};
      if (!positions || !indices || !weights || indices.itemSize !== weights.itemSize) {
        blockingIssues.push(`Mesh ${mesh.name || 'UnnamedMesh'} thiếu skinIndex/skinWeight hợp lệ.`);
        meshDiagnostics.push({ name: mesh.name || 'UnnamedMesh', vertices: positions?.count ?? 0, error: 'Missing skin attributes' });
        return;
      }

      for (const bone of skeleton!.bones) perMesh[bone.name] = 0;
      for (let vertex = 0; vertex < positions.count; vertex++) {
        let sum = 0;
        let dominantWeight = -1;
        let dominantIndex = -1;
        for (let slot = 0; slot < indices.itemSize; slot++) {
          const boneIndex = indices.getComponent(vertex, slot);
          const weight = weights.getComponent(vertex, slot);
          sum += weight;
          if (weight > dominantWeight) {
            dominantWeight = weight;
            dominantIndex = boneIndex;
          }
        }
        if (Math.abs(sum - 1) > 0.01) {
          blockingIssues.push(`Mesh ${mesh.name || 'UnnamedMesh'} có vertex ${vertex} với tổng skin weight ${sum.toFixed(3)} (cần bằng 1).`);
          break;
        }
        if (!Number.isInteger(dominantIndex) || dominantIndex < 0 || dominantIndex >= skeleton!.bones.length) {
          blockingIssues.push(`Mesh ${mesh.name || 'UnnamedMesh'} có skinIndex ngoài skeleton tại vertex ${vertex}.`);
          break;
        }
        const dominantBoneName = skeleton!.bones[dominantIndex].name;
        dominantVertexCounts[dominantBoneName] = (dominantVertexCounts[dominantBoneName] ?? 0) + 1;
        perMesh[dominantBoneName] = (perMesh[dominantBoneName] ?? 0) + 1;
      }
      meshDiagnostics.push({ name: mesh.name || 'UnnamedMesh', vertices: positions.count, dominantBoneCounts: perMesh });
    });

    const totalVertices = Object.values(dominantVertexCounts).reduce((sum, count) => sum + count, 0);
    for (const [boneName, count] of Object.entries(dominantVertexCounts)) {
      if (totalVertices > 0 && count / totalVertices > 0.8) {
        warnings.push(`Skin dồn vào 1 xương: ${boneName} nhận ${Math.round((count / totalVertices) * 100)}% vertex.`);
      }
    }

    const modelBounds = new THREE.Box3().setFromObject(root);
    const modelSize = modelBounds.getSize(new THREE.Vector3());
    const overlapThreshold = Math.max(modelSize.y * 0.005, 0.001);
    for (const bone of skeleton.bones) {
      if (!(bone.parent as THREE.Bone | null)?.isBone) continue;
      const parent = bone.parent as THREE.Bone;
      if (bone.getWorldPosition(new THREE.Vector3()).distanceTo(parent.getWorldPosition(new THREE.Vector3())) < overlapThreshold) {
        warnings.push(`Hai xương gần trùng vị trí: ${parent.name} ↔ ${bone.name}.`);
      }
    }
  }

  logAutoRigDebug('Kiểm tra skeleton có sẵn', {
    boneCount: skeleton?.bones.length ?? 0,
    skinnedMeshCount,
    skeletonCount: skeletons.size,
    bones: skeleton?.bones.map((bone) => ({
      name: bone.name,
      worldPosition: bone.getWorldPosition(new THREE.Vector3()).toArray(),
      parent: bone.parent?.name ?? null,
    })) ?? [],
    blockingIssues,
    warnings,
    meshes: meshDiagnostics,
  });
  return { skeleton, skinnedMeshCount, dominantVertexCounts, blockingIssues, warnings };
}

const STANDARD_BONE_ALIASES: Record<string, string[]> = {
  root: ['root'],
  hips: ['hips', 'pelvis', 'mixamorighips'],
  spine: ['spine', 'mixamorigspine'],
  chest: ['chest', 'spine1', 'spine2', 'upperchest', 'mixamorigspine1', 'mixamorigspine2'],
  neck: ['neck', 'mixamorigneck'],
  head: ['head', 'mixamorighead'],
  shoulder_l: ['shoulderl', 'leftshoulder', 'mixamorigleftshoulder'],
  shoulder_r: ['shoulderr', 'rightshoulder', 'mixamorigrightshoulder'],
  upper_arm_l: ['upperarml', 'leftarm', 'leftupperarm', 'mixamorigleftarm'],
  upper_arm_r: ['upperarmr', 'rightarm', 'rightupperarm', 'mixamorigrightarm'],
  forearm_l: ['forearml', 'lowerarml', 'leftforearm', 'leftlowerarm', 'mixamorigleftforearm'],
  forearm_r: ['forearmr', 'lowerarmr', 'rightforearm', 'rightlowerarm', 'mixamorigrightforearm'],
  hand_l: ['handl', 'lefthand', 'mixamoriglefthand'],
  hand_r: ['handr', 'righthand', 'mixamorigrighthand'],
  thigh_l: ['thighl', 'upperlegl', 'leftupleg', 'leftthigh', 'leftupperleg', 'mixamorigleftupleg'],
  thigh_r: ['thighr', 'upperlegr', 'rightupleg', 'rightthigh', 'rightupperleg', 'mixamorigrightupleg'],
  shin_l: ['shinl', 'lowerlegl', 'leftleg', 'leftcalf', 'leftlowerleg', 'mixamorigleftleg'],
  shin_r: ['shinr', 'lowerlegr', 'rightleg', 'rightcalf', 'rightlowerleg', 'mixamorigrightleg'],
  foot_l: ['footl', 'leftfoot', 'mixamorigleftfoot'],
  foot_r: ['footr', 'rightfoot', 'mixamorigrightfoot'],
};

const STANDARD_BONE_NAMES = new Set(Object.keys(STANDARD_BONE_ALIASES));
const BONE_ALIAS_TO_STANDARD = new Map<string, string>();
for (const [standard, aliases] of Object.entries(STANDARD_BONE_ALIASES)) {
  BONE_ALIAS_TO_STANDARD.set(normBoneName(standard), standard);
  for (const alias of aliases) BONE_ALIAS_TO_STANDARD.set(normBoneName(alias), standard);
}

function normalizedBonePath(name: string) {
  const leaf = name.split(/[|/]/).pop() ?? name;
  return normBoneName(leaf);
}

function canonicalBoneKey(name: string) {
  const normalized = normalizedBonePath(name);
  return BONE_ALIAS_TO_STANDARD.get(normalized) ?? normalized;
}

function isGltfCubicSplineTrack(track: THREE.KeyframeTrack) {
  return Boolean((track.createInterpolant as typeof track.createInterpolant & { isInterpolantFactoryMethodGLTFCubicSpline?: boolean })
    .isInterpolantFactoryMethodGLTFCubicSpline);
}

/** Rename recognized standard/Mixamo bone names and leave unknown extras untouched. */
export function mapExistingBoneNamesToStandard(
  skeleton: THREE.Skeleton,
  clips: THREE.AnimationClip[] = []
): string[] {
  const targetOwners = new Map<string, THREE.Bone[]>();
  for (const bone of skeleton.bones) {
    const target = canonicalBoneKey(bone.name);
    if (!STANDARD_BONE_NAMES.has(target)) continue;
    const owners = targetOwners.get(target) ?? [];
    owners.push(bone);
    targetOwners.set(target, owners);
  }
  const warnings: string[] = [];
  for (const [target, owners] of targetOwners) {
    if (owners.length > 1) {
      warnings.push(`Không đổi tên thành ${target}: nhiều xương cùng khớp alias (${owners.map((bone) => bone.name).join(', ')}).`);
    }
  }
  for (const [target, owners] of targetOwners) {
    if (owners.length === 1) {
      const bone = owners[0];
      const previousName = bone.name;
      bone.name = target;
      if (previousName !== target) {
        for (const clip of clips) {
          for (const track of clip.tracks) {
            if (track.name === previousName || track.name.startsWith(`${previousName}.`)) {
              track.name = `${target}${track.name.slice(previousName.length)}`;
            }
          }
        }
      }
    }
  }
  logAutoRigDebug('Map tên xương chuẩn', { bones: skeleton.bones.map((bone) => bone.name), warnings });
  return warnings;
}

function getCanonicalBoneMap(skeleton: THREE.Skeleton) {
  const result = new Map<string, THREE.Bone>();
  for (const bone of skeleton.bones) {
    const key = canonicalBoneKey(bone.name);
    if (!result.has(key)) result.set(key, bone);
  }
  return result;
}

function getSkeletonBindRotations(skeleton: THREE.Skeleton) {
  const rotations = new Map<string, THREE.Quaternion>();
  const indexByBone = new Map(skeleton.bones.map((bone, index) => [bone, index]));
  const bindWorld = skeleton.bones.map((bone, index) =>
    skeleton.boneInverses[index]?.clone().invert() ?? bone.matrixWorld.clone()
  );

  for (const [index, bone] of skeleton.bones.entries()) {
    const bindLocal = bindWorld[index].clone();
    const parentBone = bone.parent as THREE.Bone | null;
    const parentIndex = parentBone?.isBone ? indexByBone.get(parentBone) : undefined;
    if (parentIndex !== undefined) {
      bindLocal.premultiply(bindWorld[parentIndex].clone().invert());
    }
    const rotation = new THREE.Quaternion();
    bindLocal.decompose(new THREE.Vector3(), rotation, new THREE.Vector3());
    const key = canonicalBoneKey(bone.name);
    if (!rotations.has(key)) rotations.set(key, rotation);
  }
  return rotations;
}

/** Retarget absolute local quaternion keys by preserving their rotation from the source bind pose. */
export function retargetClipRotationsToSkeleton(
  sourceSkeleton: THREE.Skeleton,
  targetSkeleton: THREE.Skeleton,
  clips: THREE.AnimationClip[]
) {
  const sourceBind = getSkeletonBindRotations(sourceSkeleton);
  const targetBind = getSkeletonBindRotations(targetSkeleton);
  const targetBones = getCanonicalBoneMap(targetSkeleton);
  const sourceBones = getCanonicalBoneMap(sourceSkeleton);
  const rotation = new THREE.Quaternion();

  for (const clip of clips) {
    for (const track of clip.tracks) {
      const dot = track.name.lastIndexOf('.');
      const cubicSpline = isGltfCubicSplineTrack(track);
      const valueSize = track.getValueSize();
      if (dot <= 0 || track.name.slice(dot + 1) !== 'quaternion') continue;
      if ((cubicSpline && valueSize !== 12) || (!cubicSpline && valueSize !== 4)) continue;
      const key = canonicalBoneKey(track.name.slice(0, dot));
      const sourceBone = sourceBones.get(key);
      const targetBone = targetBones.get(key);
      const sourceRotation = sourceBind.get(key);
      const targetRotation = targetBind.get(key);
      if (!sourceBone || !targetBone || !sourceRotation || !targetRotation) continue;

      const correction = targetRotation.clone().multiply(sourceRotation.clone().invert());
      if (correction.angleTo(new THREE.Quaternion()) < 1e-7) continue;

      const values = track.values as Float32Array;
      const valuesPerKey = valueSize;

      for (let keyframe = 0; keyframe < track.times.length; keyframe++) {
        const keyOffset = keyframe * valuesPerKey;
        const quaternionCount = cubicSpline ? 3 : 1;
        for (let part = 0; part < quaternionCount; part++) {
          const offset = keyOffset + part * 4;
          rotation.fromArray(values, offset).premultiply(correction);
          if (!cubicSpline || part === 1) rotation.normalize();
          rotation.toArray(values, offset);
        }
      }
    }
  }
}

/** Align imported position tracks to the target bind pose while preserving authored motion deltas. */
export function retargetClipTranslationsToSkeleton(
  skeleton: THREE.Skeleton,
  clips: THREE.AnimationClip[],
  dropUnmappedBoneTracks = false
) {
  const byName = getCanonicalBoneMap(skeleton);
  for (const clip of clips) {
    const retainedTracks: THREE.KeyframeTrack[] = [];
    for (const track of clip.tracks) {
      const dot = track.name.lastIndexOf('.');
      if (dot <= 0) {
        retainedTracks.push(track);
        continue;
      }
      const sourcePath = track.name.slice(0, dot);
      const bone = byName.get(canonicalBoneKey(sourcePath));
      if (!bone) {
        if (!dropUnmappedBoneTracks) retainedTracks.push(track);
        continue;
      }
      const property = track.name.slice(dot + 1);
      if (sourcePath !== bone.name) track.name = `${bone.name}.${property}`;
      retainedTracks.push(track);
      const cubicSpline = isGltfCubicSplineTrack(track);
      const valueSize = track.getValueSize();
      if (property !== 'position' || track.times.length === 0) continue;
      if ((cubicSpline && valueSize !== 9) || (!cubicSpline && valueSize !== 3)) continue;

      const values = track.values as Float32Array;
      const valuesPerKey = valueSize;
      const positionOffset = cubicSpline ? 3 : 0;
      const firstValue = positionOffset;
      const delta = new THREE.Vector3(
        bone.position.x - values[firstValue],
        bone.position.y - values[firstValue + 1],
        bone.position.z - values[firstValue + 2]
      );
      for (let keyframe = 0; keyframe < track.times.length; keyframe++) {
        const offset = keyframe * valuesPerKey + positionOffset;
        values[offset] += delta.x;
        values[offset + 1] += delta.y;
        values[offset + 2] += delta.z;
      }
    }
    clip.tracks = retainedTracks;
  }
}

/**
 * Generates an unrigged low-poly humanoid test mesh so users can immediately test
 * the full Phase R Auto-Rig flow without needing an external .glb file on disk.
 */
export function buildUnriggedSampleMesh(): THREE.Group {
  const group = new THREE.Group();
  group.name = 'Unrigged_Knight_Mesh';

  const bodyMat = new THREE.MeshStandardMaterial({
    color: 0x64748b,
    metalness: 0.65,
    roughness: 0.35,
  });
  const accentMat = new THREE.MeshStandardMaterial({
    color: 0xd97706,
    metalness: 0.85,
    roughness: 0.25,
  });

  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, name: string) => {
    const m = new THREE.Mesh(geo, mat);
    m.name = name;
    m.position.set(x, y, z);
    m.castShadow = true;
    m.receiveShadow = true;
    group.add(m);
  };

  add(new THREE.BoxGeometry(0.34, 0.48, 0.22), bodyMat, 0, 1.24, 0, 'Torso');
  add(new THREE.BoxGeometry(0.2, 0.22, 0.22), accentMat, 0, 1.66, 0, 'Head');
  add(new THREE.CylinderGeometry(0.055, 0.048, 0.54, 10), bodyMat, 0.27, 1.22, 0, 'Arm_L');
  add(new THREE.CylinderGeometry(0.055, 0.048, 0.54, 10), bodyMat, -0.27, 1.22, 0, 'Arm_R');
  add(new THREE.CylinderGeometry(0.075, 0.058, 0.86, 10), bodyMat, 0.11, 0.46, 0, 'Leg_L');
  add(new THREE.CylinderGeometry(0.075, 0.058, 0.86, 10), bodyMat, -0.11, 0.46, 0, 'Leg_R');

  return group;
}
