import * as THREE from 'three';
import { resolveHumanBoneRoleMap } from './BoneRoleMap';
import type { BoneRoleMap } from './types';
import {
  isHumanoidRoleBoneName,
  type RigGroup,
  type RigGroupKind,
  type RigGroupLimits,
  type RigGroupPhysics,
  type RigGroupSide,
} from '../rigging/RigGroups';

export interface RigManifestGroup {
  id: string;
  name: string;
  aliases: string[];
  kind: RigGroupKind;
  side: RigGroupSide;
  anchorBoneId: string;
  boneIds: string[];
  lanes?: string[][];
  physics?: RigGroupPhysics;
  limits?: RigGroupLimits;
  tags?: string[];
  restDirections: Record<string, [number, number, number]>;
  segmentLengths: Record<string, number>;
  rootRestWorld: [number, number, number];
  totalLength: number;
}

export interface RigManifest {
  version: 1;
  skeletonType: string;
  boneCount: number;
  humanoidRoles: Partial<BoneRoleMap>;
  torsoHeight: number;
  torsoCollider: {
    center: [number, number, number];
    radius: number;
    halfHeight: number;
  };
  groups: RigManifestGroup[];
  unclaimedExtraBones: string[];
}

function measureChainVectors(
  bonesByName: Map<string, THREE.Bone>,
  chain: string[],
  anchorBoneId: string
) {
  const restDirections: Record<string, [number, number, number]> = {};
  const segmentLengths: Record<string, number> = {};
  let totalLength = 0;

  for (let i = 0; i < chain.length; i++) {
    const bone = bonesByName.get(chain[i]);
    if (!bone) continue;
    bone.updateMatrixWorld(true);
    const pos = bone.getWorldPosition(new THREE.Vector3());

    if (i + 1 < chain.length) {
      const next = bonesByName.get(chain[i + 1]);
      if (next) {
        next.updateMatrixWorld(true);
        const nextPos = next.getWorldPosition(new THREE.Vector3());
        const diff = nextPos.sub(pos);
        const len = Math.max(0.02, diff.length());
        segmentLengths[chain[i]] = Number(len.toFixed(5));
        const dir = diff.lengthSq() > 1e-8 ? diff.normalize() : new THREE.Vector3(0, -1, 0);
        restDirections[chain[i]] = [dir.x, dir.y, dir.z];
        totalLength += len;
        continue;
      }
    }

    const prevName = i > 0 ? chain[i - 1] : anchorBoneId;
    const prev = bonesByName.get(prevName);
    if (prev) {
      prev.updateMatrixWorld(true);
      const prevPos = prev.getWorldPosition(new THREE.Vector3());
      const diff = pos.clone().sub(prevPos);
      const len = Math.max(0.02, diff.length());
      segmentLengths[chain[i]] = Number(len.toFixed(5));
      const dir = diff.lengthSq() > 1e-8 ? diff.normalize() : new THREE.Vector3(0, -1, 0);
      restDirections[chain[i]] = [dir.x, dir.y, dir.z];
      totalLength += len;
    } else {
      segmentLengths[chain[i]] = 0.12;
      restDirections[chain[i]] = [0, -1, 0];
      totalLength += 0.12;
    }
  }

  return { restDirections, segmentLengths, totalLength: Number(totalLength.toFixed(5)) };
}

