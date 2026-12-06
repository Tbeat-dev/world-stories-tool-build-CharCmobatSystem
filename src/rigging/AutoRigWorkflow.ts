import * as THREE from 'three';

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
  unskinnedMeshNames: string[];
  skeletonType: SkeletonType;
  valid: boolean;
}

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

  root.updateMatrixWorld(true);
  const box = new THREE.Box3();

  root.traverse((obj) => {
    if ((obj as THREE.Bone).isBone) {
      existingBoneCount++;
    }
    if ((obj as THREE.Mesh).isMesh) {
      const mesh = obj as THREE.Mesh;
      meshCount++;
      if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) {
        skinnedMeshCount++;
      }
      const geo = mesh.geometry;
      if (geo) {
        const pos = geo.attributes.position;
        if (pos) {
          vertexCount += pos.count;
          triangleCount += geo.index ? Math.floor(geo.index.count / 3) : Math.floor(pos.count / 3);
        }
        geo.computeBoundingBox();
        if (geo.boundingBox) {
          const mb = geo.boundingBox.clone().applyMatrix4(mesh.matrixWorld);
          box.union(mb);
        }
      }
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

/**
 * Build a template skeleton for any of the 11 Mesh2Motion skeleton types,
 * scaled proportionally to the target character height.
 */
export function buildTemplateSkeleton(
  skeletonType: SkeletonType,
  targetHeight = 1.75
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
  skeletonType: SkeletonType
): {
  skeleton: THREE.Skeleton;
  summary: RigQualitySummary;
} {
  rootGroup.updateMatrixWorld(true);
  const analysis = analyzeImportedModel(rootGroup, rootGroup.name);
  const { skeleton, rootBone } = buildTemplateSkeleton(
    skeletonType,
    Math.max(0.6, analysis.heightMeters || 1.75)
  );

  // Attach skeleton root to group and compute world bone positions
  rootGroup.add(rootBone);
  rootGroup.updateMatrixWorld(true);

  const bonePositions: THREE.Vector3[] = skeleton.bones.map((b) =>
    new THREE.Vector3().setFromMatrixPosition(b.matrixWorld)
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

  for (const mesh of meshesToConvert) {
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

    // Distance-based smooth envelope weight solver (top 4 nearest bones)
    for (let vi = 0; vi < posAttr.count; vi++) {
      vWorld.fromBufferAttribute(posAttr, vi);

      // Track 4 closest bones
      const bestIdx = [0, 0, 0, 0];
      const bestDist = [Infinity, Infinity, Infinity, Infinity];

      for (let bi = 0; bi < bonePositions.length; bi++) {
        // Skip root bone at origin unless it's the only bone
        if (bi === 0 && bonePositions.length > 1) continue;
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
      for (let k = 0; k < 4; k++) {
        skinIndices[base + k] = bestIdx[k];
        skinWeights[base + k] = weights[k] / wSum;
      }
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
  }

  return {
    skeleton,
    summary: {
      boneCount: skeleton.bones.length,
      skinnedMeshCount,
      unskinnedMeshNames,
      skeletonType,
      valid: skinnedMeshCount > 0 && unskinnedMeshNames.length === 0,
    },
  };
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
