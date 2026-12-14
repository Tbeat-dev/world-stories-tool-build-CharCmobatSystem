import type {
  Landmarks,
  RigidPart,
  RigidPartBinding,
  SkeletonBoneFit,
  SkeletonFit,
  SkinOptions,
  SkinResult,
  WeightPaintDelta,
  WeightPaintTool,
} from './types';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function nextPow2(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

/** Distance from point P to segment AB, plus clamped t in [0, 1] */
function pointToSegmentDist(
  px: number,
  py: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number
): number {
  const vx = bx - ax;
  const vy = by - ay;
  const vz = bz - az;
  const lenSq = vx * vx + vy * vy + vz * vz;
  if (lenSq < 1e-10) {
    return Math.hypot(px - ax, py - ay, pz - az);
  }
  const t = clamp(((px - ax) * vx + (py - ay) * vy + (pz - az) * vz) / lenSq, 0, 1);
  const cx = ax + vx * t;
  const cy = ay + vy * t;
  const cz = az + vz * t;
  return Math.hypot(px - cx, py - cy, pz - cz);
}

const RIGID_TARGET_ROLES = ['hand_r', 'hand_l', 'head', 'chest', 'hips'] as const;

function matchRigidPartToBone(
  rp: RigidPart,
  bones: SkeletonBoneFit[],
  landmarks: Landmarks
): string {
  const wristR = landmarks.points.wrist_r.pos;
  const wristL = landmarks.points.wrist_l.pos;
  const headTop = landmarks.points.head_top.pos;
  const chin = landmarks.points.chin_neck.pos;
  const headMid: [number, number, number] = [
    (headTop[0] + chin[0]) * 0.5,
    (headTop[1] + chin[1]) * 0.5,
    (headTop[2] + chin[2]) * 0.5,
  ];
  const dWristR = Math.hypot(rp.center[0] - wristR[0], rp.center[1] - wristR[1], rp.center[2] - wristR[2]);
  const dWristL = Math.hypot(rp.center[0] - wristL[0], rp.center[1] - wristL[1], rp.center[2] - wristL[2]);
  const dHead = Math.hypot(rp.center[0] - headMid[0], rp.center[1] - headMid[1], rp.center[2] - headMid[2]);

  // If rigid part is clearly a held weapon/shield near hands, prefer hand_r / hand_l
  const minHandDist = Math.min(dWristR, dWristL);
  if (minHandDist < 0.45 && minHandDist <= dHead * 1.15) {
    return dWristR <= dWristL ? 'hand_r' : 'hand_l';
  }
  if (dHead < 0.35 && rp.center[1] >= chin[1]) {
    return 'head';
  }

  let bestRole = 'hand_r';
  let bestDist = Infinity;
  for (const role of RIGID_TARGET_ROLES) {
    const b = bones.find((x) => x.name === role);
    if (!b) continue;
    const d = pointToSegmentDist(
      rp.center[0],
      rp.center[1],
      rp.center[2],
      b.head[0],
      b.head[1],
      b.head[2],
      b.tail[0],
      b.tail[1],
      b.tail[2]
    );
    if (d < bestDist) {
      bestDist = d;
      bestRole = role;
    }
  }
  return bestRole;
}

/** Canonical spatial vertex welding using an open-addressed typed hash table (respects componentId boundaries when split) */
function weldPositionsSpatial(
  positions: Float32Array,
  vertexCount: number,
  eps: number,
  componentIds?: Int32Array | null
): { canonCount: number; vertToCanon: Int32Array; canonRep: Int32Array } {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  for (let i = 0; i < vertexCount; i++) {
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
  }
  const invEps = 1 / Math.max(1e-6, eps);
  const cap = nextPow2(Math.max(16, vertexCount * 2));
  const mask = cap - 1;
  const heads = new Int32Array(cap).fill(-1);
  const next = new Int32Array(vertexCount).fill(-1);
  const qx = new Int32Array(vertexCount);
  const qy = new Int32Array(vertexCount);
  const qz = new Int32Array(vertexCount);
  const qc = new Int32Array(vertexCount);
  const vertToCanon = new Int32Array(vertexCount);
  const canonRepList: number[] = [];

  for (let i = 0; i < vertexCount; i++) {
    const ix = Math.round((positions[i * 3] - minX) * invEps);
    const iy = Math.round((positions[i * 3 + 1] - minY) * invEps);
    const iz = Math.round((positions[i * 3 + 2] - minZ) * invEps);
    const ic = componentIds ? componentIds[i] : 0;
    qx[i] = ix;
    qy[i] = iy;
    qz[i] = iz;
    qc[i] = ic;
    const h =
      ((Math.imul(ix, 73856093) ^
        Math.imul(iy, 19349663) ^
        Math.imul(iz, 83492791) ^
        Math.imul(ic, 2654435761)) >>>
        0) &
      mask;
    let cur = heads[h];
    let repCanon = -1;
    while (cur !== -1) {
      if (qx[cur] === ix && qy[cur] === iy && qz[cur] === iz && qc[cur] === ic) {
        repCanon = vertToCanon[cur];
        break;
      }
      cur = next[cur];
    }
    if (repCanon === -1) {
      repCanon = canonRepList.length;
      canonRepList.push(i);
      next[i] = heads[h];
      heads[h] = i;
    }
    vertToCanon[i] = repCanon;
  }

  return {
    canonCount: canonRepList.length,
    vertToCanon,
    canonRep: Int32Array.from(canonRepList),
  };
}

/** Minimal binary min-heap for fast Dijkstra on occupied voxels (zero-alloc Float64) */
class MinHeap {
  private nodes: Int32Array;
  private keys: Float64Array;
  public size = 0;
  public lastNode = 0;
  public lastKey = 0;

  constructor(capacity: number) {
    this.nodes = new Int32Array(capacity);
    this.keys = new Float64Array(capacity);
  }

  public clear() {
    this.size = 0;
  }

  public push(node: number, key: number) {
    let i = this.size++;
    if (i >= this.nodes.length) {
      const nextN = new Int32Array(this.nodes.length * 2);
      const nextK = new Float64Array(this.keys.length * 2);
      nextN.set(this.nodes);
      nextK.set(this.keys);
      this.nodes = nextN;
      this.keys = nextK;
    }
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.keys[p] <= key) break;
      this.nodes[i] = this.nodes[p];
      this.keys[i] = this.keys[p];
      i = p;
    }
    this.nodes[i] = node;
    this.keys[i] = key;
  }

  public pop(): boolean {
    if (this.size === 0) return false;
    this.lastNode = this.nodes[0];
    this.lastKey = this.keys[0];
    const last = --this.size;
    if (last > 0) {
      const lastNode = this.nodes[last];
      const lastKey = this.keys[last];
      let i = 0;
      const half = last >> 1;
      while (i < half) {
        let child = (i << 1) + 1;
        const right = child + 1;
        if (right < last && this.keys[right] < this.keys[child]) {
          child = right;
        }
        if (lastKey <= this.keys[child]) break;
        this.nodes[i] = this.nodes[child];
        this.keys[i] = this.keys[child];
        i = child;
      }
      this.nodes[i] = lastNode;
      this.keys[i] = lastKey;
    }
    return true;
  }
}

/** Anatomical classification of a deforming bone index for hard isolation guards */
type BoneZone =
  | 'hips'
  | 'spine'
  | 'chest'
  | 'neck'
  | 'head'
  | 'arm_l'
  | 'arm_r'
  | 'leg_l'
  | 'leg_r'
  | 'root';

function classifyBoneZone(name: string): BoneZone {
  if (name === 'root') return 'root';
  if (name === 'hips') return 'hips';
  if (name === 'spine') return 'spine';
  if (name === 'chest') return 'chest';
  if (name === 'neck') return 'neck';
  if (name === 'head') return 'head';
  if (name === 'shoulder_l' || name === 'upper_arm_l' || name === 'forearm_l' || name === 'hand_l') {
    return 'arm_l';
  }
  if (name === 'shoulder_r' || name === 'upper_arm_r' || name === 'forearm_r' || name === 'hand_r') {
    return 'arm_r';
  }
  if (name === 'thigh_l' || name === 'shin_l' || name === 'foot_l') return 'leg_l';
  if (name === 'thigh_r' || name === 'shin_r' || name === 'foot_r') return 'leg_r';
  return 'hips';
}

