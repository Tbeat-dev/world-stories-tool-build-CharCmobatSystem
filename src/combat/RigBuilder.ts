import * as THREE from 'three';
import type { CombatMoveDef, PropWeaponId } from './types';

export interface BuiltCharacterRig {
  rootGroup: THREE.Group;
  skeletonRootBone: THREE.Bone;
  skeleton: THREE.Skeleton;
  bonesByName: Record<string, THREE.Bone>;
  clips: THREE.AnimationClip[];
  characterName: string;
}

/**
 * Builds an articulated multi-part PBR warrior character with a real THREE.Skeleton
 * and procedural skeletal AnimationClips (Idle, Run, Slash_Light_1, Slash_Light_2,
 * Heavy_Cleave, Dash_Step_RM) so the entire combat/VFX pipeline works out of the box
 * even before importing a custom GLB.
 */
export function buildProceduralWarriorRig(): BuiltCharacterRig {
  const rootGroup = new THREE.Group();
  rootGroup.name = 'Vanguard_Knight';

  // Materials (varied PBR roughness & metalness)
  const armorDark = new THREE.MeshStandardMaterial({
    color: 0x262d3a,
    metalness: 0.72,
    roughness: 0.34,
  });
  const armorSteel = new THREE.MeshStandardMaterial({
    color: 0x7a8699,
    metalness: 0.88,
    roughness: 0.22,
  });
  const trimGold = new THREE.MeshStandardMaterial({
    color: 0xd49b35,
    metalness: 0.9,
    roughness: 0.25,
  });
  const underSuit = new THREE.MeshStandardMaterial({
    color: 0x161920,
    metalness: 0.12,
    roughness: 0.82,
  });
  const visorGlow = new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    emissive: 0x0ea5e9,
    emissiveIntensity: 1.6,
    metalness: 0.2,
    roughness: 0.2,
  });

  // Bone hierarchy (bottom-center grounded at Y = 0, hips at Y = 0.96)
  const root = new THREE.Bone();
  root.name = 'root';
  root.position.set(0, 0, 0);

  const hips = new THREE.Bone();
  hips.name = 'hips';
  hips.position.set(0, 0.96, 0);
  root.add(hips);

  const spine = new THREE.Bone();
  spine.name = 'spine';
  spine.position.set(0, 0.16, 0);
  hips.add(spine);

  const chest = new THREE.Bone();
  chest.name = 'chest';
  chest.position.set(0, 0.22, 0);
  spine.add(chest);

  const neck = new THREE.Bone();
  neck.name = 'neck';
  neck.position.set(0, 0.24, 0);
  chest.add(neck);

  const head = new THREE.Bone();
  head.name = 'head';
  head.position.set(0, 0.1, 0);
  neck.add(head);

  // Left arm
  const shoulderL = new THREE.Bone();
  shoulderL.name = 'shoulder_l';
  shoulderL.position.set(0.14, 0.18, 0);
  chest.add(shoulderL);

  const upperArmL = new THREE.Bone();
  upperArmL.name = 'upper_arm_l';
  upperArmL.position.set(0.11, -0.02, 0);
  shoulderL.add(upperArmL);

  const forearmL = new THREE.Bone();
  forearmL.name = 'forearm_l';
  forearmL.position.set(0, -0.27, 0);
  upperArmL.add(forearmL);

  const handL = new THREE.Bone();
  handL.name = 'hand_l';
  handL.position.set(0, -0.24, 0);
  forearmL.add(handL);

  // Right arm
  const shoulderR = new THREE.Bone();
  shoulderR.name = 'shoulder_r';
  shoulderR.position.set(-0.14, 0.18, 0);
  chest.add(shoulderR);

  const upperArmR = new THREE.Bone();
  upperArmR.name = 'upper_arm_r';
  upperArmR.position.set(-0.11, -0.02, 0);
  shoulderR.add(upperArmR);

  const forearmR = new THREE.Bone();
  forearmR.name = 'forearm_r';
  forearmR.position.set(0, -0.27, 0);
  upperArmR.add(forearmR);

  const handR = new THREE.Bone();
  handR.name = 'hand_r';
  handR.position.set(0, -0.24, 0);
  forearmR.add(handR);

  // Left leg
  const thighL = new THREE.Bone();
  thighL.name = 'thigh_l';
  thighL.position.set(0.11, -0.05, 0);
  hips.add(thighL);

  const shinL = new THREE.Bone();
  shinL.name = 'shin_l';
  shinL.position.set(0, -0.42, 0);
  thighL.add(shinL);

  const footL = new THREE.Bone();
  footL.name = 'foot_l';
  footL.position.set(0, -0.41, 0);
  shinL.add(footL);

  // Right leg
  const thighR = new THREE.Bone();
  thighR.name = 'thigh_r';
  thighR.position.set(-0.11, -0.05, 0);
  hips.add(thighR);

  const shinR = new THREE.Bone();
  shinR.name = 'shin_r';
  shinR.position.set(0, -0.42, 0);
  thighR.add(shinR);

  const footR = new THREE.Bone();
  footR.name = 'foot_r';
  footR.position.set(0, -0.41, 0);
  shinR.add(footR);

  const allBones: THREE.Bone[] = [
    root,
    hips,
    spine,
    chest,
    neck,
    head,
    shoulderL,
    upperArmL,
    forearmL,
    handL,
    shoulderR,
    upperArmR,
    forearmR,
    handR,
    thighL,
    shinL,
    footL,
    thighR,
    shinR,
    footR,
  ];

  const bonesByName: Record<string, THREE.Bone> = {};
  for (const b of allBones) {
    bonesByName[b.name] = b;
  }

  // Helper to attach castShadow meshes cleanly to bones
  const attachPart = (
    bone: THREE.Bone,
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    pos: [number, number, number],
    rot: [number, number, number] = [0, 0, 0],
    name = 'ArmorPart'
  ) => {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = name;
    mesh.position.set(pos[0], pos[1], pos[2]);
    mesh.rotation.set(rot[0], rot[1], rot[2]);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    bone.add(mesh);
    return mesh;
  };

  // Pelvis & belt
  attachPart(hips, new THREE.BoxGeometry(0.28, 0.14, 0.2), armorDark, [0, 0.02, 0], [0, 0, 0], 'Pelvis');
  attachPart(hips, new THREE.BoxGeometry(0.3, 0.045, 0.22), trimGold, [0, 0.08, 0], [0, 0, 0], 'Belt');

  // Waist & Cuirass
  attachPart(spine, new THREE.CylinderGeometry(0.13, 0.115, 0.22, 10), underSuit, [0, 0.09, 0], [0, 0, 0], 'Abdomen');
  attachPart(chest, new THREE.BoxGeometry(0.34, 0.27, 0.23), armorDark, [0, 0.11, 0], [0, 0, 0], 'ChestPlate');
  attachPart(chest, new THREE.BoxGeometry(0.28, 0.16, 0.25), armorSteel, [0, 0.14, 0.015], [0, 0, 0], 'ChestTrim');
  attachPart(chest, new THREE.BoxGeometry(0.08, 0.14, 0.26), trimGold, [0, 0.14, 0.015], [0, 0, 0], 'ChestCrest');

  // Helmet + Visor
  attachPart(neck, new THREE.CylinderGeometry(0.055, 0.065, 0.1, 8), underSuit, [0, 0.04, 0], [0, 0, 0], 'Neck');
  attachPart(head, new THREE.BoxGeometry(0.19, 0.22, 0.22), armorSteel, [0, 0.11, 0], [0, 0, 0], 'Helmet');
  attachPart(head, new THREE.BoxGeometry(0.15, 0.042, 0.04), visorGlow, [0, 0.12, 0.1], [0, 0, 0], 'Visor');
  attachPart(head, new THREE.BoxGeometry(0.04, 0.12, 0.24), trimGold, [0, 0.21, -0.01], [0, 0, 0], 'HelmetCrest');

  // Pauldrons & Arms
  attachPart(shoulderL, new THREE.SphereGeometry(0.105, 12, 10), armorSteel, [0.05, 0.02, 0], [0, 0, -0.2], 'Pauldron_L');
  attachPart(upperArmL, new THREE.CylinderGeometry(0.052, 0.046, 0.26, 8), underSuit, [0, -0.13, 0], [0, 0, 0], 'UpperArm_L');
  attachPart(forearmL, new THREE.BoxGeometry(0.095, 0.22, 0.095), armorDark, [0, -0.11, 0], [0, 0, 0], 'Vambrace_L');
  attachPart(handL, new THREE.BoxGeometry(0.075, 0.09, 0.085), armorSteel, [0, -0.045, 0], [0, 0, 0], 'Gauntlet_L');

  attachPart(shoulderR, new THREE.SphereGeometry(0.105, 12, 10), armorSteel, [-0.05, 0.02, 0], [0, 0, 0.2], 'Pauldron_R');
  attachPart(upperArmR, new THREE.CylinderGeometry(0.052, 0.046, 0.26, 8), underSuit, [0, -0.13, 0], [0, 0, 0], 'UpperArm_R');
  attachPart(forearmR, new THREE.BoxGeometry(0.095, 0.22, 0.095), armorDark, [0, -0.11, 0], [0, 0, 0], 'Vambrace_R');
  attachPart(handR, new THREE.BoxGeometry(0.075, 0.09, 0.085), armorSteel, [0, -0.045, 0], [0, 0, 0], 'Gauntlet_R');

  // Legs & Greaves
  attachPart(thighL, new THREE.CylinderGeometry(0.075, 0.06, 0.38, 10), underSuit, [0, -0.2, 0], [0, 0, 0], 'Thigh_L');
  attachPart(thighL, new THREE.BoxGeometry(0.12, 0.24, 0.13), armorDark, [0.01, -0.18, 0.01], [0, 0, 0], 'Cuisse_L');
  attachPart(shinL, new THREE.BoxGeometry(0.11, 0.36, 0.12), armorSteel, [0, -0.2, 0.01], [0, 0, 0], 'Greave_L');
  attachPart(footL, new THREE.BoxGeometry(0.105, 0.08, 0.22), armorDark, [0, -0.04, 0.05], [0, 0, 0], 'Boot_L');

  attachPart(thighR, new THREE.CylinderGeometry(0.075, 0.06, 0.38, 10), underSuit, [0, -0.2, 0], [0, 0, 0], 'Thigh_R');
  attachPart(thighR, new THREE.BoxGeometry(0.12, 0.24, 0.13), armorDark, [-0.01, -0.18, 0.01], [0, 0, 0], 'Cuisse_R');
  attachPart(shinR, new THREE.BoxGeometry(0.11, 0.36, 0.12), armorSteel, [0, -0.2, 0.01], [0, 0, 0], 'Greave_R');
  attachPart(footR, new THREE.BoxGeometry(0.105, 0.08, 0.22), armorDark, [0, -0.04, 0.05], [0, 0, 0], 'Boot_R');

  // Dummy tiny skinned mesh bound to the skeleton so THREE.Skeleton & GLB export keep full skin metadata
  const proxyGeo = new THREE.BoxGeometry(0.02, 0.02, 0.02);
  const posAttr = proxyGeo.attributes.position;
  const skinIndices = new Uint16Array(posAttr.count * 4);
  const skinWeights = new Float32Array(posAttr.count * 4);
  for (let i = 0; i < posAttr.count; i++) {
    skinIndices[i * 4] = 1; // hips
    skinWeights[i * 4] = 1.0;
  }
  proxyGeo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
  proxyGeo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));

  const proxyMat = new THREE.MeshStandardMaterial({
    color: 0x262d3a,
    transparent: true,
    opacity: 0.0,
    depthWrite: false,
  });
  const skinnedProxy = new THREE.SkinnedMesh(proxyGeo, proxyMat);
  skinnedProxy.name = 'RigSkeletonProxy';
  skinnedProxy.add(root);

  const skeleton = new THREE.Skeleton(allBones);
  skinnedProxy.bind(skeleton);
  rootGroup.add(skinnedProxy);

  const clips = buildProceduralCombatClips();

  return {
    rootGroup,
    skeletonRootBone: root,
    skeleton,
    bonesByName,
    clips,
    characterName: 'Vanguard_Knight',
  };
}

