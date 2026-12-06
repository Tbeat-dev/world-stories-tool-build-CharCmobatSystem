import * as THREE from 'three';
import { HandBoneResolver, PropSide } from '../combat/WeaponSockets';
import type { BoneRoleMap } from './types';

function findBone(skeleton: THREE.Skeleton, patterns: RegExp[]): string | null {
  for (const re of patterns) {
    const found = skeleton.bones.find((b) => re.test(b.name));
    if (found) return found.name;
  }
  return null;
}

function findAllBones(skeleton: THREE.Skeleton, patterns: RegExp[]): string[] {
  const names: string[] = [];
  for (const b of skeleton.bones) {
    if (patterns.some((re) => re.test(b.name))) {
      names.push(b.name);
    }
  }
  return names;
}

const REQUIRED_HUMAN_ROLES: { key: keyof BoneRoleMap; label: string }[] = [
  { key: 'hips', label: 'Hips / Pelvis' },
  { key: 'chest', label: 'Chest / Spine2' },
  { key: 'head', label: 'Head' },
  { key: 'upperarm_l', label: 'UpperArm Left' },
  { key: 'forearm_l', label: 'Forearm Left' },
  { key: 'upperarm_r', label: 'UpperArm Right' },
  { key: 'forearm_r', label: 'Forearm Right' },
  { key: 'thigh_l', label: 'Thigh Left' },
  { key: 'shin_l', label: 'Shin Left' },
  { key: 'thigh_r', label: 'Thigh Right' },
  { key: 'shin_r', label: 'Shin Right' },
];

/**
 * Resolve semantic Human BoneRoleMap from an arbitrary THREE.Skeleton
 * using Mesh2Motion, Rigify, and Mixamo naming patterns + HandBoneResolver.
 */
export function resolveHumanBoneRoleMap(skeleton: THREE.Skeleton): {
  valid: boolean;
  map: BoneRoleMap;
  missingRoles: string[];
} {
  const handL = HandBoneResolver.resolve(skeleton, PropSide.Left)?.name ?? null;
  const handR = HandBoneResolver.resolve(skeleton, PropSide.Right)?.name ?? null;

  const map: BoneRoleMap = {
    hips: findBone(skeleton, [/^hips$/i, /^pelvis$/i, /^mixamorig:?hips$/i, /^root$/i]),
    spine: findAllBones(skeleton, [/^spine$/i, /^spine_?0?1$/i, /^mixamorig:?spine$/i, /^mixamorig:?spine1$/i]),
    chest: findBone(skeleton, [/^chest$/i, /^spine_?0?2$/i, /^upper_?chest$/i, /^mixamorig:?spine2$/i]),
    neck: findBone(skeleton, [/^neck$/i, /^mixamorig:?neck$/i]),
    head: findBone(skeleton, [/^head$/i, /^mixamorig:?head$/i]),
    shoulder_l: findBone(skeleton, [/^shoulder_l$/i, /^clavicle_l$/i, /shoulder\.l$/i, /^mixamorig:?leftshoulder$/i]),
    upperarm_l: findBone(skeleton, [/^upper_?arm_l$/i, /upper_?arm\.l$/i, /^arm_l$/i, /^mixamorig:?leftarm$/i]),
    forearm_l: findBone(skeleton, [/^forearm_l$/i, /^lower_?arm_l$/i, /forearm\.l$/i, /^mixamorig:?leftforearm$/i]),
    hand_l: handL,
    shoulder_r: findBone(skeleton, [/^shoulder_r$/i, /^clavicle_r$/i, /shoulder\.r$/i, /^mixamorig:?rightshoulder$/i]),
    upperarm_r: findBone(skeleton, [/^upper_?arm_r$/i, /upper_?arm\.r$/i, /^arm_r$/i, /^mixamorig:?rightarm$/i]),
    forearm_r: findBone(skeleton, [/^forearm_r$/i, /^lower_?arm_r$/i, /forearm\.r$/i, /^mixamorig:?rightforearm$/i]),
    hand_r: handR,
    thigh_l: findBone(skeleton, [/^thigh_l$/i, /^upper_?leg_l$/i, /thigh\.l$/i, /^mixamorig:?leftupleg$/i]),
    shin_l: findBone(skeleton, [/^shin_l$/i, /^calf_l$/i, /^lower_?leg_l$/i, /shin\.l$/i, /^mixamorig:?leftleg$/i]),
    foot_l: findBone(skeleton, [/^foot_l$/i, /foot\.l$/i, /^mixamorig:?leftfoot$/i]),
    thigh_r: findBone(skeleton, [/^thigh_r$/i, /^upper_?leg_r$/i, /thigh\.r$/i, /^mixamorig:?rightupleg$/i]),
    shin_r: findBone(skeleton, [/^shin_r$/i, /^calf_r$/i, /^lower_?leg_r$/i, /shin\.r$/i, /^mixamorig:?rightleg$/i]),
    foot_r: findBone(skeleton, [/^foot_r$/i, /foot\.r$/i, /^mixamorig:?rightfoot$/i]),
  };

  const missingRoles: string[] = [];
  for (const req of REQUIRED_HUMAN_ROLES) {
    const val = map[req.key];
    if (!val || (Array.isArray(val) && val.length === 0)) {
      missingRoles.push(req.label);
    }
  }

  return {
    valid: missingRoles.length === 0,
    map,
    missingRoles,
  };
}