function getArmsDownInnerSepX(
  py: number,
  landmarks: Landmarks,
  height: number,
  bodyHalfTorsoW: number
): number {
  const lm = landmarks.points;
  const symX = landmarks.symmetryPlaneX;
  const shY = (lm.shoulder_l.pos[1] + lm.shoulder_r.pos[1]) * 0.5;
  const elY = (lm.elbow_l.pos[1] + lm.elbow_r.pos[1]) * 0.5;
  const wrY = (lm.wrist_l.pos[1] + lm.wrist_r.pos[1]) * 0.5;

  const shHalf = Math.abs(lm.shoulder_l.pos[0] - lm.shoulder_r.pos[0]) * 0.5;
  const elHalf = (Math.abs(lm.elbow_l.pos[0] - symX) + Math.abs(lm.elbow_r.pos[0] - symX)) * 0.5;
  const wrHalf = (Math.abs(lm.wrist_l.pos[0] - symX) + Math.abs(lm.wrist_r.pos[0] - symX)) * 0.5;

  let armCenterHalf = elHalf;
  if (py >= elY) {
    const t = clamp((py - elY) / Math.max(1e-4, shY - elY), 0, 1);
    armCenterHalf = elHalf + (shHalf - elHalf) * t;
  } else if (py >= wrY) {
    const t = clamp((py - wrY) / Math.max(1e-4, elY - wrY), 0, 1);
    armCenterHalf = wrHalf + (elHalf - wrHalf) * t;
  } else {
    armCenterHalf = wrHalf;
  }

  return clamp(
    Math.max(bodyHalfTorsoW * 0.96, armCenterHalf - height * 0.034),
    height * 0.06,
    armCenterHalf * 0.90
  );
}

function isZoneAllowedForPoint(
  zone: BoneZone,
  boneName: string,
  px: number,
  py: number,
  pz: number,
  landmarks: Landmarks,
  height: number,
  bodyHalfTorsoW: number,
  compClass: 0 | 1 | 2 | 3 = 0, // 0=neutral/shared, 1=kitbash arm_l, 2=kitbash arm_r, 3=kitbash central torso/pelvis
  hasDedicatedArmsL = false,
  hasDedicatedArmsR = false
): boolean {
  const lm = landmarks.points;
  const symX = landmarks.symmetryPlaneX;
  const crotchY = lm.crotch.pos[1];
  const chinY = lm.chin_neck.pos[1];
  const shoulderY = (lm.shoulder_l.pos[1] + lm.shoulder_r.pos[1]) * 0.5;
  const wristAvgY = (lm.wrist_l.pos[1] + lm.wrist_r.pos[1]) * 0.5;
  const kneeY = (lm.knee_l.pos[1] + lm.knee_r.pos[1]) * 0.5;
  const ankleY = (lm.ankle_l.pos[1] + lm.ankle_r.pos[1]) * 0.5;
  const hipY = lm.hip_center.pos[1];
  const armTol = Math.max(height * 0.035, bodyHalfTorsoW * 0.72);
  const shoulderDistL = Math.hypot(px - lm.shoulder_l.pos[0], py - lm.shoulder_l.pos[1], pz - lm.shoulder_l.pos[2]);
  const shoulderDistR = Math.hypot(px - lm.shoulder_r.pos[0], py - lm.shoulder_r.pos[1], pz - lm.shoulder_r.pos[2]);

  const wristL = lm.wrist_l.pos;
  const wristR = lm.wrist_r.pos;
  const isArmsDown = landmarks.poseType === 'arms_down';

  if (zone === 'root') return false;

  // Component-level isolation on multi-component kitbash rigs (arms_down capsules)
  if (compClass === 1) {
    return zone === 'arm_l';
  }
  if (compClass === 2) {
    return zone === 'arm_r';
  }
  if (compClass === 3 && (zone === 'leg_l' || zone === 'leg_r')) {
    return false;
  }
  if (hasDedicatedArmsL && zone === 'arm_l') {
    return false;
  }
  if (hasDedicatedArmsR && zone === 'arm_r') {
    return false;
  }

  if (zone === 'head') {
    return py >= shoulderY + 0.015 * height;
  }

  if (zone === 'neck') {
    return py >= shoulderY - 0.045 * height;
  }

  if (zone === 'leg_l') {
    if (py < crotchY - 0.025 * height && px < symX - 0.025 * height) return false;
    if (py > hipY + 0.08 * height) return false;
    if (boneName === 'shin_l' && py > kneeY + 0.07 * height) return false;
    if (boneName === 'foot_l' && py > ankleY + 0.06 * height) return false;
    return true;
  }
  if (zone === 'leg_r') {
    if (py < crotchY - 0.025 * height && px > symX + 0.025 * height) return false;
    if (py > hipY + 0.08 * height) return false;
    if (boneName === 'shin_r' && py > kneeY + 0.07 * height) return false;
    if (boneName === 'foot_r' && py > ankleY + 0.06 * height) return false;
    return true;
  }

  if (zone === 'arm_l') {
    if (px < symX - 0.005 * height) return false;
    if (py > chinY + 0.03 * height) return false;
    if (isArmsDown) {
      if (py < wristAvgY - height * 0.22) return false;
      if ((boneName === 'forearm_l' || boneName === 'hand_l') && py > lm.elbow_l.pos[1] + height * 0.04) {
        return false;
      }
      if (boneName === 'hand_l' && py > lm.wrist_l.pos[1] + height * 0.05) {
        return false;
      }
    } else {
      if (py < crotchY - 0.06 * height) return false;
      if (pz < Math.min(wristL[2], lm.shoulder_l.pos[2]) - 0.16 * height) return false;
      if (boneName === 'upper_arm_l' || boneName === 'forearm_l' || boneName === 'hand_l') {
        const shX = lm.shoulder_l.pos[0];
        if (boneName === 'upper_arm_l' && px < shX - height * 0.065 && shoulderDistL > height * 0.09) {
          return false;
        }
        if ((boneName === 'forearm_l' || boneName === 'hand_l') && px < lm.elbow_l.pos[0] - height * 0.05) {
          return false;
        }
      }
    }
    if (boneName === 'shoulder_l' && px < symX + armTol * 0.15 && shoulderDistL > height * 0.12) {
      return false;
    }
    return true;
  }

  if (zone === 'arm_r') {
    if (px > symX + 0.005 * height) return false;
    if (py > chinY + 0.03 * height) return false;
    if (isArmsDown) {
      if (py < wristAvgY - height * 0.22) return false;
      if ((boneName === 'forearm_r' || boneName === 'hand_r') && py > lm.elbow_r.pos[1] + height * 0.04) {
        return false;
      }
      if (boneName === 'hand_r' && py > lm.wrist_r.pos[1] + height * 0.05) {
        return false;
      }
    } else {
      if (py < crotchY - 0.06 * height) return false;
      if (pz < Math.min(wristR[2], lm.shoulder_r.pos[2]) - 0.16 * height) return false;
      if (boneName === 'upper_arm_r' || boneName === 'forearm_r' || boneName === 'hand_r') {
        const shX = lm.shoulder_r.pos[0];
        if (boneName === 'upper_arm_r' && px > shX + height * 0.065 && shoulderDistR > height * 0.09) {
          return false;
        }
        if ((boneName === 'forearm_r' || boneName === 'hand_r') && px > lm.elbow_r.pos[0] + height * 0.05) {
          return false;
        }
      }
    }
    if (boneName === 'shoulder_r' && px > symX - armTol * 0.15 && shoulderDistR > height * 0.12) {
      return false;
    }
    return true;
  }

  if (zone === 'hips') {
    if (py > shoulderY - 0.03 * height) return false;
    if (!isArmsDown && (px > lm.shoulder_l.pos[0] + height * 0.05 || px < lm.shoulder_r.pos[0] - height * 0.05)) {
      return false;
    }
    return true;
  }

  if (zone === 'spine' || zone === 'chest') {
    if (py < crotchY - 0.05 * height || py > chinY + 0.06 * height) return false;
    if (!isArmsDown && (px > lm.shoulder_l.pos[0] + height * 0.05 || px < lm.shoulder_r.pos[0] - height * 0.05)) {
      return false;
    }
    return true;
  }

  return true;
}

/**
 * S6 Automatic Geodesic Skinning:
 * Computes voxel geodesic distances from each deforming bone across occupied body voxels
 * (with arms_down & anatomical boundaries), blends weights with hardness exponent p,
 * runs distance-weighted edge smoothing, and binds detached RigidParts 100% to their target bone.
 */
