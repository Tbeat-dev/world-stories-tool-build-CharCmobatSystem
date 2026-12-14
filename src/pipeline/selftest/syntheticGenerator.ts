import * as THREE from 'three';

export type SelfTestModelId =
  | 'humanoid_T'
  | 'humanoid_A'
  | 'chibi_T'
  | 'chibi_sword'
  | 'z_up_cm'
  | 'rotated_offset'
  | 'arms_down'
  | 'prerigged'
  | 'broken'
  | 'perf_50k';

export interface GroundTruthJoints {
  hips: [number, number, number];
  chest: [number, number, number];
  head: [number, number, number];
  shoulder_l: [number, number, number];
  shoulder_r: [number, number, number];
  hand_l: [number, number, number];
  hand_r: [number, number, number];
  knee_l: [number, number, number];
  knee_r: [number, number, number];
  foot_l: [number, number, number];
  foot_r: [number, number, number];
}

export interface SyntheticTestModel {
  id: SelfTestModelId;
  label: string;
  group: THREE.Group;
  truthJointsMeters: GroundTruthJoints;
  /** World-space unit vector in the raw group that points toward the character's true front */
  rawForward: THREE.Vector3;
  /** World-space unit vector in the raw group that points toward the character's true up */
  rawUp: THREE.Vector3;
  expectedProportion: 'realistic' | 'chibi' | 'stocky';
  expectedPose: 'T' | 'A' | 'arms_down' | 'other';
  expectHadSkeleton: boolean;
  expectBrokenIssue: boolean;
  baselineRadiusCompareId?: SelfTestModelId;
  triangleTarget?: number;
}

function addPart(
  parent: THREE.Object3D,
  name: string,
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  pos: [number, number, number],
  rot?: [number, number, number],
  scale?: [number, number, number]
): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat);
  m.name = name;
  m.position.set(pos[0], pos[1], pos[2]);
  if (rot) m.rotation.set(rot[0], rot[1], rot[2]);
  if (scale) m.scale.set(scale[0], scale[1], scale[2]);
  parent.add(m);
  return m;
}

