import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { buildThreeSkeletonFromFit } from './s5SkeletonFit';
import type {
  CapsuleFit,
  CharacterProfile,
  Landmarks,
  NormalizedMesh,
  QualityReport,
  SkeletonFit,
  SkinResult,
} from './types';

function makeRelativeRotTrack(
  bone: THREE.Bone,
  axis: THREE.Vector3,
  times: number[],
  anglesRad: number[]
): THREE.QuaternionKeyframeTrack {
  const restQ = bone.quaternion.clone();
  const values: number[] = [];
  const deltaQ = new THREE.Quaternion();
  const combinedQ = new THREE.Quaternion();
  for (const ang of anglesRad) {
    deltaQ.setFromAxisAngle(axis, ang);
    combinedQ.copy(restQ).multiply(deltaQ).normalize();
    values.push(combinedQ.x, combinedQ.y, combinedQ.z, combinedQ.w);
  }
  return new THREE.QuaternionKeyframeTrack(`${bone.name}.quaternion`, times, values);
}

export function buildPipelineProofClips(skeleton: THREE.Skeleton): THREE.AnimationClip[] {
  const byName = new Map(skeleton.bones.map((b) => [b.name, b]));
  const axisX = new THREE.Vector3(1, 0, 0);
  const axisY = new THREE.Vector3(0, 1, 0);
  const axisZ = new THREE.Vector3(0, 0, 1);

  const idleTracks: THREE.KeyframeTrack[] = [];
  const chest = byName.get('chest');
  const armL = byName.get('upper_arm_l');
  const armR = byName.get('upper_arm_r');
  if (chest) idleTracks.push(makeRelativeRotTrack(chest, axisX, [0, 0.5, 1], [0, 0.05, 0]));
  if (armL) idleTracks.push(makeRelativeRotTrack(armL, axisZ, [0, 0.5, 1], [0, -0.08, 0]));
  if (armR) idleTracks.push(makeRelativeRotTrack(armR, axisZ, [0, 0.5, 1], [0, 0.08, 0]));
  const idle = new THREE.AnimationClip('idle', 1.0, idleTracks);

  const walkTracks: THREE.KeyframeTrack[] = [];
  const thighL = byName.get('thigh_l');
  const thighR = byName.get('thigh_r');
  const shinL = byName.get('shin_l');
  const shinR = byName.get('shin_r');
  if (thighL) walkTracks.push(makeRelativeRotTrack(thighL, axisX, [0, 0.25, 0.5, 0.75, 1], [0, 0.42, 0, -0.42, 0]));
  if (thighR) walkTracks.push(makeRelativeRotTrack(thighR, axisX, [0, 0.25, 0.5, 0.75, 1], [0, -0.42, 0, 0.42, 0]));
  if (shinL) walkTracks.push(makeRelativeRotTrack(shinL, axisX, [0, 0.25, 0.5, 0.75, 1], [0, 0.1, 0, 0.5, 0]));
  if (shinR) walkTracks.push(makeRelativeRotTrack(shinR, axisX, [0, 0.25, 0.5, 0.75, 1], [0, 0.5, 0, 0.1, 0]));
  if (armL) walkTracks.push(makeRelativeRotTrack(armL, axisX, [0, 0.25, 0.5, 0.75, 1], [0, -0.35, 0, 0.35, 0]));
  if (armR) walkTracks.push(makeRelativeRotTrack(armR, axisX, [0, 0.25, 0.5, 0.75, 1], [0, 0.35, 0, -0.35, 0]));
  const walk = new THREE.AnimationClip('walk', 1.0, walkTracks);

  const slashTracks: THREE.KeyframeTrack[] = [];
  const spine = byName.get('spine');
  const forearmR = byName.get('forearm_r');
  if (spine) slashTracks.push(makeRelativeRotTrack(spine, axisY, [0, 0.2, 0.45, 0.8], [0, -0.35, 0.45, 0]));
  if (armR) slashTracks.push(makeRelativeRotTrack(armR, axisX, [0, 0.2, 0.45, 0.8], [0, -1.1, 0.75, 0]));
  if (forearmR) slashTracks.push(makeRelativeRotTrack(forearmR, axisX, [0, 0.2, 0.45, 0.8], [0, -0.75, -0.15, 0]));
  if (armL) slashTracks.push(makeRelativeRotTrack(armL, axisZ, [0, 0.35, 0.8], [0, -0.35, 0]));
  const slash = new THREE.AnimationClip('slash', 0.8, slashTracks);

  return [idle, walk, slash];
}