/**
 * Helper to build a QuaternionKeyframeTrack from Euler keyframes [x, y, z] in radians.
 */
function eulerTrack(
  boneName: string,
  times: number[],
  eulers: [number, number, number][]
): THREE.QuaternionKeyframeTrack {
  const values: number[] = [];
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  for (const [rx, ry, rz] of eulers) {
    e.set(rx, ry, rz, 'XYZ');
    q.setFromEuler(e);
    values.push(q.x, q.y, q.z, q.w);
  }
  return new THREE.QuaternionKeyframeTrack(`${boneName}.quaternion`, times, values);
}

function buildProceduralCombatClips(): THREE.AnimationClip[] {
  // 1. Idle (2.0s breathing combat stance)
  const idle = new THREE.AnimationClip('Idle', 2.0, [
    new THREE.VectorKeyframeTrack('hips.position', [0, 1.0, 2.0], [0, 0.96, 0, 0, 0.94, 0, 0, 0.96, 0]),
    eulerTrack('chest', [0, 1.0, 2.0], [[0.06, -0.2, 0], [0.09, -0.18, 0], [0.06, -0.2, 0]]),
    eulerTrack('upper_arm_r', [0, 1.0, 2.0], [[-0.45, 0, 0.22], [-0.42, 0, 0.25], [-0.45, 0, 0.22]]),
    eulerTrack('forearm_r', [0, 1.0, 2.0], [[-0.65, 0, 0], [-0.7, 0, 0], [-0.65, 0, 0]]),
    eulerTrack('upper_arm_l', [0, 1.0, 2.0], [[-0.35, 0, -0.26], [-0.32, 0, -0.28], [-0.35, 0, -0.26]]),
    eulerTrack('forearm_l', [0, 1.0, 2.0], [[-0.75, 0, 0], [-0.72, 0, 0], [-0.75, 0, 0]]),
    eulerTrack('thigh_l', [0, 2.0], [[-0.12, 0.1, -0.05], [-0.12, 0.1, -0.05]]),
    eulerTrack('shin_l', [0, 2.0], [[0.22, 0, 0], [0.22, 0, 0]]),
    eulerTrack('thigh_r', [0, 2.0], [[0.14, -0.1, 0.05], [0.14, -0.1, 0.05]]),
    eulerTrack('shin_r', [0, 2.0], [[0.18, 0, 0], [0.18, 0, 0]]),
  ]);

  // 2. Run (0.64s athletic sprint cycle)
  const run = new THREE.AnimationClip('Run', 0.64, [
    new THREE.VectorKeyframeTrack('hips.position', [0, 0.16, 0.32, 0.48, 0.64], [0, 0.94, 0, 0, 0.99, 0, 0, 0.94, 0, 0, 0.99, 0, 0, 0.94, 0]),
    eulerTrack('chest', [0, 0.16, 0.32, 0.48, 0.64], [[0.22, 0.16, 0], [0.24, 0, 0], [0.22, -0.16, 0], [0.24, 0, 0], [0.22, 0.16, 0]]),
    eulerTrack('thigh_l', [0, 0.16, 0.32, 0.48, 0.64], [[-0.65, 0, 0], [0, 0, 0], [0.58, 0, 0], [0, 0, 0], [-0.65, 0, 0]]),
    eulerTrack('shin_l', [0, 0.16, 0.32, 0.48, 0.64], [[0.35, 0, 0], [0.95, 0, 0], [0.2, 0, 0], [0.7, 0, 0], [0.35, 0, 0]]),
    eulerTrack('thigh_r', [0, 0.16, 0.32, 0.48, 0.64], [[0.58, 0, 0], [0, 0, 0], [-0.65, 0, 0], [0, 0, 0], [0.58, 0, 0]]),
    eulerTrack('shin_r', [0, 0.16, 0.32, 0.48, 0.64], [[0.2, 0, 0], [0.7, 0, 0], [0.35, 0, 0], [0.95, 0, 0], [0.2, 0, 0]]),
    eulerTrack('upper_arm_l', [0, 0.32, 0.64], [[0.55, 0, -0.2], [-0.65, 0, -0.2], [0.55, 0, -0.2]]),
    eulerTrack('forearm_l', [0, 0.64], [[-0.95, 0, 0], [-0.95, 0, 0]]),
    eulerTrack('upper_arm_r', [0, 0.32, 0.64], [[-0.5, 0, 0.22], [0.45, 0, 0.22], [-0.5, 0, 0.22]]),
    eulerTrack('forearm_r', [0, 0.64], [[-0.85, 0, 0], [-0.85, 0, 0]]),
  ]);

  // 3. Slash_Light_1 (0.75s wide horizontal right-to-left slash)
  const slash1 = new THREE.AnimationClip('Slash_Light_1', 0.75, [
    eulerTrack('hips', [0, 0.16, 0.36, 0.75], [[0, -0.35, 0], [0, -0.6, 0], [0, 0.55, 0], [0, -0.1, 0]]),
    eulerTrack('chest', [0, 0.16, 0.36, 0.75], [[0.1, -0.3, 0], [0.12, -0.75, 0.08], [0.22, 0.75, -0.06], [0.06, -0.2, 0]]),
    eulerTrack('upper_arm_r', [0, 0.16, 0.28, 0.42, 0.75], [
      [-0.45, 0, 0.3],
      [-0.25, -0.5, 1.35],
      [-1.15, 0.4, 0.45],
      [-0.85, 0.9, -0.35],
      [-0.45, 0, 0.22],
    ]),
    eulerTrack('forearm_r', [0, 0.16, 0.35, 0.75], [[-0.65, 0, 0], [-0.45, 0, 0], [-0.15, 0, 0], [-0.65, 0, 0]]),
    eulerTrack('hand_r', [0, 0.16, 0.35, 0.75], [[0, 0, 0], [0, 0, -0.3], [0.25, 0.3, 0.2], [0, 0, 0]]),
    eulerTrack('upper_arm_l', [0, 0.2, 0.4, 0.75], [[-0.35, 0, -0.26], [-0.5, 0.2, -0.45], [0.25, -0.2, -0.4], [-0.35, 0, -0.26]]),
  ]);

  // 4. Slash_Light_2 (0.72s reverse diagonal upward cleave)
  const slash2 = new THREE.AnimationClip('Slash_Light_2', 0.72, [
    eulerTrack('hips', [0, 0.14, 0.36, 0.72], [[0, 0.45, 0], [0, 0.65, 0], [0, -0.5, 0], [0, 0, 0]]),
    eulerTrack('chest', [0, 0.14, 0.36, 0.72], [[0.18, 0.6, 0], [0.24, 0.75, -0.1], [-0.08, -0.65, 0.1], [0.06, -0.2, 0]]),
    eulerTrack('upper_arm_r', [0, 0.14, 0.3, 0.44, 0.72], [
      [-0.85, 0.85, -0.3],
      [-0.4, 0.95, -0.5],
      [-1.3, 0.1, 0.45],
      [-1.65, -0.4, 1.05],
      [-0.45, 0, 0.22],
    ]),
    eulerTrack('forearm_r', [0, 0.14, 0.35, 0.72], [[-0.35, 0, 0], [-0.5, 0, 0], [-0.15, 0, 0], [-0.65, 0, 0]]),
    eulerTrack('hand_r', [0, 0.2, 0.4, 0.72], [[0, 0, 0], [0.2, 0, 0.25], [-0.25, 0, -0.2], [0, 0, 0]]),
  ]);

  // 5. Heavy_Cleave (1.05s overhead slam with big anticipation & follow-through)
  const heavy = new THREE.AnimationClip('Heavy_Cleave', 1.05, [
    new THREE.VectorKeyframeTrack('hips.position', [0, 0.32, 0.56, 1.05], [0, 0.96, 0, 0, 1.02, -0.06, 0, 0.84, 0.12, 0, 0.96, 0]),
    eulerTrack('chest', [0, 0.32, 0.56, 1.05], [[0.06, -0.1, 0], [-0.38, -0.15, 0], [0.55, 0.2, 0], [0.06, -0.2, 0]]),
    eulerTrack('upper_arm_r', [0, 0.32, 0.5, 0.66, 1.05], [
      [-0.45, 0, 0.22],
      [-2.65, 0, 0.25],
      [-1.55, 0, 0.15],
      [-0.25, 0.15, 0.1],
      [-0.45, 0, 0.22],
    ]),
    eulerTrack('forearm_r', [0, 0.32, 0.52, 1.05], [[-0.65, 0, 0], [-0.9, 0, 0], [-0.12, 0, 0], [-0.65, 0, 0]]),
    eulerTrack('upper_arm_l', [0, 0.32, 0.54, 1.05], [[-0.35, 0, -0.26], [-2.4, -0.25, -0.2], [-0.45, -0.35, -0.2], [-0.35, 0, -0.26]]),
    eulerTrack('thigh_l', [0, 0.32, 0.56, 1.05], [[-0.12, 0, 0], [0.1, 0, 0], [-0.55, 0, 0], [-0.12, 0, 0]]),
    eulerTrack('shin_l', [0, 0.32, 0.56, 1.05], [[0.22, 0, 0], [0.15, 0, 0], [0.7, 0, 0], [0.22, 0, 0]]),
  ]);

  // 6. Dash_Step_RM (0.42s root-motion forward surge)
  const dash = new THREE.AnimationClip('Dash_Step_RM', 0.42, [
    new THREE.VectorKeyframeTrack('root.position', [0, 0.12, 0.32, 0.42], [0, 0, 0, 0, 0, 1.1, 0, 0, 2.35, 0, 0, 2.6]),
    eulerTrack('chest', [0, 0.18, 0.42], [[0.15, 0, 0], [0.48, 0, 0], [0.1, 0, 0]]),
    eulerTrack('upper_arm_r', [0, 0.18, 0.42], [[-0.45, 0, 0.22], [0.7, 0, 0.35], [-0.45, 0, 0.22]]),
    eulerTrack('upper_arm_l', [0, 0.18, 0.42], [[-0.35, 0, -0.26], [0.65, 0, -0.35], [-0.35, 0, -0.26]]),
  ]);

  return [idle, run, slash1, slash2, heavy, dash];
}