function buildHumanoidBase(
  variant: 'T' | 'A' | 'chibi' | 'arms_down',
  withSword = false,
  hiRes = false
): { group: THREE.Group; truth: GroundTruthJoints; materials: THREE.Material[] } {
  const group = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color: 0x64748b });
  const seg = hiRes ? 48 : 12;
  const ring = hiRes ? 28 : 8;

  if (variant === 'chibi') {
    // 1.2m tall stylized chibi: head ratio ~0.40 (y: 0.72..1.20), torso 0.34..0.72, legs 0.00..0.34
    const h = 1.2;
    // Legs
    addPart(group, 'leg_l', new THREE.CapsuleGeometry(0.06, 0.16, 4, seg), mat, [0.09, 0.19, -0.01]);
    addPart(group, 'leg_r', new THREE.CapsuleGeometry(0.06, 0.16, 4, seg), mat, [-0.09, 0.19, -0.01]);
    // Forward-pointing feet at y=0..0.06
    addPart(group, 'foot_l', new THREE.BoxGeometry(0.09, 0.06, 0.17), mat, [0.09, 0.03, 0.04]);
    addPart(group, 'foot_r', new THREE.BoxGeometry(0.09, 0.06, 0.17), mat, [-0.09, 0.03, 0.04]);
    // Torso
    addPart(group, 'torso', new THREE.CapsuleGeometry(0.16, 0.24, 6, seg), mat, [0, 0.50, 0]);
    // Neck
    addPart(group, 'neck', new THREE.CylinderGeometry(0.06, 0.07, 0.08, seg), mat, [0, 0.70, 0]);
    // Big Chibi Head (top at 1.20 -> head spans 0.72..1.20 = 40% height!)
    addPart(group, 'head', new THREE.SphereGeometry(0.24, seg, ring), mat, [0, 0.96, 0]);
    // Nose/visor cue on +Z
    addPart(group, 'visor', new THREE.BoxGeometry(0.18, 0.06, 0.08), mat, [0, 0.97, 0.21]);
    // Wide T-pose arms at shoulder y=0.61
    addPart(group, 'arm_l', new THREE.CapsuleGeometry(0.048, 0.24, 4, seg), mat, [0.30, 0.61, 0], [0, 0, Math.PI / 2]);
    addPart(group, 'arm_r', new THREE.CapsuleGeometry(0.048, 0.24, 4, seg), mat, [-0.30, 0.61, 0], [0, 0, Math.PI / 2]);

    if (withSword) {
      // Detached RigidPart sword positioned near the right hand (-X), plus long blade
      const sword = new THREE.Group();
      sword.name = 'Rigid_Sword';
      addPart(sword, 'sword_hilt', new THREE.CylinderGeometry(0.018, 0.018, 0.16, 8), mat, [-0.52, 0.61, 0.06]);
      addPart(sword, 'sword_guard', new THREE.BoxGeometry(0.11, 0.025, 0.04), mat, [-0.52, 0.68, 0.06]);
      addPart(sword, 'sword_blade', new THREE.BoxGeometry(0.035, 0.88, 0.016), mat, [-0.52, 1.13, 0.06]);
      group.add(sword);
    }

    const s = 1.8 / h;
    return {
      group,
      materials: [mat],
      truth: {
        hips: [0, 0.34 * s, 0],
        chest: [0, 0.56 * s, 0],
        head: [0, 0.96 * s, 0],
        shoulder_l: [0.16 * s, 0.61 * s, 0],
        shoulder_r: [-0.16 * s, 0.61 * s, 0],
        hand_l: [0.44 * s, 0.61 * s, 0],
        hand_r: [-0.44 * s, 0.61 * s, 0],
        knee_l: [0.09 * s, 0.18 * s, 0],
        knee_r: [-0.09 * s, 0.18 * s, 0],
        foot_l: [0.09 * s, 0.03 * s, 0.04 * s],
        foot_r: [-0.09 * s, 0.03 * s, 0.04 * s],
      },
    };
  }

  // Realistic 1.80m humanoid: legs 0..0.88, pelvis/torso 0.88..1.44, neck 1.44..1.52, head 1.52..1.80 (head ratio ~0.155)
  // For hiRes ~50k tris, distribute high segment counts across capsules/spheres
  const limbSeg = hiRes ? 52 : 12;
  const limbRing = hiRes ? 30 : 6;
  const torsoSeg = hiRes ? 64 : 14;
  const torsoRing = hiRes ? 40 : 8;
  const headSeg = hiRes ? 56 : 14;
  const headRing = hiRes ? 36 : 10;

  // Feet (distinct forward toe protrusion in +Z at y=0..0.07)
  addPart(group, 'foot_l', new THREE.BoxGeometry(0.095, 0.07, 0.23), mat, [0.10, 0.035, 0.06]);
  addPart(group, 'foot_r', new THREE.BoxGeometry(0.095, 0.07, 0.23), mat, [-0.10, 0.035, 0.06]);
  // Shins (slightly behind foot center so feetCentroid - shinCentroid > +0.06m)
  addPart(group, 'shin_l', new THREE.CapsuleGeometry(0.055, 0.34, limbRing, limbSeg), mat, [0.10, 0.26, -0.02]);
  addPart(group, 'shin_r', new THREE.CapsuleGeometry(0.055, 0.34, limbRing, limbSeg), mat, [-0.10, 0.26, -0.02]);
  // Thighs
  addPart(group, 'thigh_l', new THREE.CapsuleGeometry(0.072, 0.36, limbRing, limbSeg), mat, [0.10, 0.67, -0.01]);
  addPart(group, 'thigh_r', new THREE.CapsuleGeometry(0.072, 0.36, limbRing, limbSeg), mat, [-0.10, 0.67, -0.01]);
  // Hips / Pelvis
  addPart(group, 'hips', new THREE.CapsuleGeometry(0.145, 0.12, torsoRing, torsoSeg), mat, [0, 0.92, 0]);
  // Torso / Chest
  addPart(group, 'torso', new THREE.CapsuleGeometry(0.155, 0.36, torsoRing, torsoSeg), mat, [0, 1.21, 0]);
  // Subtle chest sternum bulge on +Z
  addPart(group, 'chest_front', new THREE.SphereGeometry(0.105, headSeg, headRing), mat, [0, 1.31, 0.085]);
  // Neck
  addPart(group, 'neck', new THREE.CylinderGeometry(0.055, 0.065, 0.10, torsoSeg), mat, [0, 1.50, 0]);
  // Head (crown reaches 1.80)
  addPart(group, 'head', new THREE.SphereGeometry(0.125, headSeg, headRing), mat, [0, 1.675, 0.005]);
  // Nose on +Z
  addPart(group, 'nose', new THREE.BoxGeometry(0.03, 0.04, 0.05), mat, [0, 1.66, 0.13]);

  if (variant === 'T') {
    addPart(group, 'arm_l', new THREE.CapsuleGeometry(0.046, 0.50, limbRing, limbSeg), mat, [0.42, 1.38, 0], [0, 0, Math.PI / 2]);
    addPart(group, 'arm_r', new THREE.CapsuleGeometry(0.046, 0.50, limbRing, limbSeg), mat, [-0.42, 1.38, 0], [0, 0, Math.PI / 2]);
  } else if (variant === 'A') {
    const tilt = 0.68; // ~39 deg down from horizontal
    addPart(group, 'arm_l', new THREE.CapsuleGeometry(0.046, 0.50, limbRing, limbSeg), mat, [0.36, 1.22, 0], [0, 0, Math.PI / 2 - tilt]);
    addPart(group, 'arm_r', new THREE.CapsuleGeometry(0.046, 0.50, limbRing, limbSeg), mat, [-0.36, 1.22, 0], [0, 0, -(Math.PI / 2 - tilt)]);
  } else {
    // arms_down: touching/merged right beside the torso
    addPart(group, 'arm_l', new THREE.CapsuleGeometry(0.046, 0.48, limbRing, limbSeg), mat, [0.185, 1.15, 0]);
    addPart(group, 'arm_r', new THREE.CapsuleGeometry(0.046, 0.48, limbRing, limbSeg), mat, [-0.185, 1.15, 0]);
  }

  return {
    group,
    materials: [mat],
    truth: {
      hips: [0, 0.90, 0],
      chest: [0, 1.26, 0],
      head: [0, 1.675, 0],
      shoulder_l: [0.16, 1.38, 0],
      shoulder_r: [-0.16, 1.38, 0],
      hand_l: variant === 'T' ? [0.68, 1.38, 0] : variant === 'A' ? [0.56, 1.05, 0] : [0.19, 0.88, 0],
      hand_r: variant === 'T' ? [-0.68, 1.38, 0] : variant === 'A' ? [-0.56, 1.05, 0] : [-0.19, 0.88, 0],
      knee_l: [0.10, 0.48, 0],
      knee_r: [-0.10, 0.48, 0],
      foot_l: [0.10, 0.035, 0.06],
      foot_r: [-0.10, 0.035, 0.06],
    },
  };
}