function attachStandardSockets(
  skeleton: THREE.Skeleton,
  skinResult: SkinResult,
  norm: NormalizedMesh
): {
  name: string;
  boneName: string;
  offset: [number, number, number];
  rotation: [number, number, number];
}[] {
  const byName = new Map(skeleton.bones.map((b) => [b.name, b]));
  const defs: {
    name: string;
    boneName: string;
    offset: [number, number, number];
    rotation: [number, number, number];
  }[] = [
    { name: 'socket_hand_r', boneName: 'hand_r', offset: [0, 0, 0], rotation: [0, 0, 0] },
    { name: 'socket_hand_l', boneName: 'hand_l', offset: [0, 0, 0], rotation: [0, 0, 0] },
    { name: 'socket_chest', boneName: 'chest', offset: [0, 0, 0], rotation: [0, 0, 0] },
    { name: 'socket_root', boneName: 'root', offset: [0, 0, 0], rotation: [0, 0, 0] },
  ];

  // Add weapon base/tip sockets when a detached RigidPart weapon exists
  const weaponBinding = skinResult.rigidPartBindings.find(
    (rb) => rb.boneRole === 'hand_r' || rb.boneRole === 'hand_l'
  );
  if (weaponBinding) {
    const rp = norm.rigidParts.find((r) => r.id === weaponBinding.partId);
    const bone = byName.get(weaponBinding.boneRole);
    let tipOffset: [number, number, number] = [0, 0.75, 0];
    if (rp && bone) {
      bone.updateMatrixWorld(true);
      const len = Math.max(
        0.35,
        Math.hypot(
          rp.boundingBox.max[0] - rp.boundingBox.min[0],
          rp.boundingBox.max[1] - rp.boundingBox.min[1],
          rp.boundingBox.max[2] - rp.boundingBox.min[2]
        ) * 0.85
      );
      tipOffset = [0, Number(len.toFixed(3)), 0];
    }
    defs.push(
      {
        name: 'socket_weapon_base',
        boneName: weaponBinding.boneRole,
        offset: [0, 0, 0],
        rotation: [0, 0, 0],
      },
      {
        name: 'socket_weapon_tip',
        boneName: weaponBinding.boneRole,
        offset: tipOffset,
        rotation: [0, 0, 0],
      }
    );
  }

  for (const d of defs) {
    const bone = byName.get(d.boneName) ?? skeleton.bones[0];
    if (!bone) continue;
    const node = new THREE.Object3D();
    node.name = d.name;
    node.position.set(d.offset[0], d.offset[1], d.offset[2]);
    node.rotation.set(d.rotation[0], d.rotation[1], d.rotation[2]);
    node.userData.is_combat_socket = true;
    node.userData.boneName = d.boneName;
    bone.add(node);
  }
  return defs;
}

/**
 * Construct a real skinned character Three.js hierarchy (20 bones, SkinnedMesh, sockets, procedural clips)
 * with matrixWorld properly initialized BEFORE bind(skeleton) so inverse bind matrices stay exact on export.
 */