export interface PropCatalogItem {
  id: PropWeaponId;
  label: string;
  createMesh: () => THREE.Group;
}

/**
 * PropCatalog matching Mesh2Motion's props architecture:
 * every weapon group is tagged `userData.is_mesh2motion_prop = true` so
 * Skeleton-Only GLB export automatically strips it while keeping socket_*.
 */
export const PROP_CATALOG: PropCatalogItem[] = [
  {
    id: 'none',
    label: 'Tay không (No Weapon)',
    createMesh: () => new THREE.Group(),
  },
  {
    id: 'longsword',
    label: 'Trường Kiếm (Longsword)',
    createMesh: () => buildLongswordProp(),
  },
  {
    id: 'battle_axe',
    label: 'Rìu Chiến (Battle Axe)',
    createMesh: () => buildBattleAxeProp(),
  },
  {
    id: 'halberd',
    label: 'Trường Kích (Halberd)',
    createMesh: () => buildHalberdProp(),
  },
  {
    id: 'dagger',
    label: 'Dao Găm (Combat Dagger)',
    createMesh: () => buildDaggerProp(),
  },
];

function tagPropGroup(group: THREE.Group, name: string): THREE.Group {
  group.name = name;
  group.userData.is_mesh2motion_prop = true;
  group.traverse((obj) => {
    obj.userData.is_mesh2motion_prop = true;
    if ((obj as THREE.Mesh).isMesh) {
      obj.castShadow = true;
      obj.receiveShadow = true;
    }
  });
  return group;
}