function buildPreriggedModel(): { group: THREE.Group; truth: GroundTruthJoints } {
  const { group, truth, materials } = buildHumanoidBase('T');
  group.name = 'Prerigged_Mixamo_Test';

  const boneDefs: [string, string | null, [number, number, number]][] = [
    ['mixamorig:Hips', null, [0, 0.90, 0]],
    ['mixamorig:Spine', 'mixamorig:Hips', [0, 0.16, 0]],
    ['mixamorig:Spine2', 'mixamorig:Spine', [0, 0.22, 0]],
    ['mixamorig:Neck', 'mixamorig:Spine2', [0, 0.20, 0]],
    ['mixamorig:Head', 'mixamorig:Neck', [0, 0.16, 0]],
    ['mixamorig:LeftShoulder', 'mixamorig:Spine2', [0.09, 0.12, 0]],
    ['mixamorig:LeftArm', 'mixamorig:LeftShoulder', [0.10, 0, 0]],
    ['mixamorig:LeftForeArm', 'mixamorig:LeftArm', [0.24, 0, 0]],
    ['mixamorig:LeftHand', 'mixamorig:LeftForeArm', [0.22, 0, 0]],
    ['mixamorig:RightShoulder', 'mixamorig:Spine2', [-0.09, 0.12, 0]],
    ['mixamorig:RightArm', 'mixamorig:RightShoulder', [-0.10, 0, 0]],
    ['mixamorig:RightForeArm', 'mixamorig:RightArm', [-0.24, 0, 0]],
    ['mixamorig:RightHand', 'mixamorig:RightForeArm', [-0.22, 0, 0]],
    ['mixamorig:LeftUpLeg', 'mixamorig:Hips', [0.10, -0.05, 0]],
    ['mixamorig:LeftLeg', 'mixamorig:LeftUpLeg', [0, -0.40, 0]],
    ['mixamorig:LeftFoot', 'mixamorig:LeftLeg', [0, -0.40, 0.04]],
    ['mixamorig:RightUpLeg', 'mixamorig:Hips', [-0.10, -0.05, 0]],
    ['mixamorig:RightLeg', 'mixamorig:RightUpLeg', [0, -0.40, 0]],
    ['mixamorig:RightFoot', 'mixamorig:RightLeg', [0, -0.40, 0.04]],
  ];

  const boneMap = new Map<string, THREE.Bone>();
  const bones: THREE.Bone[] = [];
  for (const [name, parentName, pos] of boneDefs) {
    const b = new THREE.Bone();
    b.name = name;
    b.position.set(pos[0], pos[1], pos[2]);
    if (parentName && boneMap.has(parentName)) {
      boneMap.get(parentName)!.add(b);
    } else {
      group.add(b);
    }
    boneMap.set(name, b);
    bones.push(b);
  }
  const skeleton = new THREE.Skeleton(bones);

  // Convert body torso mesh into a valid SkinnedMesh so S0 detects hadSkeleton=true cleanly
  const torsoMesh = group.getObjectByName('torso') as THREE.Mesh;
  const skinnedGeo = torsoMesh.geometry.clone();
  const vCount = skinnedGeo.getAttribute('position').count;
  const idx = new Uint16Array(vCount * 4);
  const w = new Float32Array(vCount * 4);
  for (let i = 0; i < vCount; i++) {
    idx[i * 4] = 1; // mixamorig:Spine
    w[i * 4] = 1;
  }
  skinnedGeo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(idx, 4));
  skinnedGeo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(w, 4));
  const sm = new THREE.SkinnedMesh(skinnedGeo, materials[0]);
  sm.name = 'Body_Skinned';
  sm.position.copy(torsoMesh.position);
  group.remove(torsoMesh);
  torsoMesh.geometry.dispose();
  group.add(sm);
  group.updateMatrixWorld(true);
  sm.bind(skeleton);

  return { group, truth };
}