export function buildSkinnedGroupFromPipeline(params: {
  characterName: string;
  norm: NormalizedMesh;
  capsule: CapsuleFit;
  skeletonFit: SkeletonFit;
  skinResult: SkinResult;
  material?: THREE.Material;
}): {
  rootGroup: THREE.Group;
  skinnedMesh: THREE.SkinnedMesh;
  skeleton: THREE.Skeleton;
  clips: THREE.AnimationClip[];
  socketDefs: {
    name: string;
    boneName: string;
    offset: [number, number, number];
    rotation: [number, number, number];
  }[];
} {
  const { characterName, norm, capsule, skeletonFit, skinResult } = params;
  const rootGroup = new THREE.Group();
  rootGroup.name = characterName || 'BladeForge_Character';

  const geo = norm.geometry.clone();
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(skinResult.indices), 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Float32Array(skinResult.weights), 4));

  const mat =
    params.material ??
    new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      roughness: 0.6,
      metalness: 0.15,
    });

  const { skeleton, rootBone } = buildThreeSkeletonFromFit(skeletonFit);
  const skinnedMesh = new THREE.SkinnedMesh(geo, mat);
  skinnedMesh.name = `${rootGroup.name}_Mesh`;
  skinnedMesh.castShadow = true;
  skinnedMesh.receiveShadow = true;

  const socketDefs = attachStandardSockets(skeleton, skinResult, norm);

  // CRITICAL: attach rootBone and skinnedMesh AND updateMatrixWorld(true) BEFORE .bind(skeleton)!
  rootGroup.add(rootBone);
  rootGroup.add(skinnedMesh);
  rootGroup.updateMatrixWorld(true);
  skinnedMesh.bind(skeleton);

  rootGroup.userData.capsule = {
    radius: capsule.radius,
    height: capsule.height,
    offsetY: capsule.offsetY,
    halfSegment: capsule.halfSegment,
    center: capsule.center,
  };
  rootGroup.userData.heightMeters = norm.heightMeters;

  const clips = buildPipelineProofClips(skeleton);
  return { rootGroup, skinnedMesh, skeleton, clips, socketDefs };
}

export async function exportPipelineCharacterPackage(params: {
  characterName: string;
  sourceFileName: string;
  norm: NormalizedMesh;
  capsule: CapsuleFit;
  landmarks: Landmarks;
  skeletonFit: SkeletonFit;
  quality: QualityReport;
  skinResult: SkinResult;
  clips?: THREE.AnimationClip[];
  material?: THREE.Material;
}): Promise<{
  glbBuffer: ArrayBuffer;
  profileJson: string;
  profile: CharacterProfile;
}> {
  const built = buildSkinnedGroupFromPipeline({
    characterName: params.characterName,
    norm: params.norm,
    capsule: params.capsule,
    skeletonFit: params.skeletonFit,
    skinResult: params.skinResult,
    material: params.material,
  });

  const landmarksOut = {} as CharacterProfile['landmarks'];
  for (const [k, v] of Object.entries(params.landmarks.points)) {
    landmarksOut[k as keyof CharacterProfile['landmarks']] = [...v.pos];
  }

  const profile: CharacterProfile = {
    version: 1,
    characterName: params.characterName || 'BladeForge_Character',
    sourceFileName: params.sourceFileName,
    inputHash: params.norm.inputHash,
    createdAt: new Date().toISOString(),
    heightMeters: params.norm.heightMeters,
    normalize: {
      guessedUnit: params.norm.guessedUnit,
      unitApplied: params.norm.unitApplied,
      upAxisDetected: params.norm.upAxisDetected,
      scaleFactor: params.norm.scaleFactor,
      feetCenterXZ: [...params.norm.feetCenterXZ],
      minY: params.norm.minY,
    },
    capsule: {
      radius: params.capsule.radius,
      height: params.capsule.height,
      offsetY: params.capsule.offsetY,
      halfSegment: params.capsule.halfSegment,
      center: [...params.capsule.center],
      containedRatio: params.capsule.containedRatio,
      oversizeRatio: params.capsule.oversizeRatio,
    },
    landmarks: landmarksOut,
    bones: params.skeletonFit.bones.map((b) => ({
      ...b,
      head: [...b.head],
      tail: [...b.tail],
    })),
    rigidPartBindings: params.skinResult.rigidPartBindings.map((rb) => ({ ...rb })),
    sockets: built.socketDefs,
    skin: {
      hardness: params.skinResult.hardnessUsed,
      smoothIterations: params.skinResult.smoothIterationsUsed,
      voxelResolution: Math.max(...params.skinResult.voxelDims),
      vertexCount: params.skinResult.vertexCount,
    },
    grade: params.quality.grade,
  };

  built.rootGroup.userData.bladeforgeProfile = profile;
  built.rootGroup.userData.capsule = profile.capsule;

  const exporter = new GLTFExporter();
  const exportClips = params.clips && params.clips.length > 0 ? params.clips : built.clips;

  try {
    const glbBuffer = await new Promise<ArrayBuffer>((resolve, reject) => {
      exporter.parse(
        built.rootGroup,
        (result) => {
          if (result instanceof ArrayBuffer) {
            resolve(result);
          } else {
            resolve(new TextEncoder().encode(JSON.stringify(result)).buffer);
          }
        },
        (err) => reject(err),
        {
          binary: true,
          animations: exportClips,
        }
      );
    });

    return {
      glbBuffer,
      profileJson: JSON.stringify(profile, null, 2),
      profile,
    };
  } finally {
    built.skinnedMesh.geometry.dispose();
    if (!params.material && built.skinnedMesh.material instanceof THREE.Material) {
      built.skinnedMesh.material.dispose();
    }
  }
}