function buildLongswordProp(): THREE.Group {
  const g = new THREE.Group();
  const steel = new THREE.MeshStandardMaterial({ color: 0xd0d7e2, metalness: 0.92, roughness: 0.16 });
  const gripMat = new THREE.MeshStandardMaterial({ color: 0x3a241b, metalness: 0.1, roughness: 0.85 });
  const guardMat = new THREE.MeshStandardMaterial({ color: 0xd99b26, metalness: 0.88, roughness: 0.24 });

  // Grip along +Y (or +Z when rotated into hand forward)
  const pommel = new THREE.Mesh(new THREE.SphereGeometry(0.032, 10, 8), guardMat);
  pommel.position.set(0, -0.14, 0);
  const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.022, 0.22, 10), gripMat);
  grip.position.set(0, -0.02, 0);
  const guard = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.032, 0.048), guardMat);
  guard.position.set(0, 0.1, 0);

  // Tapered blade via ExtrudeGeometry
  const shape = new THREE.Shape();
  shape.moveTo(-0.032, 0);
  shape.lineTo(0.032, 0);
  shape.lineTo(0.022, 0.78);
  shape.lineTo(0, 0.94);
  shape.lineTo(-0.022, 0.78);
  shape.closePath();

  const bladeGeo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.014,
    bevelEnabled: true,
    bevelThickness: 0.004,
    bevelSize: 0.004,
    bevelSegments: 2,
  });
  bladeGeo.translate(0, 0.115, -0.007);
  const blade = new THREE.Mesh(bladeGeo, steel);

  const fuller = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.65, 0.026), guardMat);
  fuller.position.set(0, 0.48, 0);

  g.add(pommel, grip, guard, blade, fuller);
  // Orient weapon so blade extends forward (+Z / +Y relative to hand)
  g.rotation.set(Math.PI / 2, 0, 0);
  return tagPropGroup(g, 'Prop_Longsword');
}

