import * as THREE from 'three';
import {
  DEFAULT_CAPE_PHYSICS,
  DEFAULT_HAIR_PHYSICS,
  DEFAULT_RIG_LIMITS,
  DEFAULT_TAIL_PHYSICS,
  DEFAULT_WING_PHYSICS,
  validateRig,
  type RigGroup,
} from '../RigGroups';
import { buildTemplateSkeleton, resetSkeletonToBindPose } from '../AutoRigWorkflow';

export interface ChainGroundTruth {
  anchorBoneId: string;
  laneBoneNames: string[][];
  restWorldPositions: Record<string, [number, number, number]>;
  restDirections: Record<string, [number, number, number]>;
  boneLengths: Record<string, number>;
  torsoCollider: {
    center: [number, number, number];
    radius: number;
    halfHeight: number;
  };
}

export interface AccessoryRigFixture {
  rootGroup: THREE.Group;
  skeleton: THREE.Skeleton;
  torsoMesh: THREE.SkinnedMesh;
  accessoryMeshes: THREE.SkinnedMesh[];
  capeMesh?: THREE.SkinnedMesh;
  groups: RigGroup[];
  groundTruth: ChainGroundTruth;
}

function skinMeshToBones(
  mesh: THREE.Mesh,
  rootGroup: THREE.Group,
  skeleton: THREE.Skeleton,
  allowedIndices: number[]
): THREE.SkinnedMesh {
  rootGroup.updateMatrixWorld(true);
  const rootInverse = rootGroup.matrixWorld.clone().invert();
  const bonePositions = skeleton.bones.map((b) =>
    b.getWorldPosition(new THREE.Vector3()).applyMatrix4(rootInverse)
  );
  const geo = mesh.geometry.clone();
  const rel = rootInverse.clone().multiply(mesh.matrixWorld);
  geo.applyMatrix4(rel);
  const posAttr = geo.getAttribute('position');
  const skinIndices = new Uint16Array(posAttr.count * 4);
  const skinWeights = new Float32Array(posAttr.count * 4);
  const v = new THREE.Vector3();

  for (let vi = 0; vi < posAttr.count; vi++) {
    v.fromBufferAttribute(posAttr, vi);
    const ranked = allowedIndices
      .map((bi) => ({ bi, distSq: v.distanceToSquared(bonePositions[bi]) }))
      .sort((a, b) => a.distSq - b.distSq)
      .slice(0, Math.min(4, allowedIndices.length));

    const rawWeights = ranked.map((r) => 1 / Math.pow(Math.sqrt(r.distSq) + 0.04, 3));
    const total = rawWeights.reduce((acc, val) => acc + val, 0) || 1;
    const base = vi * 4;
    for (let slot = 0; slot < 4; slot++) {
      const entry = ranked[slot];
      skinIndices[base + slot] = entry ? entry.bi : ranked[0].bi;
      skinWeights[base + slot] = entry ? rawWeights[slot] / total : 0;
    }
  }

  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));
  const skinned = new THREE.SkinnedMesh(geo, mesh.material);
  skinned.name = mesh.name;
  mesh.parent?.remove(mesh);
  rootGroup.add(skinned);
  skinned.updateMatrixWorld(true);
  skinned.bind(skeleton, skinned.matrixWorld.clone());
  return skinned;
}

function buildBaseHumanoidParts(name: string) {
  const rootGroup = new THREE.Group();
  rootGroup.name = name;
  const mat = new THREE.MeshStandardMaterial({ color: 0x3b82f6 });

  const torsoRaw = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.52, 0.24, 2, 4, 2), mat);
  torsoRaw.name = 'Torso';
  torsoRaw.position.set(0, 0.68, 0);

  const headRaw = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.34, 0.34), mat);
  headRaw.name = 'Head';
  headRaw.position.set(0, 1.15, 0);

  const armLRaw = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.44, 0.14), mat);
  armLRaw.name = 'Arm_L';
  armLRaw.position.set(0.32, 0.72, 0);

  const armRRaw = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.44, 0.14), mat);
  armRRaw.name = 'Arm_R';
  armRRaw.position.set(-0.32, 0.72, 0);

  const legLRaw = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.44, 0.16), mat);
  legLRaw.name = 'Leg_L';
  legLRaw.position.set(0.11, 0.22, 0);

  const legRRaw = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.44, 0.16), mat);
  legRRaw.name = 'Leg_R';
  legRRaw.position.set(-0.11, 0.22, 0);

  rootGroup.add(torsoRaw, headRaw, armLRaw, armRRaw, legLRaw, legRRaw);
  rootGroup.updateMatrixWorld(true);

  const bounds = new THREE.Box3().setFromObject(rootGroup);
  const targetHeight = Math.max(0.5, bounds.getSize(new THREE.Vector3()).y);
  const { skeleton, rootBone } = buildTemplateSkeleton('human', targetHeight, {
    templateId: 'humanoid',
  });
  rootGroup.add(rootBone);
  rootGroup.updateMatrixWorld(true);

  return {
    rootGroup,
    skeleton,
    mat,
    rawBodyMeshes: [torsoRaw, headRaw, armLRaw, armRRaw, legLRaw, legRRaw],
  };
}