export async function importPipelineCharacterPackage(
  glbBuffer: ArrayBuffer,
  profileJson?: string | null
): Promise<{
  ok: boolean;
  data?: {
    group: THREE.Group;
    skeleton: THREE.Skeleton;
    boneNames: string[];
    socketNames: string[];
    clips: THREE.AnimationClip[];
    profile: CharacterProfile;
  };
  errors: string[];
}> {
  const errors: string[] = [];
  let parsedProfile: CharacterProfile | null = null;
  if (profileJson && profileJson.trim().length > 0) {
    try {
      const p = JSON.parse(profileJson) as CharacterProfile;
      if (p?.version === 1 && Array.isArray(p.bones) && p.capsule) {
        parsedProfile = p;
      } else {
        errors.push('File character.profile.json không đúng định dạng v1.');
      }
    } catch (err) {
      errors.push(`Lỗi đọc character.profile.json: ${err instanceof Error ? err.message : 'JSON lỗi'}`);
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  try {
    if (
      typeof globalThis !== 'undefined' &&
      typeof (globalThis as { self?: unknown }).self === 'undefined'
    ) {
      (globalThis as { self?: unknown }).self = globalThis;
    }
    const manager = new THREE.LoadingManager();
    if (typeof document === 'undefined') {
      const noopTextureLoader = {
        load: (_url: string, onLoad?: (tex: THREE.Texture) => void) => {
          const tex = new THREE.Texture();
          onLoad?.(tex);
          return tex;
        },
      } as unknown as THREE.Loader;
      manager.addHandler(/.*/i, noopTextureLoader);
    }

    const loader = new GLTFLoader(manager);
    const gltf = await new Promise<{ scene: THREE.Group; animations?: THREE.AnimationClip[] }>(
      (resolve, reject) => {
        loader.parse(glbBuffer, '', resolve, reject);
      }
    );

    const group = gltf.scene;
    group.updateMatrixWorld(true);

    let foundSkeleton: THREE.Skeleton | null = null;
    const boneNames: string[] = [];
    const socketNames: string[] = [];
    let extrasProfile: CharacterProfile | null = null;

    group.traverse((obj) => {
      if (!extrasProfile && obj.userData?.bladeforgeProfile?.version === 1) {
        extrasProfile = obj.userData.bladeforgeProfile as CharacterProfile;
      }
      if (!foundSkeleton && (obj as THREE.SkinnedMesh).isSkinnedMesh) {
        foundSkeleton = (obj as THREE.SkinnedMesh).skeleton;
      }
      if ((obj as THREE.Bone).isBone && !boneNames.includes(obj.name)) {
        boneNames.push(obj.name);
      }
      if ((obj.name.startsWith('socket_') || obj.userData?.is_combat_socket) && !socketNames.includes(obj.name)) {
        socketNames.push(obj.name);
      }
    });

    const skeleton: THREE.Skeleton =
      foundSkeleton ??
      new THREE.Skeleton(boneNames.length > 0 ? [] : []);
    if (foundSkeleton && boneNames.length === 0) {
      for (const b of (foundSkeleton as THREE.Skeleton).bones) {
        boneNames.push(b.name);
      }
    }

    const profile = parsedProfile ?? extrasProfile;
    if (!profile) {
      return {
        ok: false,
        errors: ['Thiếu profile.json và glTF extras không chứa bladeforgeProfile v1.'],
      };
    }

    return {
      ok: true,
      data: {
        group,
        skeleton,
        boneNames,
        socketNames,
        clips: Array.isArray(gltf.animations) ? gltf.animations : [],
        profile,
      },
      errors: [],
    };
  } catch (err) {
    return {
      ok: false,
      errors: [`Không đọc được character.glb: ${err instanceof Error ? err.message : 'Lỗi parse GLB'}`],
    };
  }
}