export function buildRigManifest(
  skeleton: THREE.Skeleton | null,
  groups: readonly RigGroup[],
  skeletonType = 'human'
): RigManifest {
  if (!skeleton || skeleton.bones.length === 0) {
    return {
      version: 1,
      skeletonType,
      boneCount: 0,
      humanoidRoles: {},
      torsoHeight: 0.5,
      torsoCollider: { center: [0, 0.7, 0.02], radius: 0.18, halfHeight: 0.25 },
      groups: [],
      unclaimedExtraBones: [],
    };
  }

  skeleton.bones[0]?.updateMatrixWorld(true);
  const bonesByName = new Map<string, THREE.Bone>();
  for (const b of skeleton.bones) {
    b.updateMatrixWorld(true);
    bonesByName.set(b.name, b);
  }

  const { map: humanoidRoles } = resolveHumanBoneRoleMap(skeleton);
  const hipsBone = humanoidRoles.hips ? bonesByName.get(humanoidRoles.hips) : undefined;
  const chestBone = humanoidRoles.chest ? bonesByName.get(humanoidRoles.chest) : undefined;
  const headBone = humanoidRoles.head ? bonesByName.get(humanoidRoles.head) : undefined;

  const hipsPos = hipsBone?.getWorldPosition(new THREE.Vector3()) ?? new THREE.Vector3(0, 0.5, 0);
  const chestPos = chestBone?.getWorldPosition(new THREE.Vector3()) ?? new THREE.Vector3(0, 0.85, 0);
  const headPos = headBone?.getWorldPosition(new THREE.Vector3()) ?? new THREE.Vector3(0, 1.15, 0);
  const torsoHeight = Math.max(0.25, Math.abs(chestPos.y - hipsPos.y) + 0.18);
  const torsoCenterY = (hipsPos.y + Math.min(chestPos.y + 0.1, headPos.y - 0.05)) * 0.5;
  const torsoRadius = Math.max(0.12, Math.min(0.28, torsoHeight * 0.36));

  const claimed = new Set<string>();
  const manifestGroups: RigManifestGroup[] = [];

  for (const group of groups) {
    const chains = group.lanes && group.lanes.length > 0 ? group.lanes : [group.boneIds];
    const restDirections: Record<string, [number, number, number]> = {};
    const segmentLengths: Record<string, number> = {};
    let totalLength = 0;

    for (const chain of chains) {
      const measured = measureChainVectors(bonesByName, chain, group.anchorBoneId);
      Object.assign(restDirections, measured.restDirections);
      Object.assign(segmentLengths, measured.segmentLengths);
      totalLength = Math.max(totalLength, measured.totalLength);
    }

    for (const id of group.boneIds) claimed.add(id);
    const rootBone = bonesByName.get(group.boneIds[0]);
    const rootWorld = rootBone?.getWorldPosition(new THREE.Vector3()) ?? chestPos.clone();

    manifestGroups.push({
      id: group.id,
      name: group.name,
      aliases: [...group.aliases],
      kind: group.kind,
      side: group.side,
      anchorBoneId: group.anchorBoneId,
      boneIds: [...group.boneIds],
      ...(group.lanes ? { lanes: group.lanes.map((lane) => [...lane]) } : {}),
      ...(group.physics ? { physics: { ...group.physics } } : {}),
      ...(group.limits ? { limits: { ...group.limits } } : {}),
      ...(group.tags ? { tags: [...group.tags] } : {}),
      restDirections,
      segmentLengths,
      rootRestWorld: [rootWorld.x, rootWorld.y, rootWorld.z],
      totalLength,
    });
  }

  const unclaimedExtraBones = skeleton.bones
    .map((b) => b.name)
    .filter((name) => !isHumanoidRoleBoneName(name) && !claimed.has(name));

  return {
    version: 1,
    skeletonType,
    boneCount: skeleton.bones.length,
    humanoidRoles,
    torsoHeight: Number(torsoHeight.toFixed(4)),
    torsoCollider: {
      center: [Number(chestPos.x.toFixed(4)), Number(torsoCenterY.toFixed(4)), Number((chestPos.z + 0.02).toFixed(4))],
      radius: Number(torsoRadius.toFixed(4)),
      halfHeight: Number((torsoHeight * 0.48).toFixed(4)),
    },
    groups: manifestGroups,
    unclaimedExtraBones,
  };
}

export function serializeRigManifestForPrompt(manifest: RigManifest): string {
  return JSON.stringify({
    skeletonType: manifest.skeletonType,
    boneCount: manifest.boneCount,
    groups: manifest.groups.map((g) => ({
      id: g.id,
      name: g.name,
      aliases: g.aliases,
      kind: g.kind,
      side: g.side,
      anchor: g.anchorBoneId,
      bones: g.boneIds,
      lanes: g.lanes,
    })),
    unclaimedExtraBones: manifest.unclaimedExtraBones,
  });
}