function finalizeBodyAndSkeleton(
  rootGroup: THREE.Group,
  skeleton: THREE.Skeleton,
  rawBodyMeshes: THREE.Mesh[],
  extraBoneNames: Set<string>
): THREE.SkinnedMesh {
  rootGroup.updateMatrixWorld(true);
  skeleton.bones.forEach((b) => b.updateMatrixWorld(true));
  skeleton.calculateInverses();
  skeleton.init();

  const bodyBoneIndices: number[] = [];
  skeleton.bones.forEach((b, bi) => {
    if (bi === 0 && skeleton.bones.length > 1) return;
    if (!extraBoneNames.has(b.name)) bodyBoneIndices.push(bi);
  });

  let torsoMesh!: THREE.SkinnedMesh;
  for (const m of rawBodyMeshes) {
    const skinned = skinMeshToBones(m, rootGroup, skeleton, bodyBoneIndices);
    if (m.name === 'Torso') torsoMesh = skinned;
  }
  resetSkeletonToBindPose(rootGroup, skeleton);
  return torsoMesh;
}

function measureChainGroundTruth(
  rootGroup: THREE.Group,
  skeleton: THREE.Skeleton,
  anchorBoneId: string,
  laneBoneNames: string[][]
): ChainGroundTruth {
  rootGroup.updateMatrixWorld(true);
  const restWorldPositions: Record<string, [number, number, number]> = {};
  const restDirections: Record<string, [number, number, number]> = {};
  const boneLengths: Record<string, number> = {};

  for (const lane of laneBoneNames) {
    for (let i = 0; i < lane.length; i++) {
      const name = lane[i];
      const bone = skeleton.bones.find((b) => b.name === name)!;
      const wp = bone.getWorldPosition(new THREE.Vector3());
      restWorldPositions[name] = [wp.x, wp.y, wp.z];

      if (i + 1 < lane.length) {
        const nextBone = skeleton.bones.find((b) => b.name === lane[i + 1])!;
        const np = nextBone.getWorldPosition(new THREE.Vector3());
        const diff = np.clone().sub(wp);
        const len = diff.length();
        boneLengths[name] = len;
        const dir = len > 1e-6 ? diff.normalize() : new THREE.Vector3(0, -1, 0);
        restDirections[name] = [dir.x, dir.y, dir.z];
      } else {
        const prevName = i > 0 ? lane[i - 1] : anchorBoneId;
        const prevBone = skeleton.bones.find((b) => b.name === prevName)!;
        const pp = prevBone.getWorldPosition(new THREE.Vector3());
        const diff = wp.clone().sub(pp);
        const len = diff.length();
        boneLengths[name] = len;
        const dir = len > 1e-6 ? diff.normalize() : new THREE.Vector3(0, -1, 0);
        restDirections[name] = [dir.x, dir.y, dir.z];
      }
    }
  }

  return {
    anchorBoneId,
    laneBoneNames,
    restWorldPositions,
    restDirections,
    boneLengths,
    torsoCollider: {
      center: [0, 0.68, 0.02],
      radius: 0.20,
      halfHeight: 0.28,
    },
  };
}