export function computeGeodesicSkinMath(input: {
  positions: Float32Array;
  indices: Uint32Array | null;
  vertexComponentIds: Int32Array | null;
  rigidParts: RigidPart[];
  skeletonFit: SkeletonFit;
  landmarks: Landmarks;
  options?: SkinOptions;
}): SkinResult {
  const t0 = performance.now();
  const { positions, indices, vertexComponentIds, rigidParts, skeletonFit, landmarks } = input;
  const opts = input.options ?? {};
  const hardness = clamp(opts.hardness ?? 3, 1, 5);
  const smoothIterations = Math.round(clamp(opts.smoothIterations ?? 3, 0, 6));
  const voxelResolution = Math.round(clamp(opts.voxelResolution ?? 40, 20, 56));
  const timeBudgetMs = Math.max(500, opts.timeBudgetMs ?? 9000);

  const vertexCount = Math.floor(positions.length / 3);
  const bones = skeletonFit.bones;
  const boneNames = bones.map((b) => b.name);
  const boneCount = bones.length;
  const outIndices = new Uint16Array(vertexCount * 4);
  const outWeights = new Float32Array(vertexCount * 4);

  if (vertexCount === 0 || boneCount === 0) {
    return {
      indices: outIndices,
      weights: outWeights,
      boneNames,
      vertexCount,
      rigidPartBindings: [],
      voxelDims: [1, 1, 1],
      budgetFallbackTriggered: false,
      hardnessUsed: hardness,
      smoothIterationsUsed: smoothIterations,
      stats: {
        maxInfluences: 0,
        invalidVertexCount: vertexCount,
        vertsWithBleed: 0,
        constraintVertexCount: 0,
        ms: 0,
      },
    };
  }

  // 1. Identify RigidPart component IDs and compute rigid bindings
  const rigidCompToBoneIdx = new Map<number, number>();
  const rigidPartBindings: RigidPartBinding[] = [];
  for (const rp of rigidParts) {
    const role = matchRigidPartToBone(rp, bones, landmarks);
    const bIdx = Math.max(0, boneNames.indexOf(role));
    rigidCompToBoneIdx.set(rp.componentId, bIdx);
    rigidPartBindings.push({
      partId: rp.id,
      partName: rp.name,
      componentId: rp.componentId,
      boneRole: role,
      vertexCount: rp.vertexCount,
      triangleCount: rp.triangleCount,
    });
  }

  // 2. Measure body bounds (excluding rigid parts)
  let bMinX = Infinity, bMinY = Infinity, bMinZ = Infinity;
  let bMaxX = -Infinity, bMaxY = -Infinity, bMaxZ = -Infinity;
  const isRigidVert = new Uint8Array(vertexCount);
  for (let i = 0; i < vertexCount; i++) {
    const cid = vertexComponentIds ? vertexComponentIds[i] : 0;
    if (rigidCompToBoneIdx.has(cid)) {
      isRigidVert[i] = 1;
      continue;
    }
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];
    if (x < bMinX) bMinX = x;
    if (x > bMaxX) bMaxX = x;
    if (y < bMinY) bMinY = y;
    if (y > bMaxY) bMaxY = y;
    if (z < bMinZ) bMinZ = z;
    if (z > bMaxZ) bMaxZ = z;
  }
  if (!Number.isFinite(bMinY)) {
    bMinX = bMinY = bMinZ = -1;
    bMaxX = bMaxY = bMaxZ = 1;
  }

  const sx = Math.max(0.05, bMaxX - bMinX);
  const sy = Math.max(0.1, bMaxY - bMinY);
  const sz = Math.max(0.05, bMaxZ - bMinZ);
  const height = sy;
  const maxDim = Math.max(sx, sy, sz);
  const voxelSize = maxDim / Math.max(12, voxelResolution - 2);
  const pad = voxelSize * 1.5;
  const gMinX = bMinX - pad;
  const gMinY = bMinY - pad;
  const gMinZ = bMinZ - pad;

  // 3. Spatial welding (preserves componentId boundaries) & component stats
  const { canonCount, vertToCanon, canonRep } = weldPositionsSpatial(
    positions,
    vertexCount,
    Math.max(1e-4, height * 1e-4),
    vertexComponentIds
  );

  const canonIsRigid = new Uint8Array(canonCount);
  const compCounts = new Map<number, number>();
  const compStats = new Map<
    number,
    { sumX: number; minX: number; maxX: number; minY: number; maxY: number; count: number }
  >();
  let nonRigidVertCount = 0;
  for (let c = 0; c < canonCount; c++) {
    const rv = canonRep[c];
    if (isRigidVert[rv]) {
      canonIsRigid[c] = 1;
      continue;
    }
    nonRigidVertCount++;
    const cid = vertexComponentIds ? vertexComponentIds[rv] : 0;
    compCounts.set(cid, (compCounts.get(cid) ?? 0) + 1);
    const x = positions[rv * 3];
    const y = positions[rv * 3 + 1];
    let st = compStats.get(cid);
    if (!st) {
      st = { sumX: 0, minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, count: 0 };
      compStats.set(cid, st);
    }
    st.sumX += x;
    if (x < st.minX) st.minX = x;
    if (x > st.maxX) st.maxX = x;
    if (y < st.minY) st.minY = y;
    if (y > st.maxY) st.maxY = y;
    st.count++;
  }

  let maxCompVerts = 0;
  for (const cnt of compCounts.values()) {
    if (cnt > maxCompVerts) maxCompVerts = cnt;
  }
  const dominantCompRatio = nonRigidVertCount > 0 ? maxCompVerts / nonRigidVertCount : 1;

  const torsoHalfW = Math.max(
    height * 0.075,
    Math.abs(landmarks.points.shoulder_l.pos[0] - landmarks.points.shoulder_r.pos[0]) * 0.42
  );
  const symX = landmarks.symmetryPlaneX;
  const shoulderAvgY = (landmarks.points.shoulder_l.pos[1] + landmarks.points.shoulder_r.pos[1]) * 0.5;
  const crotchY = landmarks.points.crotch.pos[1];
  const chinY = landmarks.points.chin_neck.pos[1];
  const isArmsDown = landmarks.poseType === 'arms_down';

  // Classify whole kitbash sub-components in multi-component rigs
  const compClassMap = new Map<number, 0 | 1 | 2 | 3>();
  let hasDedicatedArmsL = false;
  let hasDedicatedArmsR = false;
  if (dominantCompRatio < 0.9) {
    for (const [cid, st] of compStats) {
      const meanX = st.sumX / Math.max(1, st.count);
      const isArmHeight = st.minY >= crotchY - height * 0.14 && st.maxY <= chinY + height * 0.04;
      if (isArmsDown && isArmHeight && meanX > symX + torsoHalfW * 0.90) {
        compClassMap.set(cid, 1);
        hasDedicatedArmsL = true;
      } else if (isArmsDown && isArmHeight && meanX < symX - torsoHalfW * 0.90) {
        compClassMap.set(cid, 2);
        hasDedicatedArmsR = true;
      } else if (st.minX < symX - height * 0.025 && st.maxX > symX + height * 0.025) {
        compClassMap.set(cid, 3);
      } else {
        compClassMap.set(cid, 0);
      }
    }
  }

  const triCount = indices ? Math.floor(indices.length / 3) : Math.floor(vertexCount / 3);
  const boneZones = boneNames.map(classifyBoneZone);

  // Build unique canonical mesh adjacency graph (used for surface geodesic & smoothing)
  const meshAdj: number[][] = Array.from({ length: canonCount }, () => []);
  const meshAdjDist: number[][] = Array.from({ length: canonCount }, () => []);
  const rSmooth = Math.max(0.015, height * 0.04);
  const minDiffuseLen = Math.max(0.0012, height * 0.0007);
  const smoothEdgeA: number[] = [];
  const smoothEdgeB: number[] = [];
  const smoothEdgeW: number[] = [];
  {
    const seenEdge = new Set<number>();
    const addMeshEdge = (u: number, v: number) => {
      if (u === v) return;
      const key = u < v ? u * canonCount + v : v * canonCount + u;
      if (seenEdge.has(key)) return;
      seenEdge.add(key);
      const ru = canonRep[u];
      const rv = canonRep[v];
      const dx = positions[ru * 3] - positions[rv * 3];
      const dy = positions[ru * 3 + 1] - positions[rv * 3 + 1];
      const dz = positions[ru * 3 + 2] - positions[rv * 3 + 2];
      const dSq = dx * dx + dy * dy + dz * dz;
      const d = Math.sqrt(dSq);
      meshAdj[u].push(v);
      meshAdjDist[u].push(d);
      meshAdj[v].push(u);
      meshAdjDist[v].push(d);

      // Guard only genuine split-leg gaps well below crotch (never block hips centerline edges like x=0 <-> 0.02m)
      const splitLegGap =
        positions[ru * 3 + 1] < crotchY - height * 0.04 &&
        positions[rv * 3 + 1] < crotchY - height * 0.04 &&
        (positions[ru * 3] - symX) * (positions[rv * 3] - symX) < -((height * 0.015) ** 2);
      if (!splitLegGap && smoothIterations > 0) {
        // Inverse-length diffusion weight ensures micro-bevel triangles (2mm) diffuse cleanly without cliffs
        const w = clamp(rSmooth / Math.max(d, minDiffuseLen), 0.15, 36.0);
        smoothEdgeA.push(u);
        smoothEdgeB.push(v);
        smoothEdgeW.push(w);
      }
    };
    for (let t = 0; t < triCount; t++) {
      const a = vertToCanon[indices ? indices[t * 3] : t * 3];
      const b = vertToCanon[indices ? indices[t * 3 + 1] : t * 3 + 1];
      const c = vertToCanon[indices ? indices[t * 3 + 2] : t * 3 + 2];
      if (canonIsRigid[a] || canonIsRigid[b] || canonIsRigid[c]) continue;
      addMeshEdge(a, b);
      addMeshEdge(b, c);
      addMeshEdge(c, a);
    }
  }

  // 4. Geodesic solver:
  //    - Single cohesive mesh (dominantCompRatio >= 0.90 & canonCount <= 65000): pinned-seed surface Dijkstra
  //    - Multi-component kitbash or ultra-dense (>65k verts): 18-neighbor voxel Dijkstra
  const useSurfaceGeodesic = dominantCompRatio >= 0.9 && canonCount <= 65000 && smoothEdgeA.length > 0;
  let budgetFallbackTriggered = false;

  // Voxel dimensions reported even in surface mode
  const nx = useSurfaceGeodesic
    ? voxelResolution
    : clamp(Math.ceil((sx + pad * 2) / voxelSize) + 1, 6, 64);
  const ny = useSurfaceGeodesic
    ? voxelResolution
    : clamp(Math.ceil((sy + pad * 2) / voxelSize) + 1, 6, 64);
  const nz = useSurfaceGeodesic
    ? voxelResolution
    : clamp(Math.ceil((sz + pad * 2) / voxelSize) + 1, 6, 64);
  const totalVoxels = nx * ny * nz;

  const canonBoneDists = useSurfaceGeodesic
    ? new Float64Array(boneCount * canonCount).fill(Infinity)
    : null;

  let occCount = 0;
  let occBoneDists: Float64Array | null = null;
  let gridToOcc: Int32Array | null = null;

  if (useSurfaceGeodesic && canonBoneDists) {
    const settled = new Uint8Array(canonCount);
    const heap = new MinHeap(Math.max(64, canonCount));
    const maxPropDist = height * 1.05;

    for (let bi = 0; bi < boneCount; bi++) {
      if (performance.now() - t0 > timeBudgetMs * 0.72) {
        budgetFallbackTriggered = true;
        break;
      }
      const zone = boneZones[bi];
      if (zone === 'root') continue;

      const b = bones[bi];
      const distOff = bi * canonCount;
      heap.clear();
      settled.fill(0);

      // Pin ONLY the closest surface vertex per sample point along the bone shaft so air gaps (coat <-> hand) never jump
      for (let s = 0; s <= 5; s++) {
        const f = s / 5;
        const px = b.head[0] + (b.tail[0] - b.head[0]) * f;
        const py = b.head[1] + (b.tail[1] - b.head[1]) * f;
        const pz = b.head[2] + (b.tail[2] - b.head[2]) * f;
        let bestC = -1;
        let bestD = Infinity;
        for (let c = 0; c < canonCount; c++) {
          if (canonIsRigid[c]) continue;
          const rv = canonRep[c];
          const vx = positions[rv * 3];
          if ((zone === 'arm_l' || zone === 'leg_l') && vx < symX - height * 0.015) continue;
          if ((zone === 'arm_r' || zone === 'leg_r') && vx > symX + height * 0.015) continue;
          const d = Math.hypot(vx - px, positions[rv * 3 + 1] - py, positions[rv * 3 + 2] - pz);
          if (d < bestD) {
            bestD = d;
            bestC = c;
          }
        }
        if (bestC >= 0 && bestD < canonBoneDists[distOff + bestC]) {
          canonBoneDists[distOff + bestC] = bestD;
          heap.push(bestC, bestD);
        }
      }

      while (heap.pop()) {
        const u = heap.lastNode;
        const du = heap.lastKey;
        if (settled[u]) continue;
        settled[u] = 1;
        if (du > maxPropDist) break;

        const uAdj = meshAdj[u];
        const uDist = meshAdjDist[u];
        for (let k = 0; k < uAdj.length; k++) {
          const v = uAdj[k];
          if (settled[v]) continue;
          const nd = du + uDist[k];
          if (nd + 1e-9 < canonBoneDists[distOff + v]) {
            canonBoneDists[distOff + v] = nd;
            heap.push(v, nd);
          }
        }
      }
    }
  } else {
    // Voxel geodesic path (multi-component kitbash or ultra-dense >65k canonical vertices)
    const voxelOcc = new Uint8Array(totalVoxels);
    const markVoxelCoord = (x: number, y: number, z: number) => {
      const ix = Math.floor((x - gMinX) / voxelSize);
      const iy = Math.floor((y - gMinY) / voxelSize);
      const iz = Math.floor((z - gMinZ) / voxelSize);
      if (ix >= 0 && ix < nx && iy >= 0 && iy < ny && iz >= 0 && iz < nz) {
        voxelOcc[(iy * nz + iz) * nx + ix] = 1;
      }
    };

    for (let c = 0; c < canonCount; c++) {
      if (canonIsRigid[c]) continue;
      const vi = canonRep[c];
      markVoxelCoord(positions[vi * 3], positions[vi * 3 + 1], positions[vi * 3 + 2]);
    }

    const triStep = triCount > 60000 ? Math.floor(triCount / 60000) : 1;
    for (let t = 0; t < triCount; t += triStep) {
      const a = indices ? indices[t * 3] : t * 3;
      const b = indices ? indices[t * 3 + 1] : t * 3 + 1;
      const c = indices ? indices[t * 3 + 2] : t * 3 + 2;
      if (isRigidVert[a]) continue;
      const ax = positions[a * 3], ay = positions[a * 3 + 1], az = positions[a * 3 + 2];
      const bx = positions[b * 3], by = positions[b * 3 + 1], bz = positions[b * 3 + 2];
      const cx = positions[c * 3], cy = positions[c * 3 + 1], cz = positions[c * 3 + 2];
      const maxEdge = Math.max(
        Math.hypot(bx - ax, by - ay, bz - az),
        Math.hypot(cx - bx, cy - by, cz - bz),
        Math.hypot(ax - cx, ay - cy, az - cz)
      );
      const steps = Math.min(8, Math.max(1, Math.ceil(maxEdge / voxelSize)));
      for (let s = 1; s < steps; s++) {
        const f = s / steps;
        const inv = 1 - f;
        markVoxelCoord(ax * inv + bx * f, ay * inv + by * f, az * inv + bz * f);
        markVoxelCoord(bx * inv + cx * f, by * inv + cy * f, bz * inv + cz * f);
        markVoxelCoord(cx * inv + ax * f, cy * inv + ay * f, cz * inv + az * f);
      }
      markVoxelCoord((ax + bx + cx) / 3, (ay + by + cy) / 3, (az + bz + cz) / 3);
    }

    for (let bi = 0; bi < boneCount; bi++) {
      const b = bones[bi];
      if (b.name === 'root') continue;
      const steps = Math.max(3, Math.ceil(b.length / (voxelSize * 0.7)));
      for (let s = 0; s <= steps; s++) {
        const f = s / steps;
        markVoxelCoord(
          b.head[0] + (b.tail[0] - b.head[0]) * f,
          b.head[1] + (b.tail[1] - b.head[1]) * f,
          b.head[2] + (b.tail[2] - b.head[2]) * f
        );
      }
    }

    const dilatedOcc = new Uint8Array(voxelOcc);
    for (let y = 1; y < ny - 1; y++) {
      for (let z = 1; z < nz - 1; z++) {
        let minOccX = nx;
        let maxOccX = -1;
        const rowBase = (y * nz + z) * nx;
        for (let x = 0; x < nx; x++) {
          if (voxelOcc[rowBase + x]) {
            if (x < minOccX) minOccX = x;
            if (x > maxOccX) maxOccX = x;
          }
        }
        if (maxOccX - minOccX >= 2 && maxOccX - minOccX <= Math.ceil((height * 0.25) / voxelSize)) {
          const yMeters = gMinY + (y + 0.5) * voxelSize;
          if (yMeters > crotchY + height * 0.03 && yMeters < shoulderAvgY + height * 0.28) {
            for (let x = minOccX; x <= maxOccX; x++) {
              dilatedOcc[rowBase + x] = 1;
            }
          }
        }
      }
    }

    gridToOcc = new Int32Array(totalVoxels).fill(-1);
    const occCentersX: number[] = [];
    const occCentersY: number[] = [];
    const occCentersZ: number[] = [];
    const occGridIds: number[] = [];

    for (let vid = 0; vid < totalVoxels; vid++) {
      if (!dilatedOcc[vid]) continue;
      gridToOcc[vid] = occGridIds.length;
      occGridIds.push(vid);
      const ix = vid % nx;
      const rem = (vid - ix) / nx;
      const iz = rem % nz;
      const iy = (rem - iz) / nz;
      occCentersX.push(gMinX + (ix + 0.5) * voxelSize);
      occCentersY.push(gMinY + (iy + 0.5) * voxelSize);
      occCentersZ.push(gMinZ + (iz + 0.5) * voxelSize);
    }
    occCount = occGridIds.length;

    const DIRS: [number, number, number, number][] = [
      [1, 0, 0, voxelSize],
      [-1, 0, 0, voxelSize],
      [0, 1, 0, voxelSize],
      [0, -1, 0, voxelSize],
      [0, 0, 1, voxelSize],
      [0, 0, -1, voxelSize],
      [1, 1, 0, voxelSize * 1.4142],
      [-1, 1, 0, voxelSize * 1.4142],
      [1, -1, 0, voxelSize * 1.4142],
      [-1, -1, 0, voxelSize * 1.4142],
      [1, 0, 1, voxelSize * 1.4142],
      [-1, 0, 1, voxelSize * 1.4142],
      [1, 0, -1, voxelSize * 1.4142],
      [-1, 0, -1, voxelSize * 1.4142],
      [0, 1, 1, voxelSize * 1.4142],
      [0, -1, 1, voxelSize * 1.4142],
      [0, 1, -1, voxelSize * 1.4142],
      [0, -1, -1, voxelSize * 1.4142],
    ];

    occBoneDists = new Float64Array(boneCount * occCount).fill(Infinity);
    const settled = new Uint8Array(occCount);
    const heap = new MinHeap(Math.max(64, occCount));

    for (let bi = 0; bi < boneCount; bi++) {
      if (performance.now() - t0 > timeBudgetMs * 0.72) {
        budgetFallbackTriggered = true;
        break;
      }
      const zone = boneZones[bi];
      if (zone === 'root') continue;

      const b = bones[bi];
      const distArrOffset = bi * occCount;
      heap.clear();
      settled.fill(0);

      const seedThresh = Math.max(voxelSize * 1.45, b.length * 0.14);
      let seedCount = 0;
      let bestSeedOcc = -1;
      let bestSeedDist = Infinity;

      for (let oi = 0; oi < occCount; oi++) {
        const d = pointToSegmentDist(
          occCentersX[oi],
          occCentersY[oi],
          occCentersZ[oi],
          b.head[0],
          b.head[1],
          b.head[2],
          b.tail[0],
          b.tail[1],
          b.tail[2]
        );
        if (d < bestSeedDist) {
          bestSeedDist = d;
          bestSeedOcc = oi;
        }
        if (d <= seedThresh) {
          occBoneDists[distArrOffset + oi] = d;
          heap.push(oi, d);
          seedCount++;
        }
      }
      if (seedCount === 0 && bestSeedOcc >= 0) {
        occBoneDists[distArrOffset + bestSeedOcc] = bestSeedDist;
        heap.push(bestSeedOcc, bestSeedDist);
      }

      const maxPropDist = height * 0.95;

      while (heap.pop()) {
        const u = heap.lastNode;
        const du = heap.lastKey;
        if (settled[u]) continue;
        settled[u] = 1;
        if (du > maxPropDist) break;

        const uVid = occGridIds[u];
        const ux = uVid % nx;
        const uRem = (uVid - ux) / nx;
        const uz = uRem % nz;
        const uy = (uRem - uz) / nz;
        const uPosX = occCentersX[u];
        const uPosY = occCentersY[u];

        for (let di = 0; di < DIRS.length; di++) {
          const [dx, dy, dz, stepDist] = DIRS[di];
          const vx = ux + dx;
          const vy = uy + dy;
          const vz = uz + dz;
          if (vx < 0 || vx >= nx || vy < 0 || vy >= ny || vz < 0 || vz >= nz) continue;
          const vVid = (vy * nz + vz) * nx + vx;
          const v = gridToOcc[vVid];
          if (v < 0 || settled[v]) continue;

          const vPosX = occCentersX[v];
          const vPosY = occCentersY[v];

          if ((zone === 'leg_l' || zone === 'leg_r') && uPosY < crotchY && vPosY < crotchY) {
            if (Math.sign(uPosX - symX) !== Math.sign(vPosX - symX) && Math.abs(vPosX - uPosX) > 0) {
              continue;
            }
          }
          if (isArmsDown && uPosY < shoulderAvgY - height * 0.04 && vPosY < shoulderAvgY - height * 0.04) {
            const uSep = getArmsDownInnerSepX(uPosY, landmarks, height, torsoHalfW);
            const vSep = getArmsDownInnerSepX(vPosY, landmarks, height, torsoHalfW);
            const uOuter = Math.abs(uPosX - symX) > uSep;
            const vOuter = Math.abs(vPosX - symX) > vSep;
            if (uOuter !== vOuter) continue;
          }

          const nd = du + stepDist;
          if (nd + 1e-9 < occBoneDists[distArrOffset + v]) {
            occBoneDists[distArrOffset + v] = nd;
            heap.push(v, nd);
          }
        }
      }
    }
  }

  // 5. Assign full-channel shift-invariant weights per canonical vertex
  const canonIdx = new Uint16Array(canonCount * 4);
  const canonW = new Float32Array(canonCount * 4);
  const curW = new Float32Array(canonCount * boneCount);
  const scaleFalloff = Math.max(0.038, height * 0.052);
  const hipsFallbackIdx = Math.max(0, boneNames.indexOf('hips'));
  let constraintVertexCount = 0;

  const boneGeoD = new Float64Array(boneCount);

  for (let c = 0; c < canonCount; c++) {
    if (canonIsRigid[c]) {
      const repV = canonRep[c];
      const cid = vertexComponentIds ? vertexComponentIds[repV] : 0;
      const bIdx = rigidCompToBoneIdx.get(cid) ?? Math.max(0, boneNames.indexOf('hand_r'));
      canonIdx[c * 4] = bIdx;
      canonW[c * 4] = 1;
      continue;
    }

    const repV = canonRep[c];
    const px = positions[repV * 3];
    const py = positions[repV * 3 + 1];
    const pz = positions[repV * 3 + 2];
    const cid = vertexComponentIds ? vertexComponentIds[repV] : 0;
    const compClass = compClassMap.get(cid) ?? 0;

    let oi = -1;
    let gx = 0, gy = 0, gz = 0;
    if (!useSurfaceGeodesic && gridToOcc) {
      gx = clamp(Math.floor((px - gMinX) / voxelSize), 0, nx - 1);
      gy = clamp(Math.floor((py - gMinY) / voxelSize), 0, ny - 1);
      gz = clamp(Math.floor((pz - gMinZ) / voxelSize), 0, nz - 1);
      oi = gridToOcc[(gy * nz + gz) * nx + gx];
    }

    let constraintActive = false;
    let dMin = Infinity;
    const midDist = Math.abs(px - symX);
    const isRearAppendage =
      pz < Math.min(landmarks.points.knee_l.pos[2], landmarks.points.hip_center.pos[2]) - height * 0.14;

    for (let bi = 0; bi < boneCount; bi++) {
      const zone = boneZones[bi];
      if (zone === 'root') {
        boneGeoD[bi] = Infinity;
        continue;
      }

      if (
        !isZoneAllowedForPoint(
          zone,
          boneNames[bi],
          px,
          py,
          pz,
          landmarks,
          height,
          torsoHalfW,
          compClass,
          hasDedicatedArmsL,
          hasDedicatedArmsR
        )
      ) {
        constraintActive = true;
        boneGeoD[bi] = Infinity;
        continue;
      }

      const b = bones[bi];
      const segD = pointToSegmentDist(
        px,
        py,
        pz,
        b.head[0],
        b.head[1],
        b.head[2],
        b.tail[0],
        b.tail[1],
        b.tail[2]
      );

      let geoD = segD;
      if (useSurfaceGeodesic && canonBoneDists && !budgetFallbackTriggered) {
        const surfD = canonBoneDists[bi * canonCount + c];
        geoD = Number.isFinite(surfD) ? Math.max(segD, surfD) : segD + height * 0.35;
      } else if (!budgetFallbackTriggered && occBoneDists && gridToOcc && oi >= 0) {
        const voxelGeoD = occBoneDists[bi * occCount + oi];
        if (Number.isFinite(voxelGeoD)) {
          geoD = Math.max(segD, voxelGeoD);
        } else {
          let bestNbr = Infinity;
          for (const [dx, dy, dz] of [
            [1, 0, 0],
            [-1, 0, 0],
            [0, 1, 0],
            [0, -1, 0],
            [0, 0, 1],
            [0, 0, -1],
          ] as const) {
            const nxI = gx + dx, nyI = gy + dy, nzI = gz + dz;
            if (nxI < 0 || nxI >= nx || nyI < 0 || nyI >= ny || nzI < 0 || nzI >= nz) continue;
            const nOi = gridToOcc[(nyI * nz + nzI) * nx + nxI];
            if (nOi >= 0) {
              const nd = occBoneDists[bi * occCount + nOi];
              if (nd < bestNbr) bestNbr = nd;
            }
          }
          geoD = Number.isFinite(bestNbr) ? Math.max(segD, bestNbr + voxelSize * 0.5) : segD + height * 0.45;
        }
      }

      // Smoothly favor hips across crotch midline & hips/spine on rear tail/cape appendages
      if (zone === 'hips' && midDist < height * 0.045 && py >= crotchY - height * 0.09 && py <= crotchY + height * 0.14) {
        geoD *= 0.48;
      } else if ((zone === 'leg_l' || zone === 'leg_r') && midDist < height * 0.025 && py >= crotchY - height * 0.06) {
        geoD += (height * 0.025 - midDist) * 2.5;
      }
      if (isRearAppendage) {
        if (zone === 'hips' || zone === 'spine') {
          geoD *= 0.48;
        } else if (zone === 'leg_l' || zone === 'leg_r' || zone === 'arm_l' || zone === 'arm_r') {
          geoD += height * 0.25;
        }
      }

      boneGeoD[bi] = geoD;
      if (geoD < dMin) dMin = geoD;
    }

    if (constraintActive) constraintVertexCount++;

    const base = c * boneCount;
    if (!Number.isFinite(dMin)) {
      let bestB = hipsFallbackIdx;
      let bestD = Infinity;
      for (let bi = 0; bi < boneCount; bi++) {
        if (boneZones[bi] === 'root') continue;
        const b = bones[bi];
        const d = pointToSegmentDist(px, py, pz, b.head[0], b.head[1], b.head[2], b.tail[0], b.tail[1], b.tail[2]);
        if (d < bestD) {
          bestD = d;
          bestB = bi;
        }
      }
      curW[base + bestB] = 1;
      continue;
    }

    // Shift-invariant distance-difference falloff so distant limbs/capes never 6-way tie
    let wSum = 0;
    const expPow = hardness * 1.1;
    for (let bi = 0; bi < boneCount; bi++) {
      const gd = boneGeoD[bi];
      if (!Number.isFinite(gd)) continue;
      const delta = Math.max(0, gd - dMin);
      const val = Math.pow(scaleFalloff / (delta + scaleFalloff), expPow);
      curW[base + bi] = val;
      wSum += val;
    }
    if (wSum > 1e-12) {
      const invSum = 1 / wSum;
      for (let bi = 0; bi < boneCount; bi++) curW[base + bi] *= invSum;
    } else {
      curW[base + hipsFallbackIdx] = 1;
    }
  }

  // 6. Symmetrize first (BEFORE final diffusion smoothing so unmatched asymmetric vertices never leave micro-edge cliffs)
  if (canonCount > 0) {
    if (Math.abs(landmarks.symmetryPlaneX) < height * 0.2) {
      const mirrorMap = boneNames.map((n) => {
        if (n.endsWith('_l')) return boneNames.indexOf(`${n.slice(0, -2)}_r`);
        if (n.endsWith('_r')) return boneNames.indexOf(`${n.slice(0, -2)}_l`);
        return boneNames.indexOf(n);
      });
      const symCell = Math.max(0.008, height * 0.012);
      const leftGrid = new Map<string, number[]>();
      const kFn = (ix: number, iy: number, iz: number) => `${ix},${iy},${iz}`;
      for (let c = 0; c < canonCount; c++) {
        if (canonIsRigid[c]) continue;
        const rv = canonRep[c];
        const x = positions[rv * 3];
        if (x > symX + height * 0.015) {
          const k = kFn(
            Math.round(x / symCell),
            Math.round(positions[rv * 3 + 1] / symCell),
            Math.round(positions[rv * 3 + 2] / symCell)
          );
          let arr = leftGrid.get(k);
          if (!arr) {
            arr = [];
            leftGrid.set(k, arr);
          }
          if (arr.length < 6) arr.push(c);
        }
      }
      const maxSq = (height * 0.01) ** 2;
      const tmpAvg = new Float32Array(boneCount);
      for (let c = 0; c < canonCount; c++) {
        if (canonIsRigid[c]) continue;
        const rv = canonRep[c];
        const x = positions[rv * 3];
        if (x >= symX - height * 0.015) continue;
        const y = positions[rv * 3 + 1];
        const z = positions[rv * 3 + 2];
        const mx = 2 * symX - x;
        const cx = Math.round(mx / symCell);
        const cy = Math.round(y / symCell);
        const cz = Math.round(z / symCell);
        let bestC = -1;
        let bestSq = maxSq;
        for (let dx = -1; dx <= 1; dx++) {
          for (let dy = -1; dy <= 1; dy++) {
            for (let dz = -1; dz <= 1; dz++) {
              const cand = leftGrid.get(kFn(cx + dx, cy + dy, cz + dz));
              if (!cand) continue;
              for (const lc of cand) {
                const lv = canonRep[lc];
                const dSq =
                  (positions[lv * 3] - mx) ** 2 +
                  (positions[lv * 3 + 1] - y) ** 2 +
                  (positions[lv * 3 + 2] - z) ** 2;
                if (dSq < bestSq) {
                  bestSq = dSq;
                  bestC = lc;
                }
              }
            }
          }
        }
        if (bestC >= 0) {
          const rBase = c * boneCount;
          const lBase = bestC * boneCount;
          for (let bi = 0; bi < boneCount; bi++) {
            const mbi = mirrorMap[bi];
            tmpAvg[bi] = mbi >= 0 ? (curW[rBase + bi] + curW[lBase + mbi]) * 0.5 : curW[rBase + bi];
          }
          for (let bi = 0; bi < boneCount; bi++) {
            const mbi = mirrorMap[bi];
            curW[rBase + bi] = tmpAvg[bi];
            if (mbi >= 0) curW[lBase + mbi] = tmpAvg[bi];
          }
        }
      }
    }

    if (smoothIterations > 0 && smoothEdgeA.length > 0) {
      const accumW = new Float32Array(canonCount * boneCount);
      const weightGain = new Float32Array(canonCount);
      const effectivePasses = smoothIterations + 12;
      const blendFactor = 0.70;

      for (let iter = 0; iter < effectivePasses; iter++) {
        accumW.fill(0);
        weightGain.fill(0);

        for (let ei = 0; ei < smoothEdgeA.length; ei++) {
          const u = smoothEdgeA[ei];
          const v = smoothEdgeB[ei];
          const w = smoothEdgeW[ei];
          const uBase = u * boneCount;
          const vBase = v * boneCount;
          for (let bi = 0; bi < boneCount; bi++) {
            accumW[uBase + bi] += curW[vBase + bi] * w;
            accumW[vBase + bi] += curW[uBase + bi] * w;
          }
          weightGain[u] += w;
          weightGain[v] += w;
        }

        for (let c = 0; c < canonCount; c++) {
          if (canonIsRigid[c]) continue;
          const g = weightGain[c];
          if (g <= 1e-6) continue;
          const repV = canonRep[c];
          const px = positions[repV * 3];
          const base = c * boneCount;
          let sum = 0;
          for (let bi = 0; bi < boneCount; bi++) {
            const bZone = boneZones[bi];
            if (bZone === 'root') continue;
            if (bZone === 'arm_l' && px < symX - 0.015 * height) continue;
            if (bZone === 'arm_r' && px > symX + 0.015 * height) continue;
            const val = curW[base + bi] * (1 - blendFactor) + (accumW[base + bi] / g) * blendFactor;
            curW[base + bi] = val;
            sum += val;
          }
          if (sum > 1e-6) {
            const inv = 1 / sum;
            for (let bi = 0; bi < boneCount; bi++) curW[base + bi] *= inv;
          }
        }
      }
    }

    // Final single top-4 truncation per canonical vertex
    for (let c = 0; c < canonCount; c++) {
      if (canonIsRigid[c]) continue;
      const base = c * boneCount;
      const bestB = [0, 0, 0, 0];
      const bestV = [0, 0, 0, 0];
      for (let bi = 0; bi < boneCount; bi++) {
        if (boneZones[bi] === 'root') continue;
        const val = curW[base + bi];
        if (val > bestV[3]) {
          let slot = 3;
          while (slot > 0 && val > bestV[slot - 1]) {
            bestV[slot] = bestV[slot - 1];
            bestB[slot] = bestB[slot - 1];
            slot--;
          }
          bestV[slot] = val;
          bestB[slot] = bi;
        }
      }
      const s = bestV[0] + bestV[1] + bestV[2] + bestV[3];
      if (s > 1e-6) {
        const inv = 1 / s;
        for (let k = 0; k < 4; k++) {
          canonIdx[c * 4 + k] = bestV[k] > 0 ? bestB[k] : 0;
          canonW[c * 4 + k] = bestV[k] * inv;
        }
      }
    }
  }

  // 7. Write final normalized vertex weights & compute validation stats
  let maxInfluences = 0;
  let invalidVertexCount = 0;
  for (let v = 0; v < vertexCount; v++) {
    let i0: number, i1: number, i2: number, i3: number;
    let w0: number, w1: number, w2: number, w3: number;
    if (isRigidVert[v]) {
      const cid = vertexComponentIds ? vertexComponentIds[v] : 0;
      i0 = rigidCompToBoneIdx.get(cid) ?? Math.max(0, boneNames.indexOf('hand_r'));
      i1 = i2 = i3 = 0;
      w0 = 1;
      w1 = w2 = w3 = 0;
    } else {
      const c = vertToCanon[v];
      i0 = canonIdx[c * 4];
      i1 = canonIdx[c * 4 + 1];
      i2 = canonIdx[c * 4 + 2];
      i3 = canonIdx[c * 4 + 3];
      w0 = canonW[c * 4];
      w1 = canonW[c * 4 + 1];
      w2 = canonW[c * 4 + 2];
      w3 = canonW[c * 4 + 3];
    }

    const sum = w0 + w1 + w2 + w3;
    if (!Number.isFinite(sum) || Math.abs(sum - 1) > 1e-3) {
      invalidVertexCount++;
    } else if (sum > 0) {
      const inv = 1 / sum;
      w0 *= inv;
      w1 *= inv;
      w2 *= inv;
      w3 *= inv;
    }

    let inf = 0;
    if (w0 > 1e-5) inf++;
    if (w1 > 1e-5) inf++;
    if (w2 > 1e-5) inf++;
    if (w3 > 1e-5) inf++;
    if (inf > maxInfluences) maxInfluences = inf;

    const base = v * 4;
    outIndices[base] = i0;
    outIndices[base + 1] = i1;
    outIndices[base + 2] = i2;
    outIndices[base + 3] = i3;
    outWeights[base] = w0;
    outWeights[base + 1] = w1;
    outWeights[base + 2] = w2;
    outWeights[base + 3] = w3;
  }

  // Count any distant bleed candidates on arm_l/arm_r bones across torso midline
  let vertsWithBleed = 0;
  const armLBones = new Set(
    ['upper_arm_l', 'forearm_l', 'hand_l'].map((n) => boneNames.indexOf(n)).filter((x) => x >= 0)
  );
  for (let v = 0; v < vertexCount; v++) {
    if (isRigidVert[v]) continue;
    const px = positions[v * 3];
    if (px < symX - height * 0.02) {
      const base = v * 4;
      for (let k = 0; k < 4; k++) {
        if (armLBones.has(outIndices[base + k]) && outWeights[base + k] > 0.02) {
          vertsWithBleed++;
          break;
        }
      }
    }
  }

  return {
    indices: outIndices,
    weights: outWeights,
    boneNames,
    vertexCount,
    rigidPartBindings,
    voxelDims: [nx, ny, nz],
    budgetFallbackTriggered,
    hardnessUsed: hardness,
    smoothIterationsUsed: smoothIterations,
    stats: {
      maxInfluences,
      invalidVertexCount,
      vertsWithBleed,
      constraintVertexCount,
      ms: Number((performance.now() - t0).toFixed(2)),
    },
  };
}