function buildBattleAxeProp(): THREE.Group {
  const g = new THREE.Group();
  const haftMat = new THREE.MeshStandardMaterial({ color: 0x4b3322, metalness: 0.12, roughness: 0.78 });
  const bladeMat = new THREE.MeshStandardMaterial({ color: 0x9aa4b2, metalness: 0.9, roughness: 0.22 });
  const brassMat = new THREE.MeshStandardMaterial({ color: 0xc58f2b, metalness: 0.88, roughness: 0.28 });

  const haft = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.024, 1.05, 10), haftMat);
  haft.position.set(0, 0.38, 0);
  const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.036, 0.12, 10), brassMat);
  collar.position.set(0, 0.72, 0);

  const axeShape = new THREE.Shape();
  axeShape.moveTo(0, -0.08);
  axeShape.lineTo(0.24, -0.18);
  axeShape.quadraticCurveTo(0.29, 0, 0.24, 0.18);
  axeShape.lineTo(0, 0.08);
  axeShape.closePath();

  const headGeo = new THREE.ExtrudeGeometry(axeShape, {
    depth: 0.026,
    bevelEnabled: true,
    bevelThickness: 0.006,
    bevelSize: 0.006,
    bevelSegments: 2,
  });
  headGeo.translate(0, 0.74, -0.013);
  const head = new THREE.Mesh(headGeo, bladeMat);

  const headMirror = head.clone();
  headMirror.scale.x = -1;

  g.add(haft, collar, head, headMirror);
  g.rotation.set(Math.PI / 2, 0, 0);
  return tagPropGroup(g, 'Prop_BattleAxe');
}