function appendBoneChain(
  skeleton: THREE.Skeleton,
  anchorBone: THREE.Bone,
  names: string[],
  startWorldPos: THREE.Vector3,
  stepDeltaWorld: THREE.Vector3
): THREE.Bone[] {
  anchorBone.updateMatrixWorld(true);
  const created: THREE.Bone[] = [];
  let parent: THREE.Bone = anchorBone;
  let currentWorld = startWorldPos.clone();

  for (let i = 0; i < names.length; i++) {
    const bone = new THREE.Bone();
    bone.name = names[i];
    parent.updateMatrixWorld(true);
    const parentWorldInv = parent.matrixWorld.clone().invert();
    const localPos = currentWorld.clone().applyMatrix4(parentWorldInv);
    bone.position.copy(localPos);
    parent.add(bone);
    bone.updateMatrix();
    bone.updateMatrixWorld(true);
    skeleton.bones.push(bone);
    created.push(bone);
    parent = bone;
    currentWorld = currentWorld.clone().add(stepDeltaWorld);
  }
  return created;
}

export function makeCapeRig(options?: {
  bones?: number;
  lanes?: number;
  anchor?: string;
  name?: string;
}): AccessoryRigFixture {
  const bonesPerLane = Math.max(2, options?.bones ?? 6);
  const laneCount = Math.max(1, options?.lanes ?? 3);
  const anchorName = options?.anchor ?? 'chest';
  const name = options?.name ?? `Cape_${bonesPerLane}x${laneCount}_Hero`;

  const { rootGroup, skeleton, mat, rawBodyMeshes } = buildBaseHumanoidParts(name);
  const anchorBone = skeleton.bones.find((b) => b.name === anchorName);
  if (!anchorBone) {
    throw new Error(`Anchor bone "${anchorName}" not found in humanoid skeleton.`);
  }

  const laneLabels =
    laneCount === 1
      ? ['']
      : laneCount === 3
        ? ['l', 'c', 'r']
        : Array.from({ length: laneCount }, (_, idx) => `lane${idx + 1}`);

  const totalHeight = 0.72;
  const stepY = -totalHeight / bonesPerLane;
  const laneBoneNames: string[][] = [];
  const extraBoneSet = new Set<string>();

  for (let li = 0; li < laneCount; li++) {
    const t = laneCount === 1 ? 0 : (li / (laneCount - 1)) * 2 - 1;
    const xOffset = t * 0.17;
    const label = laneLabels[li];
    const names = Array.from({ length: bonesPerLane }, (_, bi) => {
      const num = String(bi + 1).padStart(2, '0');
      return label ? `cape_${label}_${num}` : `cape_${num}`;
    });
    const startWorld = new THREE.Vector3(xOffset, 0.90, -0.17);
    const stepDelta = new THREE.Vector3(t * 0.008, stepY, -0.008);
    appendBoneChain(skeleton, anchorBone, names, startWorld, stepDelta);
    laneBoneNames.push(names);
    names.forEach((n) => extraBoneSet.add(n));
  }

  const torsoMesh = finalizeBodyAndSkeleton(rootGroup, skeleton, rawBodyMeshes, extraBoneSet);

  const capeRaw = new THREE.Mesh(
    new THREE.PlaneGeometry(0.46, 0.76, Math.max(6, laneCount * 4), Math.max(12, bonesPerLane * 3)),
    mat
  );
  capeRaw.name = 'Hero_Cape';
  capeRaw.position.set(0, 0.54, -0.18);
  rootGroup.add(capeRaw);

  const capeCandidateIndices = skeleton.bones
    .map((b, bi) => ({ b, bi }))
    .filter(({ b }) => extraBoneSet.has(b.name) || b.name === anchorName || b.name === 'neck')
    .map(({ bi }) => bi);
  const capeMesh = skinMeshToBones(capeRaw, rootGroup, skeleton, capeCandidateIndices);

  const allMemberBoneIds = laneBoneNames.flat();
  const group: RigGroup = {
    id: 'grp_cape',
    name: 'Áo choàng',
    aliases: ['ao choang', 'cape', 'cloak', 'mantle'],
    kind: laneCount > 1 ? 'lanes' : 'chain',
    side: 'center',
    boneIds: allMemberBoneIds,
    lanes: laneCount > 1 ? laneBoneNames : undefined,
    anchorBoneId: anchorName,
    physics: { ...DEFAULT_CAPE_PHYSICS },
    limits: { ...DEFAULT_RIG_LIMITS },
    tags: ['cloth', 'accessory'],
  };

  const check = validateRig(skeleton.bones, [group]);
  if (!check.valid) {
    throw new Error(`Invalid makeCapeRig fixture: ${check.errors.join(' ')}`);
  }

  return {
    rootGroup,
    skeleton,
    torsoMesh,
    accessoryMeshes: [capeMesh],
    capeMesh,
    groups: [group],
    groundTruth: measureChainGroundTruth(rootGroup, skeleton, anchorName, laneBoneNames),
  };
}

