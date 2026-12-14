import * as THREE from 'three';

export type RigGroupKind = 'chain' | 'lanes' | 'limb' | 'rigid';
export type RigGroupSide = 'center' | 'left' | 'right' | 'multi';

export interface RigGroupPhysics {
  stiffness: number;
  damping: number;
  gravity: number;
  drag: number;
  coupling: number;
  collide: boolean;
}

export interface RigGroupLimits {
  maxSwingDeg: number;
  maxTwistDeg: number;
}

export interface RigGroup {
  id: string;
  name: string;
  aliases: string[];
  kind: RigGroupKind;
  side: RigGroupSide;
  /** Ordered root -> tip across the group (flattened across lanes when kind === 'lanes'). */
  boneIds: string[];
  lanes?: string[][];
  anchorBoneId: string;
  physics?: RigGroupPhysics;
  limits?: RigGroupLimits;
  tags?: string[];
}

export interface RigDocument {
  bones: Array<{ name: string; parentName: string | null }>;
  groups: RigGroup[];
}

export interface RigValidationOutcome {
  valid: boolean;
  errors: string[];
}

export const DEFAULT_CAPE_PHYSICS: RigGroupPhysics = {
  stiffness: 0.45,
  damping: 0.25,
  gravity: 0.9,
  drag: 0.35,
  coupling: 0.6,
  collide: true,
};

export const DEFAULT_TAIL_PHYSICS: RigGroupPhysics = {
  stiffness: 0.52,
  damping: 0.28,
  gravity: 0.35,
  drag: 0.28,
  coupling: 0.3,
  collide: false,
};

export const DEFAULT_HAIR_PHYSICS: RigGroupPhysics = {
  stiffness: 0.55,
  damping: 0.3,
  gravity: 0.65,
  drag: 0.32,
  coupling: 0.45,
  collide: true,
};

export const DEFAULT_WING_PHYSICS: RigGroupPhysics = {
  stiffness: 0.72,
  damping: 0.22,
  gravity: 0.15,
  drag: 0.4,
  coupling: 0.5,
  collide: false,
};

export const DEFAULT_RIG_LIMITS: RigGroupLimits = {
  maxSwingDeg: 65,
  maxTwistDeg: 25,
};

const STANDARD_HUMANOID_BONE_PATTERN =
  /^(root|hips|pelvis|spine|spine_?0?\d*|chest|upper_?chest|neck|head|shoulder_[lr]|clavicle_[lr]|upper_?arm_[lr]|forearm_[lr]|lower_?arm_[lr]|hand_[lr]|thigh_[lr]|upper_?leg_[lr]|shin_[lr]|lower_?leg_[lr]|calf_[lr]|foot_[lr]|toe_[lr]|mixamorig:?.*)$/i;

export function isHumanoidRoleBoneName(name: string): boolean {
  return STANDARD_HUMANOID_BONE_PATTERN.test(name.trim());
}

function getSkeletonBoneEntries(bones: readonly THREE.Bone[] | readonly { name: string; parentName: string | null }[]) {
  return bones.map((b) =>
    'isBone' in b && b.isBone
      ? {
          name: b.name,
          parentName: (b.parent as THREE.Bone | null)?.isBone ? (b.parent as THREE.Bone).name : null,
        }
      : { name: b.name, parentName: (b as { parentName: string | null }).parentName }
  );
}

/**
 * Validate rig group integrity:
 * - all member ids exist
 * - members form connected parent->child path(s) (each lane or chain is connected from root->tip)
 * - anchor exists and is NOT a member
 * - group names unique (case-insensitive)
 * - a bone belongs to at most one physics group
 */