/**
 * Map a single vertex's bone weight w in [0, 1] to an RGB heatmap color
 * (0 = slate-blue, 0.25 = cyan, 0.5 = green, 0.75 = amber, 1 = red).
 */
export function computeWeightHeatmapColors(
  skinIndices: Uint16Array,
  skinWeights: Float32Array,
  boneIdx: number,
  vertexCount: number
): Float32Array {
  const colors = new Float32Array(vertexCount * 3);
  for (let v = 0; v < vertexCount; v++) {
    let w = 0;
    if (boneIdx >= 0) {
      const base = v * 4;
      for (let k = 0; k < 4; k++) {
        if (skinIndices[base + k] === boneIdx) {
          w += skinWeights[base + k];
        }
      }
    }
    w = clamp(w, 0, 1);
    let r = 0.12;
    let g = 0.2;
    let b = 0.42;
    if (w <= 0.001) {
      // keep slate blue
    } else if (w < 0.25) {
      const t = w / 0.25;
      r = 0.12 + (0.05 - 0.12) * t;
      g = 0.2 + (0.72 - 0.2) * t;
      b = 0.42 + (0.85 - 0.42) * t;
    } else if (w < 0.5) {
      const t = (w - 0.25) / 0.25;
      r = 0.05 + (0.18 - 0.05) * t;
      g = 0.72 + (0.86 - 0.72) * t;
      b = 0.85 + (0.36 - 0.85) * t;
    } else if (w < 0.75) {
      const t = (w - 0.5) / 0.25;
      r = 0.18 + (0.98 - 0.18) * t;
      g = 0.86 + (0.75 - 0.86) * t;
      b = 0.36 + (0.14 - 0.36) * t;
    } else {
      const t = (w - 0.75) / 0.25;
      r = 0.98 + (0.96 - 0.98) * t;
      g = 0.75 + (0.18 - 0.75) * t;
      b = 0.14 + (0.18 - 0.14) * t;
    }
    colors[v * 3] = r;
    colors[v * 3 + 1] = g;
    colors[v * 3 + 2] = b;
  }
  return colors;
}