export function makeTailRig(bonesCount = 8): AccessoryRigFixture {
  const { rootGroup, skeleton, mat, rawBodyMeshes } = buildBaseHumanoidParts('Tail_8_Hero');
  const hipsBone = skeleton.bones.find((b) => b.name === 'hips')!;
  const names = Array.from({ length: bonesCount }, (_, i) => `tail_${String(i + 1).padStart(2, '0')}`);
  appendBoneChain(
    skeleton,
    hipsBone,
    names,
    new THREE.Vector3(0, 0.58, -0.14),
    new THREE.Vector3(0, -0.02, -0.09)
  );
  const extraSet = new Set(names);
  const torsoMesh = finalizeBodyAndSkeleton(rootGroup, skeleton, rawBodyMeshes, extraSet);

  const tailRaw = new THREE.Mesh(
    new THREE.CylinderGeometry(0.035, 0.055, bonesCount * 0.09, 8, Math.max(8, bonesCount * 2)),
    mat
  );
  tailRaw.name = 'Tail_Mesh';
  tailRaw.rotation.x = Math.PI / 2;
  tailRaw.position.set(0, 0.52, -0.14 - bonesCount * 0.045);
  rootGroup.add(tailRaw);

  const candidates = skeleton.bones
    .map((b, bi) => ({ b, bi }))
    .filter(({ b }) => extraSet.has(b.name) || b.name === 'hips')
    .map(({ bi }) => bi);
  const tailMesh = skinMeshToBones(tailRaw, rootGroup, skeleton, candidates);

  const group: RigGroup = {
    id: 'grp_tail',
    name: 'Đuôi',
    aliases: ['duoi', 'tail'],
    kind: 'chain',
    side: 'center',
    boneIds: names,
    anchorBoneId: 'hips',
    physics: { ...DEFAULT_TAIL_PHYSICS },
    limits: { ...DEFAULT_RIG_LIMITS },
    tags: ['tail'],
  };

  return {
    rootGroup,
    skeleton,
    torsoMesh,
    accessoryMeshes: [tailMesh],
    groups: [group],
    groundTruth: measureChainGroundTruth(rootGroup, skeleton, 'hips', [names]),
  };
}

export function makeTwinHairRig(bonesPerSide = 5): AccessoryRigFixture {
  const { rootGroup, skeleton, mat, rawBodyMeshes } = buildBaseHumanoidParts('TwinHair_2x5_Hero');
  const headBone = skeleton.bones.find((b) => b.name === 'head')!;
  const leftNames = Array.from({ length: bonesPerSide }, (_, i) => `hair_l_${String(i + 1).padStart(2, '0')}`);
  const rightNames = Array.from({ length: bonesPerSide }, (_, i) => `hair_r_${String(i + 1).padStart(2, '0')}`);

  appendBoneChain(
    skeleton,
    headBone,
    leftNames,
    new THREE.Vector3(0.18, 1.18, -0.06),
    new THREE.Vector3(0.015, -0.10, -0.01)
  );
  appendBoneChain(
    skeleton,
    headBone,
    rightNames,
    new THREE.Vector3(-0.18, 1.18, -0.06),
    new THREE.Vector3(-0.015, -0.10, -0.01)
  );

  const extraSet = new Set([...leftNames, ...rightNames]);
  const torsoMesh = finalizeBodyAndSkeleton(rootGroup, skeleton, rawBodyMeshes, extraSet);

  const hairLRaw = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.02, 0.50, 8, 10), mat);
  hairLRaw.name = 'Hair_Twin_L';
  hairLRaw.position.set(0.21, 0.95, -0.08);
  const hairRRaw = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.02, 0.50, 8, 10), mat);
  hairRRaw.name = 'Hair_Twin_R';
  hairRRaw.position.set(-0.21, 0.95, -0.08);
  rootGroup.add(hairLRaw, hairRRaw);

  const leftCandidates = skeleton.bones
    .map((b, bi) => ({ b, bi }))
    .filter(({ b }) => leftNames.includes(b.name) || b.name === 'head')
    .map(({ bi }) => bi);
  const rightCandidates = skeleton.bones
    .map((b, bi) => ({ b, bi }))
    .filter(({ b }) => rightNames.includes(b.name) || b.name === 'head')
    .map(({ bi }) => bi);

  const leftMesh = skinMeshToBones(hairLRaw, rootGroup, skeleton, leftCandidates);
  const rightMesh = skinMeshToBones(hairRRaw, rootGroup, skeleton, rightCandidates);

  const groups: RigGroup[] = [
    {
      id: 'grp_hair_l',
      name: 'Tóc trái',
      aliases: ['toc trai', 'hair left', 'twintail left', 'left hair', 'toc'],
      kind: 'chain',
      side: 'left',
      boneIds: leftNames,
      anchorBoneId: 'head',
      physics: { ...DEFAULT_HAIR_PHYSICS },
      limits: { ...DEFAULT_RIG_LIMITS },
      tags: ['hair'],
    },
    {
      id: 'grp_hair_r',
      name: 'Tóc phải',
      aliases: ['toc phai', 'hair right', 'twintail right', 'right hair', 'toc'],
      kind: 'chain',
      side: 'right',
      boneIds: rightNames,
      anchorBoneId: 'head',
      physics: { ...DEFAULT_HAIR_PHYSICS },
      limits: { ...DEFAULT_RIG_LIMITS },
      tags: ['hair'],
    },
  ];

  return {
    rootGroup,
    skeleton,
    torsoMesh,
    accessoryMeshes: [leftMesh, rightMesh],
    groups,
    groundTruth: measureChainGroundTruth(rootGroup, skeleton, 'head', [leftNames, rightNames]),
  };
}