export function validateRig(
  bonesInput: readonly THREE.Bone[] | readonly { name: string; parentName: string | null }[],
  groups: readonly RigGroup[]
): RigValidationOutcome {
  const errors: string[] = [];
  const entries = getSkeletonBoneEntries(bonesInput);
  const boneMap = new Map(entries.map((b) => [b.name, b]));
  const seenNames = new Set<string>();
  const physicsBoneOwner = new Map<string, string>();

  for (const group of groups) {
    const cleanName = group.name.trim();
    if (!cleanName) {
      errors.push(`Nhóm "${group.id}" có tên rỗng.`);
    } else {
      const nameKey = cleanName.toLowerCase();
      if (seenNames.has(nameKey)) {
        errors.push(`Tên nhóm "${cleanName}" bị trùng (không phân biệt chữ hoa/thường).`);
      }
      seenNames.add(nameKey);
    }

    if (!group.anchorBoneId || !boneMap.has(group.anchorBoneId)) {
      errors.push(`Nhóm "${cleanName || group.id}" tham chiếu bone neo "${group.anchorBoneId}" không tồn tại.`);
    }

    if (!Array.isArray(group.boneIds) || group.boneIds.length === 0) {
      errors.push(`Nhóm "${cleanName || group.id}" chưa có bone thành viên nào.`);
      continue;
    }

    const memberSet = new Set(group.boneIds);
    if (memberSet.size !== group.boneIds.length) {
      errors.push(`Nhóm "${cleanName || group.id}" chứa bone thành viên trùng lặp.`);
    }

    if (group.anchorBoneId && memberSet.has(group.anchorBoneId)) {
      errors.push(`Bone neo "${group.anchorBoneId}" của nhóm "${cleanName || group.id}" không được nằm trong boneIds.`);
    }

    for (const id of group.boneIds) {
      if (!boneMap.has(id)) {
        errors.push(`Nhóm "${cleanName || group.id}" chứa bone "${id}" không tồn tại trong skeleton.`);
      }
      if (group.physics) {
        const existingOwner = physicsBoneOwner.get(id);
        if (existingOwner && existingOwner !== group.id) {
          errors.push(`Bone "${id}" đang nằm trong nhiều hơn một nhóm vật lý ("${existingOwner}" và "${cleanName || group.id}").`);
        }
        physicsBoneOwner.set(id, group.id);
      }
    }

    const chainsToCheck: string[][] =
      group.kind === 'lanes' && group.lanes && group.lanes.length > 0
        ? group.lanes
        : group.kind === 'rigid'
          ? []
          : [group.boneIds];

    if (group.kind === 'lanes') {
      if (!group.lanes || group.lanes.length === 0) {
        errors.push(`Nhóm "${cleanName || group.id}" có kind="lanes" nhưng thiếu lanes.`);
      } else {
        const flattened = group.lanes.flat();
        const flatSet = new Set(flattened);
        if (flattened.length !== group.boneIds.length || [...memberSet].some((id) => !flatSet.has(id))) {
          errors.push(`Lanes của nhóm "${cleanName || group.id}" không khớp với boneIds.`);
        }
      }
    }

    for (const chain of chainsToCheck) {
      if (chain.length === 0) {
        errors.push(`Nhóm "${cleanName || group.id}" có chuỗi lane rỗng.`);
        continue;
      }
      const firstInfo = boneMap.get(chain[0]);
      if (firstInfo && group.anchorBoneId && firstInfo.parentName !== group.anchorBoneId) {
        errors.push(
          `Chuỗi của nhóm "${cleanName || group.id}" bắt đầu tại "${chain[0]}" nhưng cha là "${firstInfo.parentName ?? 'null'}" (cần "${group.anchorBoneId}").`
        );
      }
      for (let i = 1; i < chain.length; i++) {
        const child = boneMap.get(chain[i]);
        if (!child) continue;
        if (child.parentName !== chain[i - 1]) {
          errors.push(
            `Các bone trong nhóm "${cleanName || group.id}" phải nối liên tiếp cha -> con ("${chain[i]}" có cha là "${child.parentName ?? 'null'}", cần "${chain[i - 1]}").`
          );
        }
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

function collectChainFromRoot(rootBone: THREE.Bone): string[] {
  const chain: string[] = [rootBone.name];
  let curr: THREE.Bone | undefined = rootBone;
  while (curr) {
    const childBones: THREE.Bone[] = curr.children.filter(
      (c): c is THREE.Bone => (c as THREE.Bone).isBone
    );
    if (childBones.length === 0) break;
    // Follow primary single-line continuation (or first child)
    const nextBone = childBones[0];
    chain.push(nextBone.name);
    curr = nextBone;
    if (chain.length > 64) break;
  }
  return chain;
}

function inferMetaFromBoneName(
  sampleName: string,
  lanesCount: number
): {
  baseName: string;
  aliases: string[];
  side: RigGroupSide;
  physics: RigGroupPhysics;
  limits: RigGroupLimits;
  tags: string[];
} {
  const lower = sampleName.toLowerCase();
  const isLeft = /(_l\b|_l_|\.l\b|left|trai)/i.test(lower);
  const isRight = /(_r\b|_r_|\.r\b|right|phai)/i.test(lower);
  const side: RigGroupSide = lanesCount > 1 ? 'multi' : isLeft ? 'left' : isRight ? 'right' : 'center';

  if (/cape|cloak|mantle/.test(lower)) {
    return {
      baseName: 'Áo choàng',
      aliases: ['ao choang', 'áo choàng', 'choang', 'cape', 'cloak', 'mantle'],
      side: lanesCount > 1 ? 'center' : side,
      physics: { ...DEFAULT_CAPE_PHYSICS },
      limits: { ...DEFAULT_RIG_LIMITS },
      tags: ['cloth', 'cape', 'secondary'],
    };
  }
  if (/ponytail|hair|braid|bangs|twintail/.test(lower)) {
    const sideSuffix = side === 'left' ? ' trái' : side === 'right' ? ' phải' : '';
    const extraAlias = side === 'left' ? ['toc trai', 'left hair'] : side === 'right' ? ['toc phai', 'right hair'] : [];
    return {
      baseName: `Tóc${sideSuffix}`,
      aliases: ['toc', 'tóc', 'hair', 'ponytail', 'duoi toc', 'đuôi tóc', 'braid', ...extraAlias],
      side,
      physics: { ...DEFAULT_HAIR_PHYSICS },
      limits: { maxSwingDeg: 60, maxTwistDeg: 25 },
      tags: ['hair', 'secondary'],
    };
  }
  if (/tail/.test(lower)) {
    return {
      baseName: 'Đuôi',
      aliases: ['duoi', 'đuôi', 'tail'],
      side: 'center',
      physics: { ...DEFAULT_TAIL_PHYSICS },
      limits: { maxSwingDeg: 70, maxTwistDeg: 35 },
      tags: ['tail', 'secondary'],
    };
  }
  if (/wing/.test(lower)) {
    const sideSuffix = side === 'left' ? ' trái' : side === 'right' ? ' phải' : '';
    return {
      baseName: `Cánh${sideSuffix}`,
      aliases: ['canh', 'cánh', 'wing', 'wings'],
      side,
      physics: { ...DEFAULT_WING_PHYSICS },
      limits: { maxSwingDeg: 75, maxTwistDeg: 30 },
      tags: ['wing', 'secondary'],
    };
  }
  if (/ear/.test(lower)) {
    const sideSuffix = side === 'left' ? ' trái' : side === 'right' ? ' phải' : '';
    return {
      baseName: `Tai${sideSuffix}`,
      aliases: ['tai', 'ear', 'ears'],
      side,
      physics: { ...DEFAULT_HAIR_PHYSICS, gravity: 0.2 },
      limits: { maxSwingDeg: 40, maxTwistDeg: 15 },
      tags: ['ear', 'secondary'],
    };
  }
  return {
    baseName: sampleName.replace(/[_\-.]*0?\d+$/, '') || sampleName,
    aliases: [sampleName.toLowerCase()],
    side,
    physics: { ...DEFAULT_TAIL_PHYSICS },
    limits: { ...DEFAULT_RIG_LIMITS },
    tags: ['secondary'],
  };
}

/**
 * Automatically extract RigGroup entries from known chibi-extras / template accessory chains
 * (such as `cape_01..`, multi-lane `cape_l_01..`/`cape_c_01..`/`cape_r_01..`, `tail_01..`, `ear_l/r`).
 */
export function buildDefaultGroupsFromSkeleton(skeleton: THREE.Skeleton): RigGroup[] {
  const groups: RigGroup[] = [];
  const usedIds = new Set<string>();
  const assignedPhysicsBones = new Set<string>();

  const nextUniqueName = (base: string): string => {
    let candidate = base;
    let suffix = 2;
    while (groups.some((g) => g.name.toLowerCase() === candidate.toLowerCase())) {
      candidate = `${base} ${suffix++}`;
    }
    return candidate;
  };

  // 1. Cape chains anchored under chest / spine / hips
  const capeRoots = skeleton.bones.filter(
    (b) =>
      /^cape/i.test(b.name) &&
      (!((b.parent as THREE.Bone | null)?.isBone) || !/^cape/i.test((b.parent as THREE.Bone).name))
  );
  if (capeRoots.length > 0) {
    const anchor = ((capeRoots[0].parent as THREE.Bone | null)?.isBone
      ? (capeRoots[0].parent as THREE.Bone).name
      : 'chest');
    const sameAnchorRoots = capeRoots.filter(
      (r) => ((r.parent as THREE.Bone | null)?.isBone ? (r.parent as THREE.Bone).name : 'chest') === anchor
    );
    const lanes = sameAnchorRoots.map((r) => collectChainFromRoot(r));
    const boneIds = lanes.flat();
    boneIds.forEach((id) => assignedPhysicsBones.add(id));
    usedIds.add('grp_cape');
    groups.push({
      id: 'grp_cape',
      name: nextUniqueName('Áo choàng'),
      aliases: ['ao choang', 'áo choàng', 'choang', 'cape', 'cloak', 'mantle'],
      kind: lanes.length > 1 ? 'lanes' : 'chain',
      side: 'center',
      boneIds,
      ...(lanes.length > 1 ? { lanes } : {}),
      anchorBoneId: anchor,
      physics: { ...DEFAULT_CAPE_PHYSICS },
      limits: { ...DEFAULT_RIG_LIMITS },
      tags: ['cloth', 'cape', 'secondary'],
    });
  }

  // 2. Tail chains
  const tailRoots = skeleton.bones.filter(
    (b) =>
      /^tail/i.test(b.name) &&
      (!((b.parent as THREE.Bone | null)?.isBone) || !/^tail/i.test((b.parent as THREE.Bone).name))
  );
  for (const tr of tailRoots) {
    const chain = collectChainFromRoot(tr).filter((id) => !assignedPhysicsBones.has(id));
    if (chain.length === 0) continue;
    chain.forEach((id) => assignedPhysicsBones.add(id));
    const anchor = (tr.parent as THREE.Bone | null)?.isBone ? (tr.parent as THREE.Bone).name : 'hips';
    groups.push({
      id: `grp_tail_${groups.length + 1}`,
      name: nextUniqueName('Đuôi'),
      aliases: ['duoi', 'đuôi', 'tail'],
      kind: 'chain',
      side: 'center',
      boneIds: chain,
      anchorBoneId: anchor,
      physics: { ...DEFAULT_TAIL_PHYSICS },
      limits: { maxSwingDeg: 70, maxTwistDeg: 35 },
      tags: ['tail', 'secondary'],
    });
  }

  // 3. Ear rigid/single accessories if present
  for (const earBone of skeleton.bones.filter((b) => /^ear_[lr]$/i.test(b.name))) {
    if (assignedPhysicsBones.has(earBone.name)) continue;
    assignedPhysicsBones.add(earBone.name);
    const meta = inferMetaFromBoneName(earBone.name, 1);
    const anchor = (earBone.parent as THREE.Bone | null)?.isBone ? (earBone.parent as THREE.Bone).name : 'head';
    groups.push({
      id: `grp_${earBone.name}`,
      name: nextUniqueName(meta.baseName),
      aliases: meta.aliases,
      kind: 'chain',
      side: meta.side,
      boneIds: [earBone.name],
      anchorBoneId: anchor,
      physics: meta.physics,
      limits: meta.limits,
      tags: meta.tags,
    });
  }

  return groups;
}

/**
 * Detect unconnected/unclaimed non-humanoid chains of >= 3 bones and suggest RigGroups.
 */
export function suggestExtraRigGroups(
  skeleton: THREE.Skeleton,
  existingGroups: readonly RigGroup[] = []
): RigGroup[] {
  const occupied = new Set<string>();
  const existingNames = new Set(existingGroups.map((g) => g.name.trim().toLowerCase()));
  for (const g of existingGroups) {
    if (g.physics) g.boneIds.forEach((id) => occupied.add(id));
  }

  const nextUniqueName = (base: string): string => {
    let candidate = base;
    let suffix = 2;
    while (existingNames.has(candidate.toLowerCase())) {
      candidate = `${base} ${suffix++}`;
    }
    existingNames.add(candidate.toLowerCase());
    return candidate;
  };

  // Find candidate roots: non-humanoid bones whose parent is humanoid (or missing)
  const candidateRoots = skeleton.bones.filter((b) => {
    if (occupied.has(b.name) || isHumanoidRoleBoneName(b.name)) return false;
    const parent = b.parent as THREE.Bone | null;
    if (!parent || !parent.isBone) return false;
    return isHumanoidRoleBoneName(parent.name) || occupied.has(parent.name);
  });

  // Group multi-lane siblings by anchor + normalized prefix (e.g. cape_l_01 / cape_c_01 / cape_r_01)
  const lanesByKey = new Map<string, { anchor: string; chains: string[][] }>();
  for (const root of candidateRoots) {
    const chain = collectChainFromRoot(root).filter((id) => !occupied.has(id) && !isHumanoidRoleBoneName(id));
    if (chain.length < 3) continue;
    const anchor = (root.parent as THREE.Bone).name;
    const prefix = root.name
      .toLowerCase()
      .replace(/(_[lcr]\b|_[lcr]_|\.[lcr]\b|left|right|center|mid)/g, '')
      .replace(/[_\-.]*0?\d+$/, '');
    const key = `${anchor}::${prefix}`;
    const bucket = lanesByKey.get(key) ?? { anchor, chains: [] };
    bucket.chains.push(chain);
    lanesByKey.set(key, bucket);
  }

  const suggestions: RigGroup[] = [];
  for (const [key, bucket] of lanesByKey.entries()) {
    const { anchor, chains } = bucket;
    const isCapeLane = /cape|cloak|mantle/i.test(chains[0][0]);
    if (chains.length > 1 && isCapeLane) {
      const boneIds = chains.flat();
      boneIds.forEach((id) => occupied.add(id));
      const meta = inferMetaFromBoneName(chains[0][0], chains.length);
      suggestions.push({
        id: `grp_suggest_${key.replace(/[^a-z0-9_]/gi, '_')}_${suggestions.length + 1}`,
        name: nextUniqueName(meta.baseName),
        aliases: meta.aliases,
        kind: 'lanes',
        side: meta.side,
        boneIds,
        lanes: chains,
        anchorBoneId: anchor,
        physics: meta.physics,
        limits: meta.limits,
        tags: meta.tags,
      });
    } else {
      for (const chain of chains) {
        chain.forEach((id) => occupied.add(id));
        const meta = inferMetaFromBoneName(chain[0], 1);
        suggestions.push({
          id: `grp_suggest_${chain[0]}_${suggestions.length + 1}`,
          name: nextUniqueName(meta.baseName),
          aliases: meta.aliases,
          kind: 'chain',
          side: meta.side,
          boneIds: chain,
          anchorBoneId: anchor,
          physics: meta.physics,
          limits: meta.limits,
          tags: meta.tags,
        });
      }
    }
  }

  return suggestions;
}

/** Propagate a bone rename across all RigGroups. */
export function renameBoneInGroups(
  groups: readonly RigGroup[],
  oldName: string,
  newName: string
): RigGroup[] {
  return groups.map((g) => ({
    ...g,
    anchorBoneId: g.anchorBoneId === oldName ? newName : g.anchorBoneId,
    boneIds: g.boneIds.map((id) => (id === oldName ? newName : id)),
    ...(g.lanes ? { lanes: g.lanes.map((lane) => lane.map((id) => (id === oldName ? newName : id))) } : {}),
  }));
}

/** Remove a deleted/dissolved bone from all RigGroups, dropping any group left with zero members. */
export function removeBoneFromGroups(
  groups: readonly RigGroup[],
  boneName: string,
  replacementParentName?: string | null
): RigGroup[] {
  const next: RigGroup[] = [];
  for (const g of groups) {
    const anchorBoneId =
      g.anchorBoneId === boneName && replacementParentName ? replacementParentName : g.anchorBoneId;
    const boneIds = g.boneIds.filter((id) => id !== boneName);
    const lanes = g.lanes
      ? g.lanes.map((lane) => lane.filter((id) => id !== boneName)).filter((lane) => lane.length > 0)
      : undefined;
    if (boneIds.length === 0) continue;
    next.push({
      ...g,
      anchorBoneId,
      boneIds,
      ...(lanes && lanes.length > 1
        ? { kind: 'lanes' as const, lanes }
        : { kind: g.kind === 'lanes' ? ('chain' as const) : g.kind, lanes: undefined }),
    });
  }
  return next;
}