function buildHalberdProp(): THREE.Group {
  const g = new THREE.Group();
  const poleMat = new THREE.MeshStandardMaterial({ color: 0x33261d, metalness: 0.15, roughness: 0.76 });
  const steelMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.92, roughness: 0.18 });
  const goldMat = new THREE.MeshStandardMaterial({ color: 0xd49b35, metalness: 0.88, roughness: 0.25 });

  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.022, 1.65, 10), poleMat);
  pole.position.set(0, 0.55, 0);
  const ferrule = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 0.1, 10), goldMat);
  ferrule.position.set(0, 1.25, 0);
  const spearTip = new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.32, 4), steelMat);
  spearTip.position.set(0, 1.46, 0);
  const sideBlade = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.22, 0.02), steelMat);
  sideBlade.position.set(0.09, 1.24, 0);

  g.add(pole, ferrule, spearTip, sideBlade);
  g.rotation.set(Math.PI / 2, 0, 0);
  return tagPropGroup(g, 'Prop_Halberd');
}

function buildDaggerProp(): THREE.Group {
  const g = new THREE.Group();
  const steelMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.94, roughness: 0.14 });
  const gripMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.2, roughness: 0.75 });
  const guardMat = new THREE.MeshStandardMaterial({ color: 0x64748b, metalness: 0.85, roughness: 0.3 });

  const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.02, 0.16, 8), gripMat);
  const guard = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.024, 0.034), guardMat);
  guard.position.set(0, 0.09, 0);
  const blade = new THREE.Mesh(new THREE.ConeGeometry(0.032, 0.38, 4), steelMat);
  blade.position.set(0, 0.29, 0);

  g.add(grip, guard, blade);
  g.rotation.set(Math.PI / 2, 0, 0);
  return tagPropGroup(g, 'Prop_Dagger');
}