function buildBrokenModel(): { group: THREE.Group; truth: GroundTruthJoints } {
  const { group, truth, materials } = buildHumanoidBase('T');
  group.name = 'Broken_Rig_Test';
  // Inject overlapping bones + zero weights SkinnedMesh (spec item 9: overlapping bones / zero weights injected)
  const b0 = new THREE.Bone();
  b0.name = 'root';
  const b1 = new THREE.Bone();
  b1.name = 'hips'; // overlapping at exact [0, 0, 0]
  const b2 = new THREE.Bone();
  b2.name = 'head'; // overlapping at exact [0, 0, 0]
  b0.add(b1);
  b1.add(b2);
  group.add(b0);
  const skeleton = new THREE.Skeleton([b0, b1, b2]);

  const torsoMesh = group.getObjectByName('torso') as THREE.Mesh;
  const brokenGeo = torsoMesh.geometry.clone();
  const vCount = brokenGeo.getAttribute('position').count;
  const idx = new Uint16Array(vCount * 4);
  const w = new Float32Array(vCount * 4); // ALL ZERO WEIGHTS!
  brokenGeo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(idx, 4));
  brokenGeo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(w, 4));
  const sm = new THREE.SkinnedMesh(brokenGeo, materials[0]);
  sm.name = 'Broken_ZeroWeight_Skinned';
  sm.position.copy(torsoMesh.position);
  group.remove(torsoMesh);
  torsoMesh.geometry.dispose();
  group.add(sm);
  group.updateMatrixWorld(true);
  sm.bind(skeleton);

  return { group, truth };
}