export function makeWingRig(bonesPerWing = 3): AccessoryRigFixture {
  const { rootGroup, skeleton, mat, rawBodyMeshes } = buildBaseHumanoidParts('Wing_2x3_Hero');
  const chestBone = skeleton.bones.find((b) => b.name === 'chest')!;
  const leftNames = Array.from({ length: bonesPerWing }, (_, i) => `wing_l_${String(i + 1).padStart(2, '0')}`);
  const rightNames = Array.from({ length: bonesPerWing }, (_, i) => `wing_r_${String(i + 1).padStart(2, '0')}`);

  appendBoneChain(
    skeleton,
    chestBone,
    leftNames,
    new THREE.Vector3(0.14, 0.86, -0.14),
    new THREE.Vector3(0.20, 0.07, -0.05)
  );
  appendBoneChain(
    skeleton,
    chestBone,
    rightNames,
    new THREE.Vector3(-0.14, 0.86, -0.14),
    new THREE.Vector3(-0.20, 0.07, -0.05)
  );

  const extraSet = new Set([...leftNames, ...rightNames]);
  const torsoMesh = finalizeBodyAndSkeleton(rootGroup, skeleton, rawBodyMeshes, extraSet);

  const wingLRaw = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.35, 0.04, 6, 4, 1), mat);
  wingLRaw.name = 'Wing_L';
  wingLRaw.position.set(0.38, 0.94, -0.20);
  const wingRRaw = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.35, 0.04, 6, 4, 1), mat);
  wingRRaw.name = 'Wing_R';
  wingRRaw.position.set(-0.38, 0.94, -0.20);
  rootGroup.add(wingLRaw, wingRRaw);

  const leftCandidates = skeleton.bones
    .map((b, bi) => ({ b, bi }))
    .filter(({ b }) => leftNames.includes(b.name) || b.name === 'chest')
    .map(({ bi }) => bi);
  const rightCandidates = skeleton.bones
    .map((b, bi) => ({ b, bi }))
    .filter(({ b }) => rightNames.includes(b.name) || b.name === 'chest')
    .map(({ bi }) => bi);

  const wingLMesh = skinMeshToBones(wingLRaw, rootGroup, skeleton, leftCandidates);
  const wingRMesh = skinMeshToBones(wingRRaw, rootGroup, skeleton, rightCandidates);

  const groups: RigGroup[] = [
    {
      id: 'grp_wing_l',
      name: 'Cánh trái',
      aliases: ['canh trai', 'wing left', 'left wing', 'canh'],
      kind: 'limb',
      side: 'left',
      boneIds: leftNames,
      anchorBoneId: 'chest',
      physics: { ...DEFAULT_WING_PHYSICS },
      limits: { maxSwingDeg: 65, maxTwistDeg: 30 },
      tags: ['wing'],
    },
    {
      id: 'grp_wing_r',
      name: 'Cánh phải',
      aliases: ['canh phai', 'wing right', 'right wing', 'canh'],
      kind: 'limb',
      side: 'right',
      boneIds: rightNames,
      anchorBoneId: 'chest',
      physics: { ...DEFAULT_WING_PHYSICS },
      limits: { maxSwingDeg: 65, maxTwistDeg: 30 },
      tags: ['wing'],
    },
  ];

  return {
    rootGroup,
    skeleton,
    torsoMesh,
    accessoryMeshes: [wingLMesh, wingRMesh],
    groups,
    groundTruth: measureChainGroundTruth(rootGroup, skeleton, 'chest', [leftNames, rightNames]),
  };
}