function getMirrorBoneIndex(boneNames: string[], boneIdx: number): number {
  const name = boneNames[boneIdx];
  if (!name) return boneIdx;
  if (name.endsWith('_l')) {
    const mirror = boneNames.indexOf(`${name.slice(0, -2)}_r`);
    return mirror >= 0 ? mirror : boneIdx;
  }
  if (name.endsWith('_r')) {
    const mirror = boneNames.indexOf(`${name.slice(0, -2)}_l`);
    return mirror >= 0 ? mirror : boneIdx;
  }
  return boneIdx;
}

function normalizeTop4(weightsMap: Map<number, number>): {
  idx: [number, number, number, number];
  w: [number, number, number, number];
} {
  const entries = [...weightsMap.entries()]
    .filter(([, val]) => Number.isFinite(val) && val > 1e-6)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4);

  const idx: [number, number, number, number] = [0, 0, 0, 0];
  const w: [number, number, number, number] = [0, 0, 0, 0];
  const sum = entries.reduce((acc, e) => acc + e[1], 0);
  if (sum <= 1e-9) {
    w[0] = 1;
    return { idx, w };
  }
  for (let i = 0; i < entries.length; i++) {
    idx[i] = entries[i][0];
    w[i] = entries[i][1] / sum;
  }
  return { idx, w };
}