export function generateSyntheticModel(id: SelfTestModelId): SyntheticTestModel {
  switch (id) {
    case 'humanoid_T': {
      const { group, truth } = buildHumanoidBase('T');
      group.name = 'synthetic_humanoid_T';
      return {
        id,
        label: '1. humanoid_T (T-pose chuẩn)',
        group,
        truthJointsMeters: truth,
        rawForward: new THREE.Vector3(0, 0, 1),
        rawUp: new THREE.Vector3(0, 1, 0),
        expectedProportion: 'realistic',
        expectedPose: 'T',
        expectHadSkeleton: false,
        expectBrokenIssue: false,
      };
    }
    case 'humanoid_A': {
      const { group, truth } = buildHumanoidBase('A');
      group.name = 'synthetic_humanoid_A';
      return {
        id,
        label: '2. humanoid_A (A-pose)',
        group,
        truthJointsMeters: truth,
        rawForward: new THREE.Vector3(0, 0, 1),
        rawUp: new THREE.Vector3(0, 1, 0),
        expectedProportion: 'realistic',
        expectedPose: 'A',
        expectHadSkeleton: false,
        expectBrokenIssue: false,
      };
    }
    case 'chibi_T': {
      const { group, truth } = buildHumanoidBase('chibi', false);
      group.name = 'synthetic_chibi_T';
      return {
        id,
        label: '3. chibi_T (đầu lớn ~40%)',
        group,
        truthJointsMeters: truth,
        rawForward: new THREE.Vector3(0, 0, 1),
        rawUp: new THREE.Vector3(0, 1, 0),
        expectedProportion: 'chibi',
        expectedPose: 'T',
        expectHadSkeleton: false,
        expectBrokenIssue: false,
      };
    }
    case 'chibi_sword': {
      const { group, truth } = buildHumanoidBase('chibi', true);
      group.name = 'synthetic_chibi_sword';
      return {
        id,
        label: '4. chibi_sword (kiếm rời + tay dang)',
        group,
        truthJointsMeters: truth,
        rawForward: new THREE.Vector3(0, 0, 1),
        rawUp: new THREE.Vector3(0, 1, 0),
        expectedProportion: 'chibi',
        expectedPose: 'T',
        expectHadSkeleton: false,
        expectBrokenIssue: false,
        baselineRadiusCompareId: 'chibi_T',
      };
    }
    case 'z_up_cm': {
      const { group, truth } = buildHumanoidBase('T');
      // Wrap in outer container: scale x100 (180 cm) and rotate -90° X so character up is +Z!
      const outer = new THREE.Group();
      outer.name = 'synthetic_z_up_cm';
      group.rotation.x = Math.PI / 2; // Y->+Z, Z->-Y
      group.scale.setScalar(100);
      outer.add(group);
      outer.updateMatrixWorld(true);
      const rawUp = new THREE.Vector3(0, 1, 0).applyEuler(group.rotation).normalize();
      const rawForward = new THREE.Vector3(0, 0, 1).applyEuler(group.rotation).normalize();
      return {
        id,
        label: '5. z_up_cm (180cm, trục Z-up)',
        group: outer,
        truthJointsMeters: truth,
        rawForward,
        rawUp,
        expectedProportion: 'realistic',
        expectedPose: 'T',
        expectHadSkeleton: false,
        expectBrokenIssue: false,
      };
    }
    case 'rotated_offset': {
      const { group, truth } = buildHumanoidBase('T');
      const outer = new THREE.Group();
      outer.name = 'synthetic_rotated_offset';
      group.rotation.y = Math.PI / 2; // rotated 90 deg around Y (now facing +X)
      group.position.set(4.5, -2.2, -3.1); // far off-center pivot!
      outer.add(group);
      outer.updateMatrixWorld(true);
      const rawUp = new THREE.Vector3(0, 1, 0);
      const rawForward = new THREE.Vector3(0, 0, 1).applyEuler(group.rotation).normalize();
      return {
        id,
        label: '6. rotated_offset (xoay 90° + lệch tâm)',
        group: outer,
        truthJointsMeters: truth,
        rawForward,
        rawUp,
        expectedProportion: 'realistic',
        expectedPose: 'T',
        expectHadSkeleton: false,
        expectBrokenIssue: false,
      };
    }
    case 'arms_down': {
      const { group, truth } = buildHumanoidBase('arms_down');
      group.name = 'synthetic_arms_down';
      return {
        id,
        label: '7. arms_down (tay sát thân)',
        group,
        truthJointsMeters: truth,
        rawForward: new THREE.Vector3(0, 0, 1),
        rawUp: new THREE.Vector3(0, 1, 0),
        expectedProportion: 'realistic',
        expectedPose: 'arms_down',
        expectHadSkeleton: false,
        expectBrokenIssue: false,
      };
    }
    case 'prerigged': {
      const { group, truth } = buildPreriggedModel();
      return {
        id,
        label: '8. prerigged (đã có Mixamo rig)',
        group,
        truthJointsMeters: truth,
        rawForward: new THREE.Vector3(0, 0, 1),
        rawUp: new THREE.Vector3(0, 1, 0),
        expectedProportion: 'realistic',
        expectedPose: 'T',
        expectHadSkeleton: true,
        expectBrokenIssue: false,
      };
    }
    case 'broken': {
      const { group, truth } = buildBrokenModel();
      return {
        id,
        label: '9. broken (xương chồng / weight=0)',
        group,
        truthJointsMeters: truth,
        rawForward: new THREE.Vector3(0, 0, 1),
        rawUp: new THREE.Vector3(0, 1, 0),
        expectedProportion: 'realistic',
        expectedPose: 'T',
        expectHadSkeleton: true,
        expectBrokenIssue: true,
      };
    }
    case 'perf_50k': {
      const { group, truth } = buildHumanoidBase('T', false, true);
      group.name = 'synthetic_perf_50k';
      return {
        id,
        label: '10. perf_50k (~50.000 tam giác)',
        group,
        truthJointsMeters: truth,
        rawForward: new THREE.Vector3(0, 0, 1),
        rawUp: new THREE.Vector3(0, 1, 0),
        expectedProportion: 'realistic',
        expectedPose: 'T',
        expectHadSkeleton: false,
        expectBrokenIssue: false,
        triangleTarget: 50000,
      };
    }
  }
}

export const ALL_SYNTHETIC_TEST_IDS: SelfTestModelId[] = [
  'humanoid_T',
  'humanoid_A',
  'chibi_T',
  'chibi_sword',
  'z_up_cm',
  'rotated_offset',
  'arms_down',
  'prerigged',
  'broken',
  'perf_50k',
];

export const buildSyntheticTestModels = (): SyntheticTestModel[] =>
  ALL_SYNTHETIC_TEST_IDS.map((id) => generateSyntheticModel(id));

export function disposeObject3DTree(root: THREE.Object3D) {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    if (mesh.material) {
      if (Array.isArray(mesh.material)) mesh.material.forEach((m) => m.dispose());
      else mesh.material.dispose();
    }
  });
}