export function makeAmbiguousTailPonytailRig(): AccessoryRigFixture {
  const { rootGroup, skeleton, mat, rawBodyMeshes } = buildBaseHumanoidParts('Ambiguous_Tail_Ponytail');
  const hipsBone = skeleton.bones.find((b) => b.name === 'hips')!;
  const headBone = skeleton.bones.find((b) => b.name === 'head')!;

  const tailNames = ['tail_01', 'tail_02', 'tail_03', 'tail_04', 'tail_05'];
  const ponytailNames = ['ponytail_01', 'ponytail_02', 'ponytail_03', 'ponytail_04', 'ponytail_05'];

  appendBoneChain(
    skeleton,
    hipsBone,
    tailNames,
    new THREE.Vector3(0, 0.58, -0.14),
    new THREE.Vector3(0, -0.02, -0.09)
  );
  appendBoneChain(
    skeleton,
    headBone,
    ponytailNames,
    new THREE.Vector3(0, 1.24, -0.16),
    new THREE.Vector3(0, -0.11, -0.03)
  );

  const extraSet = new Set([...tailNames, ...ponytailNames]);
  const torsoMesh = finalizeBodyAndSkeleton(rootGroup, skeleton, rawBodyMeshes, extraSet);

  const tailRaw = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.05, 0.45, 8, 8), mat);
  tailRaw.name = 'Tail_Mesh';
  tailRaw.position.set(0, 0.54, -0.32);

  const hairRaw = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.02, 0.45, 8, 8), mat);
  hairRaw.name = 'Ponytail_Mesh';
  hairRaw.position.set(0, 1.02, -0.22);

  rootGroup.add(tailRaw, hairRaw);

  const tailCandidates = skeleton.bones
    .map((b, bi) => ({ b, bi }))
    .filter(({ b }) => tailNames.includes(b.name) || b.name === 'hips')
    .map(({ bi }) => bi);
  const hairCandidates = skeleton.bones
    .map((b, bi) => ({ b, bi }))
    .filter(({ b }) => ponytailNames.includes(b.name) || b.name === 'head')
    .map(({ bi }) => bi);

  const tailMesh = skinMeshToBones(tailRaw, rootGroup, skeleton, tailCandidates);
  const hairMesh = skinMeshToBones(hairRaw, rootGroup, skeleton, hairCandidates);

  const groups: RigGroup[] = [
    {
      id: 'grp_tail',
      name: 'Đuôi',
      aliases: ['duoi', 'tail', 'animal tail'],
      kind: 'chain',
      side: 'center',
      boneIds: tailNames,
      anchorBoneId: 'hips',
      physics: { ...DEFAULT_TAIL_PHYSICS },
      limits: { ...DEFAULT_RIG_LIMITS },
      tags: ['tail'],
    },
    {
      id: 'grp_ponytail',
      name: 'Đuôi tóc',
      aliases: ['duoi toc', 'ponytail', 'toc duoi ngua', 'toc', 'hair tail'],
      kind: 'chain',
      side: 'center',
      boneIds: ponytailNames,
      anchorBoneId: 'head',
      physics: { ...DEFAULT_HAIR_PHYSICS },
      limits: { ...DEFAULT_RIG_LIMITS },
      tags: ['hair'],
    },
  ];

  return {
    rootGroup,
    skeleton,
    torsoMesh,
    accessoryMeshes: [tailMesh, hairMesh],
    groups,
    groundTruth: measureChainGroundTruth(rootGroup, skeleton, 'hips', [tailNames, ponytailNames]),
  };
}