/**
 * P5 Minimal Weight Paint brush stroke: Add / Subtract / Smooth on target bone (+ optional X mirror).
 * Mutates skinIndices & skinWeights in-place, keeps <= 4 normalized influences, and returns undo deltas.
 */
export function applyWeightPaintStrokeMath(params: {
  positions: Float32Array;
  meshIndices: Uint32Array | null;
  skinIndices: Uint16Array;
  skinWeights: Float32Array;
  boneNames: string[];
  targetBoneIndex: number;
  hitPoint: [number, number, number];
  tool: WeightPaintTool;
  radiusMeters: number;
  strength: number;
  mirrorX?: boolean;
}): WeightPaintDelta[] {
  const {
    positions,
    meshIndices,
    skinIndices,
    skinWeights,
    boneNames,
    targetBoneIndex,
    hitPoint,
    tool,
    radiusMeters,
    strength,
    mirrorX = false,
  } = params;

  const vertexCount = Math.floor(positions.length / 3);
  const radius = Math.max(0.01, radiusMeters);
  const str = clamp(strength, 0.01, 1);
  if (targetBoneIndex < 0 || targetBoneIndex >= boneNames.length || vertexCount === 0) {
    return [];
  }

  // Snapshot pre-stroke weights for neighbors during Smooth
  const origIndices = tool === 'smooth' ? new Uint16Array(skinIndices) : null;
  const origWeights = tool === 'smooth' ? new Float32Array(skinWeights) : null;

  // Build vertex neighbor map lazily only if Smooth is used
  let neighbors: Map<number, number[]> | null = null;
  if (tool === 'smooth' && meshIndices && meshIndices.length >= 3) {
    neighbors = new Map();
    const triCount = Math.floor(meshIndices.length / 3);
    const addEdge = (a: number, b: number) => {
      let la = neighbors!.get(a);
      if (!la) {
        la = [];
        neighbors!.set(a, la);
      }
      if (!la.includes(b)) la.push(b);
    };
    for (let t = 0; t < triCount; t++) {
      const a = meshIndices[t * 3];
      const b = meshIndices[t * 3 + 1];
      const c = meshIndices[t * 3 + 2];
      addEdge(a, b);
      addEdge(b, a);
      addEdge(b, c);
      addEdge(c, b);
      addEdge(c, a);
      addEdge(a, c);
    }
  }

  const mirrorBoneIdx = getMirrorBoneIndex(boneNames, targetBoneIndex);
  const strokes: { center: [number, number, number]; boneIdx: number }[] = [
    { center: hitPoint, boneIdx: targetBoneIndex },
  ];
  if (mirrorX) {
    strokes.push({
      center: [-hitPoint[0], hitPoint[1], hitPoint[2]],
      boneIdx: mirrorBoneIdx,
    });
  }

  const deltaByVertex = new Map<number, WeightPaintDelta>();

  for (const stroke of strokes) {
    const [hx, hy, hz] = stroke.center;
    const boneIdx = stroke.boneIdx;

    for (let v = 0; v < vertexCount; v++) {
      const dx = positions[v * 3] - hx;
      const dy = positions[v * 3 + 1] - hy;
      const dz = positions[v * 3 + 2] - hz;
      const d = Math.hypot(dx, dy, dz);
      if (d > radius) continue;

      const falloff = Math.pow(1 - d / radius, 1.5) * str;
      if (falloff <= 1e-4) continue;

      const base = v * 4;
      const prevI: [number, number, number, number] = [
        skinIndices[base],
        skinIndices[base + 1],
        skinIndices[base + 2],
        skinIndices[base + 3],
      ];
      const prevW: [number, number, number, number] = [
        skinWeights[base],
        skinWeights[base + 1],
        skinWeights[base + 2],
        skinWeights[base + 3],
      ];

      const wMap = new Map<number, number>();
      for (let k = 0; k < 4; k++) {
        if (prevW[k] > 1e-6) {
          wMap.set(prevI[k], (wMap.get(prevI[k]) ?? 0) + prevW[k]);
        }
      }

      if (tool === 'add') {
        const cur = wMap.get(boneIdx) ?? 0;
        const nextVal = clamp(cur + falloff * 0.5, 0, 1);
        const remainBudget = Math.max(0, 1 - nextVal);
        let otherSum = 0;
        for (const [bi, val] of wMap) {
          if (bi !== boneIdx) otherSum += val;
        }
        if (otherSum > 1e-6) {
          const factor = remainBudget / otherSum;
          for (const [bi, val] of wMap) {
            if (bi !== boneIdx) wMap.set(bi, val * factor);
          }
        }
        wMap.set(boneIdx, nextVal);
      } else if (tool === 'subtract') {
        const cur = wMap.get(boneIdx) ?? 0;
        if (cur <= 1e-6) continue;
        const nextVal = Math.max(0, cur - falloff * 0.5);
        const removed = cur - nextVal;
        wMap.set(boneIdx, nextVal);
        let otherSum = 0;
        for (const [bi, val] of wMap) {
          if (bi !== boneIdx) otherSum += val;
        }
        if (otherSum > 1e-6) {
          const factor = (otherSum + removed) / otherSum;
          for (const [bi, val] of wMap) {
            if (bi !== boneIdx) wMap.set(bi, val * factor);
          }
        } else {
          // If vertex was 100% bound to boneIdx, shift subtracted weight to hips/chest
          const fallbackIdx = Math.max(0, boneNames.indexOf('hips'));
          if (fallbackIdx !== boneIdx) {
            wMap.set(fallbackIdx, removed);
          } else {
            wMap.set(boneIdx, 1);
          }
        }
      } else if (tool === 'smooth' && origIndices && origWeights) {
        const nbList = neighbors?.get(v) ?? [];
        if (nbList.length === 0) continue;
        const avgMap = new Map<number, number>();
        for (const nb of nbList) {
          const nBase = nb * 4;
          for (let k = 0; k < 4; k++) {
            const nw = origWeights[nBase + k];
            if (nw > 1e-6) {
              const nbi = origIndices[nBase + k];
              avgMap.set(nbi, (avgMap.get(nbi) ?? 0) + nw / nbList.length);
            }
          }
        }
        const blend = clamp(falloff * 0.65, 0, 1);
        const allBones = new Set([...wMap.keys(), ...avgMap.keys()]);
        for (const bi of allBones) {
          const cv = wMap.get(bi) ?? 0;
          const av = avgMap.get(bi) ?? 0;
          wMap.set(bi, cv * (1 - blend) + av * blend);
        }
      }

      const norm = normalizeTop4(wMap);
      skinIndices[base] = norm.idx[0];
      skinIndices[base + 1] = norm.idx[1];
      skinIndices[base + 2] = norm.idx[2];
      skinIndices[base + 3] = norm.idx[3];
      skinWeights[base] = norm.w[0];
      skinWeights[base + 1] = norm.w[1];
      skinWeights[base + 2] = norm.w[2];
      skinWeights[base + 3] = norm.w[3];

      const existing = deltaByVertex.get(v);
      if (existing) {
        existing.nextIndices = norm.idx;
        existing.nextWeights = norm.w;
      } else {
        deltaByVertex.set(v, {
          vertexIndex: v,
          prevIndices: prevI,
          prevWeights: prevW,
          nextIndices: norm.idx,
          nextWeights: norm.w,
        });
      }
    }
  }

  return Array.from(deltaByVertex.values());
}

/** Restore exact bitwise skin indices/weights from recorded brush deltas */
export function applyWeightDelta(
  skinIndices: Uint16Array,
  skinWeights: Float32Array,
  deltas: WeightPaintDelta[],
  mode: 'undo' | 'redo'
) {
  for (const d of deltas) {
    const base = d.vertexIndex * 4;
    const idx = mode === 'undo' ? d.prevIndices : d.nextIndices;
    const w = mode === 'undo' ? d.prevWeights : d.nextWeights;
    skinIndices[base] = idx[0];
    skinIndices[base + 1] = idx[1];
    skinIndices[base + 2] = idx[2];
    skinIndices[base + 3] = idx[3];
    skinWeights[base] = w[0];
    skinWeights[base + 1] = w[1];
    skinWeights[base + 2] = w[2];
    skinWeights[base + 3] = w[3];
  }
}