/**
 * Default Combat Moves matching the built-in procedural clips.
 */
export function createDefaultCombatMoves(boneNaming: 'default' | 'mixamo'): CombatMoveDef[] {
  const handExport = boneNaming === 'mixamo' ? 'mixamorigRightHand' : 'hand_r';
  return [
    {
      id: 'move_light_1',
      name: 'Chém Ngang 1',
      animationName: 'Slash_Light_1',
      input: 'light',
      startupEnd: 0.18,
      activeEnd: 0.44,
      cancelStart: 0.36,
      nextComboMoveId: 'move_light_2',
      mirrorOf: null,
      lungeDistance: 0.45,
      hitboxes: [
        {
          id: 'hb_light_1',
          socket: 'socket_weapon_tip',
          bone: 'hand_r',
          boneExport: handExport,
          shape: 'capsule',
          offset: [0, 0, -0.25],
          radius: 0.24,
          length: 0.85,
          startTime: 0.18,
          endTime: 0.44,
          damage: 24,
          knockback: 1.8,
          hitStopMs: 55,
        },
      ],
    },
    {
      id: 'move_light_2',
      name: 'Chém Ngược 2',
      animationName: 'Slash_Light_2',
      input: 'light',
      startupEnd: 0.16,
      activeEnd: 0.44,
      cancelStart: 0.36,
      nextComboMoveId: null,
      mirrorOf: null,
      lungeDistance: 0.55,
      hitboxes: [
        {
          id: 'hb_light_2',
          socket: 'socket_weapon_tip',
          bone: 'hand_r',
          boneExport: handExport,
          shape: 'capsule',
          offset: [0, 0, -0.25],
          radius: 0.26,
          length: 0.9,
          startTime: 0.16,
          endTime: 0.44,
          damage: 32,
          knockback: 2.6,
          hitStopMs: 70,
        },
      ],
    },
    {
      id: 'move_heavy_1',
      name: 'Bổ Trọng Kích',
      animationName: 'Heavy_Cleave',
      input: 'heavy',
      startupEnd: 0.34,
      activeEnd: 0.68,
      cancelStart: 0.72,
      nextComboMoveId: null,
      mirrorOf: null,
      lungeDistance: 0.8,
      hitboxes: [
        {
          id: 'hb_heavy_1',
          socket: 'socket_weapon_tip',
          bone: 'hand_r',
          boneExport: handExport,
          shape: 'capsule',
          offset: [0, 0, -0.2],
          radius: 0.36,
          length: 1.05,
          startTime: 0.34,
          endTime: 0.68,
          damage: 58,
          knockback: 4.5,
          hitStopMs: 110,
        },
      ],
    },
    {
      id: 'move_dash_1',
      name: 'Lướt Nhanh (Dash)',
      animationName: 'Dash_Step_RM',
      input: 'dash',
      startupEnd: 0.04,
      activeEnd: 0.28,
      cancelStart: 0.32,
      nextComboMoveId: null,
      mirrorOf: null,
      lungeDistance: 0,
      hitboxes: [],
    },
  ];
}
