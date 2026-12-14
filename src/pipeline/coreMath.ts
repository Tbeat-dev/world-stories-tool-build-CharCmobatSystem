import type {
  AppendageInfo,
  AxisDirection,
  NormalizeOptions,
  ProportionProfile,
  SliceProfile,
  UnitScaleGuess,
} from './types';

export interface RigidPartMath {
  id: string;
  name: string;
  componentId: number;
  vertexCount: number;
  triangleCount: number;
  triangleIndices: Uint32Array;
  volume: number;
  volumeRatio: number;
  min: [number, number, number];
  max: [number, number, number];
  center: [number, number, number];
}

export interface ComponentSplitResult {
  vertexComponentIds: Int32Array;
  mainComponentId: number;
  totalVolume: number;
  rigidParts: RigidPartMath[];
  componentCount: number;
  majorComponentCount?: number;
}

export interface NormalizeMathResult {
  positions: Float32Array;
  normals: Float32Array | null;
  matrixElements: number[];
  rawMin: [number, number, number];
  rawMax: [number, number, number];
  rawSize: [number, number, number];
  guessedUnit: UnitScaleGuess;
  unitApplied: UnitScaleGuess;
  unitToMeterScale: number;
  upAxisDetected: AxisDirection;
  upConfidence: number;
  facingConfidence: number;
  scaleFactor: number;
  heightMeters: number;
  feetCenterXZ: [number, number];
  minY: number;
  needsOrientationConfirm: boolean;
}

export interface BodyAnalysisLiteMath {
  min: [number, number, number];
  max: [number, number, number];
  size: [number, number, number];
  slices: SliceProfile[];
  poseType: 'T' | 'A' | 'arms_down' | 'other';
  proportion: ProportionProfile;
  headRatio: number;
  coreMask: Uint8Array;
  appendages: AppendageInfo[];
  symmetryScore: number;
}

export interface CapsuleFitMath {
  radius: number;
  height: number;
  centerXZ: [number, number];
  offsetY: number;
  halfSegment: number;
  center: [number, number, number];
  hurtboxes: {
    name: 'head' | 'torso' | 'legs' | 'arms';
    radius: number;
    height: number;
    center: [number, number, number];
  }[];
  containedRatio: number;
  oversizeRatio: number;
  bboxComparison: {
    radius: number;
    height: number;
    center: [number, number, number];
  };
  coreVertexCount: number;
  excludedVertexCount: number;
  clamped: boolean;
  clampRangeMeters: [number, number];
  proportion: ProportionProfile;
}

function nextPow2(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function percentileSorted(sorted: Float64Array | number[], count: number, p: number): number {
  if (count <= 0) return 0;
  if (count === 1) return sorted[0];
  const idx = clamp(p, 0, 1) * (count - 1);
  const lo = Math.floor(idx);
  const hi = Math.min(count - 1, lo + 1);
  const t = idx - lo;
  return sorted[lo] * (1 - t) + sorted[hi] * t;
}

export function medianValues(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return percentileSorted(sorted, sorted.length, 0.5);
}

/**
 * Pure TypedArray connected-component analyzer + rigid accessory detector.
 * Marks components with volume < 5% of total and not touching the main body as RigidParts.
 */
export function analyzeComponentsMath(
  positions: Float32Array,
  indices: Uint32Array
): ComponentSplitResult {
  const vertexCount = Math.floor(positions.length / 3);
  const triCount = Math.floor(indices.length / 3);

  if (vertexCount === 0 || triCount === 0) {
    return {
      vertexComponentIds: new Int32Array(vertexCount),
      mainComponentId: 0,
      totalVolume: 0,
      rigidParts: [],
      componentCount: 0,
    };
  }

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < vertexCount; i++) {
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  const diag = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) || 1;
  const invWeld = 1 / Math.max(1e-7, diag * 1e-4);

  // Fast spatial welding hash table (zero string allocations)
  const cap = nextPow2(Math.max(16, vertexCount * 2));
  const mask = cap - 1;
  const heads = new Int32Array(cap).fill(-1);
  const next = new Int32Array(vertexCount).fill(-1);
  const qx = new Int32Array(vertexCount);
  const qy = new Int32Array(vertexCount);
  const qz = new Int32Array(vertexCount);
  const canonical = new Int32Array(vertexCount);

  for (let i = 0; i < vertexCount; i++) {
    const ix = Math.round((positions[i * 3] - minX) * invWeld);
    const iy = Math.round((positions[i * 3 + 1] - minY) * invWeld);
    const iz = Math.round((positions[i * 3 + 2] - minZ) * invWeld);
    qx[i] = ix;
    qy[i] = iy;
    qz[i] = iz;
    const h = ((Math.imul(ix, 73856093) ^ Math.imul(iy, 19349663) ^ Math.imul(iz, 83492791)) >>> 0) & mask;
    let cur = heads[h];
    let rep = -1;
    while (cur !== -1) {
      if (qx[cur] === ix && qy[cur] === iy && qz[cur] === iz) {
        rep = cur;
        break;
      }
      cur = next[cur];
    }
    if (rep === -1) {
      next[i] = heads[h];
      heads[h] = i;
      canonical[i] = i;
    } else {
      canonical[i] = rep;
    }
  }

  // Union-Find on canonical vertices
  const uf = new Int32Array(vertexCount);
  const rank = new Uint8Array(vertexCount);
  for (let i = 0; i < vertexCount; i++) uf[i] = i;

  const find = (x: number): number => {
    let root = x;
    while (uf[root] !== root) root = uf[root];
    let cur = x;
    while (cur !== root) {
      const p = uf[cur];
      uf[cur] = root;
      cur = p;
    }
    return root;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    if (rank[ra] < rank[rb]) uf[ra] = rb;
    else if (rank[ra] > rank[rb]) uf[rb] = ra;
    else {
      uf[rb] = ra;
      rank[ra]++;
    }
  };

  for (let t = 0; t < triCount; t++) {
    const a = canonical[indices[t * 3]];
    const b = canonical[indices[t * 3 + 1]];
    const c = canonical[indices[t * 3 + 2]];
    if (a < vertexCount && b < vertexCount) union(a, b);
    if (b < vertexCount && c < vertexCount) union(b, c);
  }

  // Assign dense component IDs
  const rootToComp = new Map<number, number>();
  const vertComp = new Int32Array(vertexCount);
  for (let i = 0; i < vertexCount; i++) {
    const r = find(canonical[i]);
    let cid = rootToComp.get(r);
    if (cid === undefined) {
      cid = rootToComp.size;
      rootToComp.set(r, cid);
    }
    vertComp[i] = cid;
  }

  const compCount = rootToComp.size;
  if (compCount <= 1) {
    return {
      vertexComponentIds: vertComp,
      mainComponentId: 0,
      totalVolume: (maxX - minX) * (maxY - minY) * (maxZ - minZ),
      rigidParts: [],
      componentCount: compCount,
    };
  }

  const compMinX = new Float64Array(compCount).fill(Infinity);
  const compMinY = new Float64Array(compCount).fill(Infinity);
  const compMinZ = new Float64Array(compCount).fill(Infinity);
  const compMaxX = new Float64Array(compCount).fill(-Infinity);
  const compMaxY = new Float64Array(compCount).fill(-Infinity);
  const compMaxZ = new Float64Array(compCount).fill(-Infinity);
  const compVertCounts = new Int32Array(compCount);
  const compTriCounts = new Int32Array(compCount);
  const compSignedVol = new Float64Array(compCount);

  for (let i = 0; i < vertexCount; i++) {
    const c = vertComp[i];
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];
    if (x < compMinX[c]) compMinX[c] = x;
    if (x > compMaxX[c]) compMaxX[c] = x;
    if (y < compMinY[c]) compMinY[c] = y;
    if (y > compMaxY[c]) compMaxY[c] = y;
    if (z < compMinZ[c]) compMinZ[c] = z;
    if (z > compMaxZ[c]) compMaxZ[c] = z;
    compVertCounts[c]++;
  }

  for (let t = 0; t < triCount; t++) {
    const i0 = indices[t * 3];
    const i1 = indices[t * 3 + 1];
    const i2 = indices[t * 3 + 2];
    const c = vertComp[i0];
    compTriCounts[c]++;

    const ax = positions[i0 * 3] - compMinX[c];
    const ay = positions[i0 * 3 + 1] - compMinY[c];
    const az = positions[i0 * 3 + 2] - compMinZ[c];
    const bx = positions[i1 * 3] - compMinX[c];
    const by = positions[i1 * 3 + 1] - compMinY[c];
    const bz = positions[i1 * 3 + 2] - compMinZ[c];
    const cx = positions[i2 * 3] - compMinX[c];
    const cy = positions[i2 * 3 + 1] - compMinY[c];
    const cz = positions[i2 * 3 + 2] - compMinZ[c];

    const v = ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
    compSignedVol[c] += v / 6;
  }

  const compVolumes = new Float64Array(compCount);
  let totalVolume = 0;
  let mainComponentId = 0;
  let maxVolume = -1;

  for (let c = 0; c < compCount; c++) {
    const boxVol =
      Math.max(1e-9, compMaxX[c] - compMinX[c]) *
      Math.max(1e-9, compMaxY[c] - compMinY[c]) *
      Math.max(1e-9, compMaxZ[c] - compMinZ[c]);
    const signed = Math.abs(compSignedVol[c]);
    // Open shells can have near-zero signed volume; blend conservatively with bbox volume
    const vol = signed > boxVol * 0.02 ? signed : boxVol * 0.35;
    compVolumes[c] = vol;
    totalVolume += vol;
    if (vol > maxVolume) {
      maxVolume = vol;
      mainComponentId = c;
    }
  }

  // Build spatial grid of triangle edge/interior samples across all components < 5% (and main body)
  // so multi-part limbs touching transitively (torso <-> hips <-> thigh <-> shin <-> foot) stay part of body,
  // while genuinely detached floating parts (< 5% volume) become RigidParts.
  const gridCell = Math.max(1e-5, diag * 0.0045);
  const encodeCell = (gx: number, gy: number, gz: number) =>
    ((gx + 1024) & 0x7ff) | (((gy + 1024) & 0x7ff) << 11) | (((gz + 1024) & 0x3ff) << 22);

  // Map cell key -> first component seen (connects genuinely touching/intersecting components in O(N))
  const cellOwner = new Map<number, number>();
  const adj: Set<number>[] = Array.from({ length: compCount }, () => new Set<number>());

  const registerPoint = (c: number, px: number, py: number, pz: number) => {
    const gx = Math.floor((px - minX) / gridCell);
    const gy = Math.floor((py - minY) / gridCell);
    const gz = Math.floor((pz - minZ) / gridCell);
    const key = encodeCell(gx, gy, gz);
    const prev = cellOwner.get(key);
    if (prev === undefined) {
      cellOwner.set(key, c);
    } else if (prev !== c) {
      adj[c].add(prev);
      adj[prev].add(c);
    }
  };

  // Sample vertices and edge/interior steps along triangles (handles long low-poly capsule edges overlapping joints)
  const triSampleStep = triCount > 30000 ? Math.floor(triCount / 30000) : 1;
  for (let t = 0; t < triCount; t += triSampleStep) {
    const i0 = indices[t * 3];
    const i1 = indices[t * 3 + 1];
    const i2 = indices[t * 3 + 2];
    const c = vertComp[i0];
    const ax = positions[i0 * 3], ay = positions[i0 * 3 + 1], az = positions[i0 * 3 + 2];
    const bx = positions[i1 * 3], by = positions[i1 * 3 + 1], bz = positions[i1 * 3 + 2];
    const cx = positions[i2 * 3], cy = positions[i2 * 3 + 1], cz = positions[i2 * 3 + 2];

    registerPoint(c, ax, ay, az);
    registerPoint(c, bx, by, bz);
    registerPoint(c, cx, cy, cz);
    registerPoint(c, (ax + bx + cx) / 3, (ay + by + cy) / 3, (az + bz + cz) / 3);
    const maxEdge = Math.max(
      Math.hypot(bx - ax, by - ay, bz - az),
      Math.hypot(cx - bx, cy - by, cz - bz),
      Math.hypot(ax - cx, ay - cy, az - cz)
    );
    const steps = Math.min(12, Math.max(1, Math.ceil(maxEdge / gridCell)));
    for (let s = 1; s < steps; s++) {
      const f = s / steps;
      const inv = 1 - f;
      registerPoint(c, ax * inv + bx * f, ay * inv + by * f, az * inv + bz * f);
      registerPoint(c, bx * inv + cx * f, by * inv + cy * f, bz * inv + cz * f);
      registerPoint(c, cx * inv + ax * f, cy * inv + ay * f, cz * inv + az * f);
    }
  }

  // BFS from mainComponentId (plus any >= 5% major components) to find all body-connected parts
  const connectedToBody = new Uint8Array(compCount);
  const bfsQueue: number[] = [];
  for (let c = 0; c < compCount; c++) {
    const ratio = totalVolume > 0 ? compVolumes[c] / totalVolume : 0;
    if (c === mainComponentId || ratio >= 0.05) {
      connectedToBody[c] = 1;
      bfsQueue.push(c);
    }
  }
  while (bfsQueue.length > 0) {
    const cur = bfsQueue.pop()!;
    for (const nb of adj[cur]) {
      if (!connectedToBody[nb]) {
        connectedToBody[nb] = 1;
        bfsQueue.push(nb);
      }
    }
  }

  const rigidCompIds = new Set<number>();
  for (let c = 0; c < compCount; c++) {
    if (!connectedToBody[c]) {
      rigidCompIds.add(c);
    }
  }

  const rigidParts: RigidPartMath[] = [];
  if (rigidCompIds.size > 0) {
    const triLists = new Map<number, number[]>();
    for (const c of rigidCompIds) triLists.set(c, []);
    for (let t = 0; t < triCount; t++) {
      const c = vertComp[indices[t * 3]];
      const list = triLists.get(c);
      if (list) list.push(t);
    }

    let idx = 1;
    for (const c of rigidCompIds) {
      const tris = triLists.get(c) ?? [];
      rigidParts.push({
        id: `rigid_${idx}`,
        name: `Phụ kiện tách rời #${idx}`,
        componentId: c,
        vertexCount: compVertCounts[c],
        triangleCount: compTriCounts[c],
        triangleIndices: Uint32Array.from(tris),
        volume: compVolumes[c],
        volumeRatio: totalVolume > 0 ? compVolumes[c] / totalVolume : 0,
        min: [compMinX[c], compMinY[c], compMinZ[c]],
        max: [compMaxX[c], compMaxY[c], compMaxZ[c]],
        center: [
          (compMinX[c] + compMaxX[c]) * 0.5,
          (compMinY[c] + compMaxY[c]) * 0.5,
          (compMinZ[c] + compMaxZ[c]) * 0.5,
        ],
      });
      idx++;
    }
  }

  // Check if there are multiple major disconnected bodies (e.g. 2 characters side-by-side)
  const mainVol = compVolumes[mainComponentId] || 1;
  let majorComponentCount = 1;
  for (let c = 0; c < compCount; c++) {
    if (c === mainComponentId) continue;
    if (!adj[mainComponentId].has(c) && compVolumes[c] >= mainVol * 0.25) {
      majorComponentCount++;
    }
  }

  return {
    vertexComponentIds: vertComp,
    mainComponentId,
    totalVolume,
    rigidParts,
    componentCount: compCount,
    majorComponentCount,
  };
}

/**
 * Pure TypedArray S1 Normalize: unit detection, up-axis scoring, facing (+Z),
 * feet pivot (median XZ of lowest 2%, minY = 0), uniform target height scaling.
 */
export function normalizeGeometryMath(
  positionsIn: Float32Array,
  normalsIn: Float32Array | null,
  vertexComponentIds: Int32Array | null,
  rigidComponentIds: Set<number>,
  options: NormalizeOptions = {}
): NormalizeMathResult {
  const vertexCount = Math.floor(positionsIn.length / 3);
  const positions = new Float32Array(positionsIn);
  const normals = normalsIn ? new Float32Array(normalsIn) : null;

  if (vertexCount === 0) {
    return {
      positions,
      normals,
      matrixElements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      rawMin: [0, 0, 0],
      rawMax: [0, 0, 0],
      rawSize: [0, 0, 0],
      guessedUnit: 'm',
      unitApplied: 'm',
      unitToMeterScale: 1,
      upAxisDetected: 'Y',
      upConfidence: 0,
      facingConfidence: 0,
      scaleFactor: 1,
      heightMeters: 0,
      feetCenterXZ: [0, 0],
      minY: 0,
      needsOrientationConfirm: true,
    };
  }

  // Raw global bounds + core vertex indices (excluding rigid accessories)
  let rMinX = Infinity, rMinY = Infinity, rMinZ = Infinity;
  let rMaxX = -Infinity, rMaxY = -Infinity, rMaxZ = -Infinity;
  const bodyIndices: number[] = [];

  for (let i = 0; i < vertexCount; i++) {
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];
    if (x < rMinX) rMinX = x;
    if (x > rMaxX) rMaxX = x;
    if (y < rMinY) rMinY = y;
    if (y > rMaxY) rMaxY = y;
    if (z < rMinZ) rMinZ = z;
    if (z > rMaxZ) rMaxZ = z;

    const cid = vertexComponentIds ? vertexComponentIds[i] : 0;
    if (!rigidComponentIds.has(cid)) {
      bodyIndices.push(i);
    }
  }
  if (bodyIndices.length < 8) {
    bodyIndices.length = 0;
    for (let i = 0; i < vertexCount; i++) bodyIndices.push(i);
  }

  const rawSx = rMaxX - rMinX;
  const rawSy = rMaxY - rMinY;
  const rawSz = rMaxZ - rMinZ;
  const rawMaxDim = Math.max(rawSx, rawSy, rawSz);

  // Unit guess per spec
  let guessedUnit: UnitScaleGuess = 'm';
  if (rawMaxDim > 500) guessedUnit = 'mm';
  else if (rawMaxDim > 50) guessedUnit = 'cm';
  else if (rawMaxDim > 0 && rawMaxDim < 0.05) guessedUnit = 'mm';

  const unitApplied = options.unitOverride ?? guessedUnit;
  const unitToMeterScale =
    unitApplied === 'cm' ? 0.01 : unitApplied === 'mm' ? (rawMaxDim < 0.05 ? 1000 : 0.001) : 1;

  // Sample up to 2400 body points for fast orientation scoring
  const sampleStep = Math.max(1, Math.floor(bodyIndices.length / 2400));
  const samples: [number, number, number][] = [];
  for (let i = 0; i < bodyIndices.length; i += sampleStep) {
    const vi = bodyIndices[i];
    samples.push([positions[vi * 3], positions[vi * 3 + 1], positions[vi * 3 + 2]]);
  }

  type BasisCandidate = {
    label: AxisDirection;
    uIdx: 0 | 1 | 2;
    uSign: 1 | -1;
    aIdx: 0 | 1 | 2;
    bIdx: 0 | 1 | 2;
  };
  const candidates: BasisCandidate[] = [
    { label: 'Y', uIdx: 1, uSign: 1, aIdx: 0, bIdx: 2 },
    { label: '-Y', uIdx: 1, uSign: -1, aIdx: 0, bIdx: 2 },
    { label: 'Z', uIdx: 2, uSign: 1, aIdx: 0, bIdx: 1 },
    { label: '-Z', uIdx: 2, uSign: -1, aIdx: 0, bIdx: 1 },
    { label: 'X', uIdx: 0, uSign: 1, aIdx: 1, bIdx: 2 },
    { label: '-X', uIdx: 0, uSign: -1, aIdx: 1, bIdx: 2 },
  ];

  // Evaluate symmetry + upright polarity for each candidate up-axis
  const evaluateCandidate = (cand: BasisCandidate) => {
    let minU = Infinity, maxU = -Infinity;
    let minA = Infinity, maxA = -Infinity;
    let minB = Infinity, maxB = -Infinity;
    const as: number[] = [];
    const bs: number[] = [];
    for (const p of samples) {
      const u = p[cand.uIdx] * cand.uSign;
      const a = p[cand.aIdx];
      const b = p[cand.bIdx];
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (a < minA) minA = a;
      if (a > maxA) maxA = a;
      if (b < minB) minB = b;
      if (b > maxB) maxB = b;
      as.push(a);
      bs.push(b);
    }
    const spanU = Math.max(1e-6, maxU - minU);
    const medA = (minA + maxA) * 0.5;
    const medB = (minB + maxB) * 0.5;

    // Try candidate yaw angles (every 15 deg, favoring 0 & 90 multiples) to locate L/R symmetry plane
    let bestYawScore = -Infinity;
    let bestSymIoU = 0;
    let bestTheta = 0;
    let bestSpanL = Math.max(1e-6, maxA - minA);
    let bestDepthSpan = Math.max(1e-6, maxB - minB);
    const U_BINS = 10;
    const L_BINS = 8;
    const F_BINS = 8;

    for (let deg = 0; deg < 180; deg += 15) {
      const rad = (deg * Math.PI) / 180;
      const c = Math.cos(rad);
      const s = Math.sin(rad);
      let minL = Infinity, maxL = -Infinity;
      let minF = Infinity, maxF = -Infinity;
      let upperMinL = Infinity, upperMaxL = -Infinity;
      let upperMinF = Infinity, upperMaxF = -Infinity;
      const legCandLs: number[] = [];
      let legMaxAbs = 0;
      const projL = new Float32Array(samples.length);
      const projF = new Float32Array(samples.length);
      const projU = new Float32Array(samples.length);
      for (let i = 0; i < samples.length; i++) {
        const da = samples[i][cand.aIdx] - medA;
        const db = samples[i][cand.bIdx] - medB;
        const uNorm = (samples[i][cand.uIdx] * cand.uSign - minU) / spanU;
        const l = da * c + db * s;
        const f = -da * s + db * c;
        projL[i] = l;
        projF[i] = f;
        projU[i] = uNorm;
        if (l < minL) minL = l;
        if (l > maxL) maxL = l;
        if (f < minF) minF = f;
        if (f > maxF) maxF = f;
        if (uNorm >= 0.06 && uNorm <= 0.28) {
          legCandLs.push(l);
          if (Math.abs(l) > legMaxAbs) legMaxAbs = Math.abs(l);
        }
        if (uNorm >= 0.50 && uNorm <= 0.85) {
          if (l < upperMinL) upperMinL = l;
          if (l > upperMaxL) upperMaxL = l;
          if (f < upperMinF) upperMinF = f;
          if (f > upperMaxF) upperMaxF = f;
        }
      }
      const spanL = Math.max(1e-6, maxL - minL);
      const spanF = Math.max(1e-6, maxF - minF);
      const grid = new Uint8Array(U_BINS * L_BINS * F_BINS);
      for (let i = 0; i < samples.length; i++) {
        const bu = Math.min(U_BINS - 1, Math.max(0, Math.floor(projU[i] * U_BINS)));
        // Mirror around 0 by symmetric half-extent
        const halfL = Math.max(Math.abs(minL), Math.abs(maxL), 1e-6);
        const normL = clamp((projL[i] / halfL) * 0.5 + 0.5, 0, 0.9999);
        const bl = Math.floor(normL * L_BINS);
        const bf = Math.min(F_BINS - 1, Math.max(0, Math.floor(((projF[i] - minF) / spanF) * F_BINS)));
        grid[(bu * L_BINS + bl) * F_BINS + bf] = 1;
      }
      let inter = 0;
      let union = 0;
      for (let bu = 0; bu < U_BINS; bu++) {
        for (let bl = 0; bl < L_BINS; bl++) {
          const ml = L_BINS - 1 - bl;
          for (let bf = 0; bf < F_BINS; bf++) {
            const g1 = grid[(bu * L_BINS + bl) * F_BINS + bf];
            const g2 = grid[(bu * L_BINS + ml) * F_BINS + bf];
            if (g1 && g2) inter++;
            if (g1 || g2) union++;
          }
        }
      }
      const iou = union > 0 ? inter / union : 0;

      // Two-leg hollow gap exists ONLY along the true L-axis (looking from front, not side!)
      let legCenterHits = 0;
      const gapHalf = Math.max(0.012 * spanU, legMaxAbs * 0.26);
      for (const lv of legCandLs) {
        if (Math.abs(lv) <= gapHalf) legCenterHits++;
      }
      const legGapClear = legCandLs.length > 0 ? 1 - legCenterHits / legCandLs.length : 0;

      // Shoulders/arms span along true L is wider than torso depth along F
      const uSpanL = upperMaxL > upperMinL ? upperMaxL - upperMinL : 0;
      const uSpanF = upperMaxF > upperMinF ? upperMaxF - upperMinF : 0;
      const lVsFAspect = uSpanL + uSpanF > 1e-6 ? (uSpanL - uSpanF) / (uSpanL + uSpanF) : 0;

      const alignBonus = deg % 90 === 0 ? 0.08 : 0;
      const yawScore = iou + legGapClear * 0.75 + lVsFAspect * 0.55 + alignBonus;
      if (yawScore > bestYawScore) {
        bestYawScore = yawScore;
        bestSymIoU = iou;
        bestTheta = rad;
        bestSpanL = spanL;
        bestDepthSpan = spanF;
      }
    }

    // Check upright polarity (+u vs -u) + vertical continuity across 10 height bands
    const c = Math.cos(bestTheta);
    const s = Math.sin(bestTheta);

    const legLs: number[] = [];
    const headLs: number[] = [];
    let upperMinL = Infinity, upperMaxL = -Infinity, upperCount = 0;
    let lowerMinL = Infinity, lowerMaxL = -Infinity, lowerCount = 0;
    let soleAbsLSum = 0, soleCount = 0;
    let apexAbsLSum = 0, apexCount = 0;
    let soleFMin = Infinity, soleFMax = -Infinity;
    let apexFMin = Infinity, apexFMax = -Infinity;
    const decileCounts = new Int32Array(10);

    for (const p of samples) {
      const uNorm = (p[cand.uIdx] * cand.uSign - minU) / spanU;
      const dec = Math.min(9, Math.max(0, Math.floor(uNorm * 10)));
      decileCounts[dec]++;
      const da = p[cand.aIdx] - medA;
      const db = p[cand.bIdx] - medB;
      const l = da * c + db * s;
      const f = -da * s + db * c;

      if (uNorm >= 0.06 && uNorm <= 0.26) {
        legLs.push(l);
      }
      if (uNorm >= 0.85 && uNorm <= 0.96) {
        headLs.push(l);
      }
      if (uNorm >= 0.50 && uNorm <= 0.82) {
        upperCount++;
        if (l < upperMinL) upperMinL = l;
        if (l > upperMaxL) upperMaxL = l;
      }
      if (uNorm >= 0.08 && uNorm <= 0.36) {
        lowerCount++;
        if (l < lowerMinL) lowerMinL = l;
        if (l > lowerMaxL) lowerMaxL = l;
      }
      if (uNorm <= 0.05) {
        soleAbsLSum += Math.abs(l);
        soleCount++;
        if (f < soleFMin) soleFMin = f;
        if (f > soleFMax) soleFMax = f;
      }
      if (uNorm >= 0.95) {
        apexAbsLSum += Math.abs(l);
        apexCount++;
        if (f < apexFMin) apexFMin = f;
        if (f > apexFMax) apexFMax = f;
      }
    }

    let filledDeciles = 0;
    for (let d = 0; d < 10; d++) if (decileCounts[d] > 0) filledDeciles++;
    const continuityScore = filledDeciles >= 9 ? 0.5 : (filledDeciles - 8) * 0.6;

    // Center-gap score: shins [0.06..0.26] have gap around l=0; upper head [0.85..0.96] is dense around l=0
    let legMaxAbs = 0;
    for (const v of legLs) if (Math.abs(v) > legMaxAbs) legMaxAbs = Math.abs(v);
    let headMaxAbs = 0;
    for (const v of headLs) if (Math.abs(v) > headMaxAbs) headMaxAbs = Math.abs(v);

    const legGapHalf = Math.max(0.012 * spanU, legMaxAbs * 0.26);
    const headCoreHalf = Math.max(0.012 * spanU, headMaxAbs * 0.42);
    let legCenterHits = 0;
    for (const v of legLs) if (Math.abs(v) <= legGapHalf) legCenterHits++;
    let headCenterHits = 0;
    for (const v of headLs) if (Math.abs(v) <= headCoreHalf) headCenterHits++;

    const validGapBands = legLs.length >= 4 && headLs.length >= 4;
    const legCenterFrac = legLs.length > 0 ? legCenterHits / legLs.length : 0.5;
    const headCenterFrac = headLs.length > 0 ? headCenterHits / headLs.length : 0.5;
    const legGapScore = validGapBands ? clamp(headCenterFrac - legCenterFrac, -0.8, 0.8) * 1.8 : -0.8;

    // Upper torso/shoulders wider than lower legs (only when BOTH bands actually have geometry!)
    const upperSpanL = upperCount >= 4 && upperMaxL > upperMinL ? upperMaxL - upperMinL : 0;
    const lowerSpanL = lowerCount >= 4 && lowerMaxL > lowerMinL ? lowerMaxL - lowerMinL : 0;
    const upperWiderScore =
      upperCount >= 4 && lowerCount >= 4 && upperSpanL + lowerSpanL > 1e-6
        ? ((upperSpanL - lowerSpanL) / (upperSpanL + lowerSpanL)) * 1.1
        : -0.6;

    // Grounded feet (wider lateral spread at sole) vs tapered head crown
    const soleMeanSpread = soleCount > 0 ? soleAbsLSum / soleCount : 0;
    const apexMeanSpread = apexCount > 0 ? apexAbsLSum / apexCount : 0;
    const soleSpreadScore =
      soleCount >= 4 && apexCount >= 4 && soleMeanSpread + apexMeanSpread > 1e-6
        ? ((soleMeanSpread - apexMeanSpread) / (soleMeanSpread + apexMeanSpread)) * 0.7
        : 0;

    // Slight forward depth bias at extreme sole when asymmetric shoes exist vs skull crown
    const soleDepth = soleCount > 2 ? soleFMax - soleFMin : 0;
    const apexDepth = apexCount > 2 ? apexFMax - apexFMin : 0;
    const depthScore =
      soleDepth + apexDepth > 1e-6
        ? ((soleDepth - apexDepth) / (soleDepth + apexDepth)) * 0.25
        : 0;

    // Height >= max horizontal extent (bestSpanL or bestDepthSpan) & Height > Front-to-Back depth
    const heightVsDepthRatio = spanU / Math.max(1e-5, bestDepthSpan);
    const heightVsMaxHorizRatio = spanU / Math.max(1e-5, bestSpanL, bestDepthSpan);
    const aspectScore =
      (heightVsDepthRatio >= 1.25 ? Math.min(1.5, (heightVsDepthRatio - 1.0) * 0.8) : -0.8) +
      clamp((heightVsMaxHorizRatio - 0.98) * 1.8, -1.6, 1.0);

    const totalScore =
      bestSymIoU * 1.4 +
      aspectScore * 1.1 +
      continuityScore +
      legGapScore +
      upperWiderScore +
      soleSpreadScore +
      depthScore;

    return {
      cand,
      totalScore,
      bestSymIoU,
      bestTheta,
      spanU,
      heightVsDepthRatio,
      polarConfidenceSignal: Math.abs(legGapScore) + Math.abs(upperWiderScore),
    };
  };

  const evaluated = candidates.map(evaluateCandidate);
  evaluated.sort((a, b) => b.totalScore - a.totalScore);

  const detected = evaluated[0];
  const runnerUp = evaluated[1];
  const scoreMargin = detected.totalScore - runnerUp.totalScore;
  const rawUpConf = clamp(0.45 + scoreMargin * 0.45, 0.1, 0.99);

  // Use user override if specified, otherwise auto-detected best
  const chosenEval = options.upAxisOverride
    ? evaluated.find((e) => e.cand.label === options.upAxisOverride) ?? detected
    : detected;

  const chosenCand = chosenEval.cand;
  // Recompute exact axis frame: U -> +Y, and best sagittal rotation theta in (A,B) plane
  // Base 3D unit vectors for (a, b, u) with right-handed sign check
  const axisVec = (idx: 0 | 1 | 2, sign: number): [number, number, number] => {
    const v: [number, number, number] = [0, 0, 0];
    v[idx] = sign;
    return v;
  };
  const cross = (p: [number, number, number], q: [number, number, number]): [number, number, number] => [
    p[1] * q[2] - p[2] * q[1],
    p[2] * q[0] - p[0] * q[2],
    p[0] * q[1] - p[1] * q[0],
  ];
  const dot = (p: [number, number, number], q: [number, number, number]) =>
    p[0] * q[0] + p[1] * q[1] + p[2] * q[2];

  const U = axisVec(chosenCand.uIdx, chosenCand.uSign);
  const A = axisVec(chosenCand.aIdx, 1);
  const B = axisVec(chosenCand.bIdx, 1);
  const cosT = Math.cos(chosenEval.bestTheta);
  const sinT = Math.sin(chosenEval.bestTheta);

  // Lateral candidate L0 and initial Forward candidate F0 in world coords
  let L0: [number, number, number] = [
    A[0] * cosT + B[0] * sinT,
    A[1] * cosT + B[1] * sinT,
    A[2] * cosT + B[2] * sinT,
  ];
  // Snap near-axis-aligned angles within 6 degrees so synthetic/real 90-degree rotations become exact!
  const snapNearAxis = (v: [number, number, number]): [number, number, number] => {
    const ax = Math.abs(v[0]), ay = Math.abs(v[1]), az = Math.abs(v[2]);
    if (ax > 0.994) return [Math.sign(v[0]), 0, 0];
    if (ay > 0.994) return [0, Math.sign(v[1]), 0];
    if (az > 0.994) return [0, 0, Math.sign(v[2])];
    return v;
  };
  L0 = snapNearAxis(L0);

  // Ensure F0 = L0 x U so (L0, U, F0) is strictly right-handed (det = +1)
  let F0 = cross(L0, U);
  const fLen = Math.hypot(F0[0], F0[1], F0[2]) || 1;
  F0 = [F0[0] / fLen, F0[1] / fLen, F0[2] / fLen];

  // Facing detection: compare lowest 4% of body vertices (feet) vs 6–12% band (shins; widened to 5–26% if sparse)
  let minUVal = Infinity, maxUVal = -Infinity;
  for (const vi of bodyIndices) {
    const x = positions[vi * 3], y = positions[vi * 3 + 1], z = positions[vi * 3 + 2];
    const uVal = x * U[0] + y * U[1] + z * U[2];
    if (uVal < minUVal) minUVal = uVal;
    if (uVal > maxUVal) maxUVal = uVal;
  }
  const uSpan = Math.max(1e-6, maxUVal - minUVal);
  let feetFMin = Infinity, feetFMax = -Infinity, feetCount = 0;
  let shinFMin = Infinity, shinFMax = -Infinity, shinCount = 0;
  let shinWideFMin = Infinity, shinWideFMax = -Infinity, shinWideCount = 0;
  let chestFMin = Infinity, chestFMax = -Infinity;
  let headFMin = Infinity, headFMax = -Infinity;
  let bodyFMin = Infinity, bodyFMax = -Infinity;

  for (const vi of bodyIndices) {
    const p: [number, number, number] = [positions[vi * 3], positions[vi * 3 + 1], positions[vi * 3 + 2]];
    const uNorm = (dot(p, U) - minUVal) / uSpan;
    const fVal = dot(p, F0);
    if (fVal < bodyFMin) bodyFMin = fVal;
    if (fVal > bodyFMax) bodyFMax = fVal;
    if (uNorm <= 0.045) {
      if (fVal < feetFMin) feetFMin = fVal;
      if (fVal > feetFMax) feetFMax = fVal;
      feetCount++;
    }
    if (uNorm >= 0.06 && uNorm <= 0.12) {
      if (fVal < shinFMin) shinFMin = fVal;
      if (fVal > shinFMax) shinFMax = fVal;
      shinCount++;
    }
    if (uNorm >= 0.055 && uNorm <= 0.28) {
      if (fVal < shinWideFMin) shinWideFMin = fVal;
      if (fVal > shinWideFMax) shinWideFMax = fVal;
      shinWideCount++;
    }
    if (uNorm >= 0.55 && uNorm <= 0.72) {
      if (fVal < chestFMin) chestFMin = fVal;
      if (fVal > chestFMax) chestFMax = fVal;
    } else if (uNorm >= 0.80 && uNorm <= 0.95) {
      if (fVal < headFMin) headFMin = fVal;
      if (fVal > headFMax) headFMax = fVal;
    }
  }

  const bodyMidF = (bodyFMin + bodyFMax) * 0.5;
  const feetMidF = feetCount > 0 ? (feetFMin + feetFMax) * 0.5 : bodyMidF;
  const shinMidF =
    shinCount >= 6
      ? (shinFMin + shinFMax) * 0.5
      : shinWideCount > 0
        ? (shinWideFMin + shinWideFMax) * 0.5
        : bodyMidF;
  const feetShift = feetMidF - shinMidF;

  // Fallback clue from chest/head protrusion if feet == shin
  const chestAsym =
    Number.isFinite(chestFMax) && Number.isFinite(chestFMin)
      ? (chestFMax - bodyMidF) - (bodyMidF - chestFMin)
      : 0;
  const headAsym =
    Number.isFinite(headFMax) && Number.isFinite(headFMin)
      ? (headFMax - bodyMidF) - (bodyMidF - headFMin)
      : 0;

  const combinedShift =
    Math.abs(feetShift) > uSpan * 0.004 ? feetShift : feetShift + (chestAsym + headAsym) * 0.35;
  const frontSign = combinedShift >= 0 ? 1 : -1;

  // Confidence directly tracks feet-vs-shin signal strength so ambiguous models fall < 0.7!
  const feetShiftRatio = Math.abs(feetShift) / uSpan;
  const facingConfidence = clamp(0.45 + Math.min(0.53, feetShiftRatio * 20), 0.15, 0.98);

  // Rotate around Y by frontSign (180 deg if frontSign === -1) + optional user yaw / flip
  let extraYawDeg = frontSign === -1 ? 180 : 0;
  if (options.extraRotateYDeg) extraYawDeg += options.extraRotateYDeg;
  if (options.flipFacing180) extraYawDeg += 180;
  const yawRad = (extraYawDeg * Math.PI) / 180;
  const cy = Math.cos(yawRad);
  const sy = Math.sin(yawRad);

  // Base basis maps p -> (dot(p, L0), dot(p, U), dot(p, F0)), which has det = +1.
  // Then apply yaw around Y: X' = X*cy + Z*sy, Y' = Y, Z' = -X*sy + Z*cy.
  const rotRow0: [number, number, number] = [
    L0[0] * cy + F0[0] * sy,
    L0[1] * cy + F0[1] * sy,
    L0[2] * cy + F0[2] * sy,
  ];
  const rotRow1: [number, number, number] = [U[0], U[1], U[2]];
  const rotRow2: [number, number, number] = [
    -L0[0] * sy + F0[0] * cy,
    -L0[1] * sy + F0[1] * cy,
    -L0[2] * sy + F0[2] * cy,
  ];

  // Uniform scale to target height
  const targetHeight = Math.max(0.2, options.targetHeightMeters ?? 1.8);
  // Note: unitToMeterScale tracks guessed vs meter height; scaleFactor scales raw coords directly to targetHeightMeters
  const scaleFactor = targetHeight / uSpan;

  // First compute rotated bounds & lowest 2% feet vertices (in scaled coordinates)
  let rotMinY = Infinity;
  let rotMaxY = -Infinity;
  const rotBodyXs: number[] = [];
  const rotBodyYs: number[] = [];
  const rotBodyZs: number[] = [];

  for (const vi of bodyIndices) {
    const x = positions[vi * 3], y = positions[vi * 3 + 1], z = positions[vi * 3 + 2];
    const rx = (x * rotRow0[0] + y * rotRow0[1] + z * rotRow0[2]) * scaleFactor;
    const ry = (x * rotRow1[0] + y * rotRow1[1] + z * rotRow1[2]) * scaleFactor;
    const rz = (x * rotRow2[0] + y * rotRow2[1] + z * rotRow2[2]) * scaleFactor;
    rotBodyXs.push(rx);
    rotBodyYs.push(ry);
    rotBodyZs.push(rz);
    if (ry < rotMinY) rotMinY = ry;
    if (ry > rotMaxY) rotMaxY = ry;
  }

  // Feet center = midhinge (p10..p90 midpoint) in X for balanced left/right stance, median in Z
  const feetThreshY = rotMinY + (rotMaxY - rotMinY) * 0.02 + 1e-5;
  const footXs: number[] = [];
  const footZs: number[] = [];
  for (let i = 0; i < rotBodyYs.length; i++) {
    if (rotBodyYs[i] <= feetThreshY) {
      footXs.push(rotBodyXs[i]);
      footZs.push(rotBodyZs[i]);
    }
  }
  footXs.sort((a, b) => a - b);
  const feetX =
    footXs.length > 1
      ? (percentileSorted(footXs, footXs.length, 0.1) +
          percentileSorted(footXs, footXs.length, 0.9)) *
        0.5
      : footXs.length === 1
        ? footXs[0]
        : 0;
  const feetZ = footZs.length > 0 ? medianValues(footZs) : 0;
  const tx = -feetX;
  const ty = -rotMinY;
  const tz = -feetZ;

  // Apply final affine transform (M = T * S * R) to ALL vertices and R to normals
  for (let i = 0; i < vertexCount; i++) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    positions[i * 3] = (x * rotRow0[0] + y * rotRow0[1] + z * rotRow0[2]) * scaleFactor + tx;
    positions[i * 3 + 1] = (x * rotRow1[0] + y * rotRow1[1] + z * rotRow1[2]) * scaleFactor + ty;
    positions[i * 3 + 2] = (x * rotRow2[0] + y * rotRow2[1] + z * rotRow2[2]) * scaleFactor + tz;

    if (normals && normals.length >= i * 3 + 3) {
      const nx = normals[i * 3], ny = normals[i * 3 + 1], nz = normals[i * 3 + 2];
      const rnx = nx * rotRow0[0] + ny * rotRow0[1] + nz * rotRow0[2];
      const rny = nx * rotRow1[0] + ny * rotRow1[1] + nz * rotRow1[2];
      const rnz = nx * rotRow2[0] + ny * rotRow2[1] + nz * rotRow2[2];
      const len = Math.hypot(rnx, rny, rnz) || 1;
      normals[i * 3] = rnx / len;
      normals[i * 3 + 1] = rny / len;
      normals[i * 3 + 2] = rnz / len;
    }
  }

  // Re-verify post-transform feet center XZ and minY of body
  let finalMinY = Infinity, finalMaxY = -Infinity;
  const finalFootXs: number[] = [];
  const finalFootZs: number[] = [];
  for (const vi of bodyIndices) {
    const ry = positions[vi * 3 + 1];
    if (ry < finalMinY) finalMinY = ry;
    if (ry > finalMaxY) finalMaxY = ry;
  }
  const finalFootBand = finalMinY + (finalMaxY - finalMinY) * 0.02 + 1e-5;
  for (const vi of bodyIndices) {
    const ry = positions[vi * 3 + 1];
    if (ry <= finalFootBand) {
      finalFootXs.push(positions[vi * 3]);
      finalFootZs.push(positions[vi * 3 + 2]);
    }
  }

  // Column-major 4x4 matrix matching THREE.Matrix4.elements
  const matrixElements = [
    rotRow0[0] * scaleFactor, rotRow1[0] * scaleFactor, rotRow2[0] * scaleFactor, 0,
    rotRow0[1] * scaleFactor, rotRow1[1] * scaleFactor, rotRow2[1] * scaleFactor, 0,
    rotRow0[2] * scaleFactor, rotRow1[2] * scaleFactor, rotRow2[2] * scaleFactor, 0,
    tx, ty, tz, 1,
  ];

  const orientationConfirmed = Boolean(options.userConfirmedOrientation);
  const needsOrientationConfirm =
    !orientationConfirmed && (rawUpConf < 0.7 || facingConfidence < 0.7);

  finalFootXs.sort((a, b) => a - b);
  const verifiedFeetX =
    finalFootXs.length > 1
      ? (percentileSorted(finalFootXs, finalFootXs.length, 0.1) +
          percentileSorted(finalFootXs, finalFootXs.length, 0.9)) *
        0.5
      : finalFootXs.length === 1
        ? finalFootXs[0]
        : 0;

  return {
    positions,
    normals,
    matrixElements,
    rawMin: [rMinX, rMinY, rMinZ],
    rawMax: [rMaxX, rMaxY, rMaxZ],
    rawSize: [rawSx, rawSy, rawSz],
    guessedUnit,
    unitApplied,
    unitToMeterScale,
    upAxisDetected: chosenCand.label,
    upConfidence: rawUpConf,
    facingConfidence,
    scaleFactor,
    heightMeters: finalMaxY - finalMinY,
    feetCenterXZ: [
      verifiedFeetX,
      finalFootZs.length > 0 ? medianValues(finalFootZs) : 0,
    ],
    minY: finalMinY,
    needsOrientationConfirm,
  };
}

/**
 * S2-lite Body Analysis + S3 Robust Capsule on a normalized mesh.
 */
export function analyzeBodyLiteAndCapsuleMath(
  positions: Float32Array,
  vertexComponentIds: Int32Array | null,
  rigidComponentIds: Set<number>,
  overrides?: { radiusMeters?: number; heightMeters?: number; offsetYMeters?: number },
  indices?: Uint32Array | null
): { analysis: BodyAnalysisLiteMath; capsule: CapsuleFitMath } {
  const vertexCount = Math.floor(positions.length / 3);
  const coreMask = new Uint8Array(vertexCount);

  if (vertexCount === 0) {
    return {
      analysis: {
        min: [0, 0, 0],
        max: [0, 0, 0],
        size: [0, 0, 0],
        slices: [],
        poseType: 'other',
        proportion: 'realistic',
        headRatio: 0.14,
        coreMask,
        appendages: [],
        symmetryScore: 0,
      },
      capsule: {
        radius: 0.25,
        height: 1.8,
        centerXZ: [0, 0],
        offsetY: 0,
        halfSegment: 0.65,
        center: [0, 0.9, 0],
        hurtboxes: [],
        containedRatio: 1,
        oversizeRatio: 1,
        bboxComparison: { radius: 0.25, height: 1.8, center: [0, 0.9, 0] },
        coreVertexCount: 0,
        excludedVertexCount: 0,
        clamped: false,
        clampRangeMeters: [0.144, 0.324],
        proportion: 'realistic',
      },
    };
  }

  let allMinX = Infinity, allMinY = Infinity, allMinZ = Infinity;
  let allMaxX = -Infinity, allMaxY = -Infinity, allMaxZ = -Infinity;
  let bodyMinX = Infinity, bodyMinY = Infinity, bodyMinZ = Infinity;
  let bodyMaxX = -Infinity, bodyMaxY = -Infinity, bodyMaxZ = -Infinity;

  const nonRigidIndices: number[] = [];
  const isRigidVert = new Uint8Array(vertexCount);
  for (let i = 0; i < vertexCount; i++) {
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];
    if (x < allMinX) allMinX = x;
    if (x > allMaxX) allMaxX = x;
    if (y < allMinY) allMinY = y;
    if (y > allMaxY) allMaxY = y;
    if (z < allMinZ) allMinZ = z;
    if (z > allMaxZ) allMaxZ = z;

    const cid = vertexComponentIds ? vertexComponentIds[i] : 0;
    if (!rigidComponentIds.has(cid)) {
      nonRigidIndices.push(i);
      if (x < bodyMinX) bodyMinX = x;
      if (x > bodyMaxX) bodyMaxX = x;
      if (y < bodyMinY) bodyMinY = y;
      if (y > bodyMaxY) bodyMaxY = y;
      if (z < bodyMinZ) bodyMinZ = z;
      if (z > bodyMaxZ) bodyMaxZ = z;
    } else {
      isRigidVert[i] = 1;
    }
  }
  if (nonRigidIndices.length === 0) {
    isRigidVert.fill(0);
    for (let i = 0; i < vertexCount; i++) nonRigidIndices.push(i);
    bodyMinX = allMinX; bodyMaxX = allMaxX;
    bodyMinY = allMinY; bodyMaxY = allMaxY;
    bodyMinZ = allMinZ; bodyMaxZ = allMaxZ;
  }

  const height = Math.max(1e-4, bodyMaxY - bodyMinY);
  const bodySizeX = bodyMaxX - bodyMinX;
  const bodySizeZ = bodyMaxZ - bodyMinZ;

  // Estimate stable central axis using head + lower leg bands (unaffected by wide arms or held weapon)
  const anchorXs: number[] = [];
  const anchorZs: number[] = [];
  for (const vi of nonRigidIndices) {
    const yNorm = (positions[vi * 3 + 1] - bodyMinY) / height;
    if (yNorm <= 0.30 || yNorm >= 0.76) {
      anchorXs.push(positions[vi * 3]);
      anchorZs.push(positions[vi * 3 + 2]);
    }
  }
  const roughAxisX = anchorXs.length > 0 ? medianValues(anchorXs) : 0;
  const roughAxisZ = anchorZs.length > 0 ? medianValues(anchorZs) : 0;

  // Build 40 horizontal slices combining vertices AND exact triangle-edge horizontal plane crossings
  const SLICE_COUNT = 40;
  const slices: SliceProfile[] = [];
  const sliceVerts: number[][] = Array.from({ length: SLICE_COUNT }, () => []);
  const slicePointsXZ: number[][] = Array.from({ length: SLICE_COUNT }, () => []);
  for (const vi of nonRigidIndices) {
    const yNorm = clamp((positions[vi * 3 + 1] - bodyMinY) / height, 0, 0.9999);
    const s = Math.floor(yNorm * SLICE_COUNT);
    sliceVerts[s].push(vi);
    slicePointsXZ[s].push(positions[vi * 3], positions[vi * 3 + 2]);
  }

  // Also record continuous X-intervals from triangle-plane intersections per slice
  const sliceSegXs: number[][] = Array.from({ length: SLICE_COUNT }, () => []);

  // Intersect non-rigid triangle edges with slice mid-planes so tall capsule/cylinder walls never leave empty slices
  if (indices && indices.length >= 3) {
    const triCount = Math.floor(indices.length / 3);
    const triStep = triCount > 40000 ? Math.floor(triCount / 40000) : 1;
    const invSliceH = SLICE_COUNT / height;
    const triVerts = [0, 0, 0];
    for (let t = 0; t < triCount; t += triStep) {
      const i0 = indices[t * 3];
      const i1 = indices[t * 3 + 1];
      const i2 = indices[t * 3 + 2];
      if (isRigidVert[i0]) continue;
      triVerts[0] = i0;
      triVerts[1] = i1;
      triVerts[2] = i2;
      const y0 = positions[i0 * 3 + 1];
      const y1 = positions[i1 * 3 + 1];
      const y2 = positions[i2 * 3 + 1];
      const yLo = Math.min(y0, y1, y2);
      const yHi = Math.max(y0, y1, y2);
      if (yHi - yLo < 1e-7) continue;
      const sStart = Math.max(0, Math.ceil((yLo - bodyMinY) * invSliceH - 0.5));
      const sEnd = Math.min(SLICE_COUNT - 1, Math.floor((yHi - bodyMinY) * invSliceH - 0.5));
      if (sEnd < sStart) continue;
      const stepS = sEnd - sStart > 16 ? 2 : 1;
      for (let s = sStart; s <= sEnd; s += stepS) {
        const yPlane = bodyMinY + ((s + 0.5) / SLICE_COUNT) * height;
        let segMinX = Infinity;
        let segMaxX = -Infinity;
        let hits = 0;
        for (let e = 0; e < 3; e++) {
          const va = triVerts[e];
          const vb = triVerts[(e + 1) % 3];
          const ya = positions[va * 3 + 1];
          const yb = positions[vb * 3 + 1];
          if ((ya <= yPlane && yb > yPlane) || (yb <= yPlane && ya > yPlane)) {
            const frac = (yPlane - ya) / (yb - ya);
            const ix = positions[va * 3] + (positions[vb * 3] - positions[va * 3]) * frac;
            const iz = positions[va * 3 + 2] + (positions[vb * 3 + 2] - positions[va * 3 + 2]) * frac;
            slicePointsXZ[s].push(ix, iz);
            if (ix < segMinX) segMinX = ix;
            if (ix > segMaxX) segMaxX = ix;
            hits++;
          }
        }
        if (hits >= 2) {
          sliceSegXs[s].push(segMinX, segMaxX);
        }
      }
    }
  }

  // Determine central contiguous X cluster per slice around roughAxisX using full cross-section samples
  const X_BINS = 28;
  const xSpanGlobal = Math.max(1e-4, bodySizeX);
  const binWidthX = xSpanGlobal / X_BINS;
  const gapMinHalfWidth = Math.max(binWidthX * 1.2, height * 0.035);

  const sliceCentralHalfW = new Float64Array(SLICE_COUNT);
  const sliceCentralHalfD = new Float64Array(SLICE_COUNT);
  const sliceHasOuterLobe = new Uint8Array(SLICE_COUNT);

  for (let s = 0; s < SLICE_COUNT; s++) {
    const pts = slicePointsXZ[s];
    const ptCount = pts.length >> 1;
    if (ptCount === 0) {
      slices.push({
        yRatio: (s + 0.5) / SLICE_COUNT,
        yMeters: bodyMinY + ((s + 0.5) / SLICE_COUNT) * height,
        minX: roughAxisX,
        maxX: roughAxisX,
        minZ: roughAxisZ,
        maxZ: roughAxisZ,
        width: 0,
        depth: 0,
        centroid: [roughAxisX, bodyMinY + ((s + 0.5) / SLICE_COUNT) * height, roughAxisZ],
        blobCount: 0,
      });
      continue;
    }

    const occ = new Uint8Array(X_BINS);
    let sMinX = Infinity, sMaxX = -Infinity, sMinZ = Infinity, sMaxZ = -Infinity;
    let sumX = 0, sumZ = 0;
    for (let p = 0; p < ptCount; p++) {
      const x = pts[p * 2], z = pts[p * 2 + 1];
      if (x < sMinX) sMinX = x;
      if (x > sMaxX) sMaxX = x;
      if (z < sMinZ) sMinZ = z;
      if (z > sMaxZ) sMaxZ = z;
      sumX += x; sumZ += z;
      const bx = clamp(Math.floor(((x - bodyMinX) / xSpanGlobal) * X_BINS), 0, X_BINS - 1);
      occ[bx] = 1;
    }
    const segs = sliceSegXs[s];
    for (let k = 0; k < segs.length; k += 2) {
      const b0 = clamp(Math.floor(((segs[k] - bodyMinX) / xSpanGlobal) * X_BINS), 0, X_BINS - 1);
      const b1 = clamp(Math.floor(((segs[k + 1] - bodyMinX) / xSpanGlobal) * X_BINS), 0, X_BINS - 1);
      for (let b = b0; b <= b1; b++) occ[b] = 1;
    }

    // Count connected 1D clusters in X
    let blobCount = 0;
    let inBlob = false;
    for (let b = 0; b < X_BINS; b++) {
      if (occ[b] && !inBlob) { blobCount++; inBlob = true; }
      else if (!occ[b]) inBlob = false;
    }

    // Find central X cluster nearest roughAxisX
    const centerBin = clamp(Math.floor(((roughAxisX - bodyMinX) / xSpanGlobal) * X_BINS), 0, X_BINS - 1);
    let leftBin = centerBin;
    let rightBin = centerBin;
    const maxCenterGap = (s + 0.5) / SLICE_COUNT < 0.45 ? 2 : 0;
    while (leftBin > 0 && occ[leftBin - 1]) leftBin--;
    if (leftBin === centerBin && !occ[centerBin]) {
      for (let step = 1; step <= maxCenterGap + 4; step++) {
        if (centerBin - step >= 0 && occ[centerBin - step]) {
          leftBin = centerBin - step;
          while (leftBin > 0 && occ[leftBin - 1]) leftBin--;
          break;
        }
      }
      for (let step = 1; step <= maxCenterGap + 4; step++) {
        if (centerBin + step < X_BINS && occ[centerBin + step]) {
          rightBin = centerBin + step;
          while (rightBin < X_BINS - 1 && occ[rightBin + 1]) rightBin++;
          break;
        }
      }
    } else {
      while (rightBin < X_BINS - 1 && occ[rightBin + 1]) rightBin++;
    }

    let cHalfW = 0;
    const cAbsZs: number[] = [];
    for (let p = 0; p < ptCount; p++) {
      const px = pts[p * 2], pz = pts[p * 2 + 1];
      const bx = clamp(Math.floor(((px - bodyMinX) / xSpanGlobal) * X_BINS), 0, X_BINS - 1);
      if (bx >= leftBin && bx <= rightBin) {
        cHalfW = Math.max(cHalfW, Math.abs(px - roughAxisX));
        cAbsZs.push(Math.abs(pz - roughAxisZ));
      } else {
        sliceHasOuterLobe[s] = 1;
      }
    }
    sliceCentralHalfW[s] = Math.max(gapMinHalfWidth, cHalfW);
    sliceCentralHalfD[s] = cAbsZs.length > 0 ? Math.max(...cAbsZs) : (sMaxZ - sMinZ) * 0.5;

    slices.push({
      yRatio: (s + 0.5) / SLICE_COUNT,
      yMeters: bodyMinY + ((s + 0.5) / SLICE_COUNT) * height,
      minX: sMinX,
      maxX: sMaxX,
      minZ: sMinZ,
      maxZ: sMaxZ,
      width: sMaxX - sMinX,
      depth: sMaxZ - sMinZ,
      centroid: [sumX / ptCount, bodyMinY + ((s + 0.5) / SLICE_COUNT) * height, sumZ / ptCount],
      blobCount,
    });
  }

  // Estimate proportion profile ('chibi' | 'stocky' | 'realistic') from head/neck width minimum
  let headPeakW = 0;
  for (let s = Math.floor(0.75 * SLICE_COUNT); s < SLICE_COUNT - 1; s++) {
    if (slices[s].blobCount > 0) headPeakW = Math.max(headPeakW, sliceCentralHalfW[s]);
  }
  let neckSlice = Math.floor(0.84 * SLICE_COUNT);
  let minNeckMetric = Infinity;
  for (let s = Math.floor(0.56 * SLICE_COUNT); s <= Math.floor(0.90 * SLICE_COUNT); s++) {
    if (slices[s].blobCount === 0) continue;
    const metric = sliceCentralHalfW[s] + sliceCentralHalfD[s];
    if (metric < minNeckMetric) {
      minNeckMetric = metric;
      neckSlice = s;
    }
  }
  const headRatio = 1 - (neckSlice + 0.5) / SLICE_COUNT;
  const proportion: ProportionProfile =
    headRatio > 0.28 ? 'chibi' : headRatio > 0.21 ? 'stocky' : 'realistic';

  // Estimate baseline torso half-width/depth from torso slices outside extended arms & cape flare
  const torsoSampleWidths: number[] = [];
  const torsoSampleDepths: number[] = [];
  const tStart = proportion === 'chibi' ? Math.floor(0.28 * SLICE_COUNT) : Math.floor(0.48 * SLICE_COUNT);
  const tEnd = proportion === 'chibi' ? Math.floor(0.54 * SLICE_COUNT) : Math.floor(0.74 * SLICE_COUNT);
  for (let s = tStart; s <= tEnd; s++) {
    if (slices[s].blobCount > 0 && sliceCentralHalfW[s] < height * 0.26) {
      torsoSampleWidths.push(sliceCentralHalfW[s]);
      torsoSampleDepths.push(sliceCentralHalfD[s]);
    }
  }
  torsoSampleWidths.sort((a, b) => a - b);
  torsoSampleDepths.sort((a, b) => a - b);
  const fallbackW = proportion === 'chibi' ? height * 0.20 : height * 0.14;
  const fallbackD = proportion === 'chibi' ? height * 0.18 : height * 0.11;
  const baseTorsoHalfW =
    torsoSampleWidths.length > 0
      ? percentileSorted(torsoSampleWidths, torsoSampleWidths.length, 0.35)
      : fallbackW;
  const baseTorsoHalfD =
    torsoSampleDepths.length > 0
      ? percentileSorted(torsoSampleDepths, torsoSampleDepths.length, 0.35)
      : fallbackD;

  // Center core symmetry axis using upper torso/neck/head band (unaffected by lower cape or foot triangle skew)
  const symAxisXs: number[] = [];
  const symAxisZs: number[] = [];
  for (const vi of nonRigidIndices) {
    const yRatio = (positions[vi * 3 + 1] - bodyMinY) / height;
    if (yRatio >= 0.42) {
      symAxisXs.push(positions[vi * 3]);
      if (yRatio >= 0.55) symAxisZs.push(positions[vi * 3 + 2]);
    }
  }
  symAxisXs.sort((a, b) => a - b);
  symAxisZs.sort((a, b) => a - b);
  const torsoAxisX =
    symAxisXs.length > 4
      ? (percentileSorted(symAxisXs, symAxisXs.length, 0.1) +
          percentileSorted(symAxisXs, symAxisXs.length, 0.9)) *
        0.5
      : roughAxisX;
  const torsoAxisZ =
    symAxisZs.length > 4
      ? (percentileSorted(symAxisZs, symAxisZs.length, 0.15) +
          percentileSorted(symAxisZs, symAxisZs.length, 0.85)) *
        0.5
      : roughAxisZ;

  // Detect appendages & fill coreMask
  let armLCount = 0;
  let armRCount = 0;
  let weaponLobeCount = 0;
  let maxArmAbsX = 0;

  const maxTorsoLatFactor = proportion === 'chibi' ? 1.24 : 1.22;
  const maxTorsoDepthFactor = 1.40;
  const shoulderFloorRatio = proportion === 'chibi' ? 0.26 : 0.42;
  const shoulderCeilRatio = 1 - headRatio + 0.04;

  const cappedNonHeadLat =
    proportion === 'chibi'
      ? Math.max(baseTorsoHalfW * maxTorsoLatFactor, height * 0.115)
      : Math.min(height * 0.15, Math.max(baseTorsoHalfW * maxTorsoLatFactor, height * 0.115));
  const cappedNonHeadDepth =
    proportion === 'chibi'
      ? Math.max(baseTorsoHalfD * maxTorsoDepthFactor, height * 0.14)
      : Math.min(height * 0.122, Math.max(baseTorsoHalfD * maxTorsoDepthFactor, height * 0.115));

  for (let s = 0; s < SLICE_COUNT; s++) {
    const yRatio = (s + 0.5) / SLICE_COUNT;
    const verts = sliceVerts[s];
    if (verts.length === 0) continue;

    const isHeadRegion = yRatio >= shoulderCeilRatio;
    const lateralLimit = isHeadRegion
      ? Math.max(baseTorsoHalfW * 1.45, Math.min(height * 0.34, headPeakW * 1.05))
      : cappedNonHeadLat;
    const depthLimit = isHeadRegion
      ? Math.max(baseTorsoHalfD * 1.5, height * 0.26)
      : cappedNonHeadDepth;

    for (const vi of verts) {
      const dx = positions[vi * 3] - torsoAxisX;
      const dz = positions[vi * 3 + 2] - torsoAxisZ;
      const absX = Math.abs(dx);
      const absZ = Math.abs(dz);

      const isProtrudingLateral = absX > lateralLimit;
      const isProtrudingDepth = absZ > depthLimit;

      if (isProtrudingLateral || isProtrudingDepth) {
        coreMask[vi] = 0;
        if (!isHeadRegion && yRatio >= shoulderFloorRatio - 0.10 && absX > lateralLimit) {
          if (dx > 0) armLCount++;
          else armRCount++;
          if (absX > maxArmAbsX) maxArmAbsX = absX;
        } else {
          weaponLobeCount++;
        }
      } else {
        coreMask[vi] = 1;
      }
    }
  }

  const appendages: AppendageInfo[] = [];
  if (armLCount > 0) appendages.push({ kind: 'arm_l', side: 'L', vertexCount: armLCount });
  if (armRCount > 0) appendages.push({ kind: 'arm_r', side: 'R', vertexCount: armRCount });
  if (weaponLobeCount > 0) appendages.push({ kind: 'weapon_lobe', vertexCount: weaponLobeCount });

  let poseType: 'T' | 'A' | 'arms_down' | 'other' = 'arms_down';
  if (maxArmAbsX > Math.max(baseTorsoHalfW * 1.65, height * 0.25) && armLCount + armRCount >= 8) {
    // Compare inner vs outer Y strictly along vertices outside torso core & below neck so head/chest spheres never skew T-pose
    const innerArmYs: number[] = [];
    const outerArmYs: number[] = [];
    const innerCutX = cappedNonHeadLat * 1.05;
    const armTopCeil = Math.max(shoulderFloorRatio + 0.08, 1 - headRatio - 0.015);
    for (let s = 0; s < SLICE_COUNT; s++) {
      const yRatio = (s + 0.5) / SLICE_COUNT;
      if (yRatio >= armTopCeil || yRatio < shoulderFloorRatio - 0.10) continue;
      for (const vi of sliceVerts[s]) {
        const absX = Math.abs(positions[vi * 3] - torsoAxisX);
        if (absX <= innerCutX) continue;
        const yN = (positions[vi * 3 + 1] - bodyMinY) / height;
        if (absX <= (innerCutX + maxArmAbsX) * 0.55) {
          innerArmYs.push(yN);
        }
        if (absX >= maxArmAbsX * 0.72) {
          outerArmYs.push(yN);
        }
      }
    }
    const medInnerY = innerArmYs.length > 0 ? medianValues(innerArmYs) : armTopCeil - 0.06;
    const medOuterY = outerArmYs.length > 0 ? medianValues(outerArmYs) : medInnerY;
    const armSlopeDrop = medInnerY - medOuterY;
    poseType = armSlopeDrop <= 0.055 ? 'T' : 'A';
  }

  // Compute symmetryScore across X = torsoAxisX on core vertices
  let symMatches = 0;
  let symTotal = 0;
  const SYM_BINS_Y = 12;
  const SYM_BINS_X = 10;
  const symGrid = new Uint8Array(SYM_BINS_Y * SYM_BINS_X);
  const halfSymW = Math.max(1e-4, baseTorsoHalfW * 1.4);
  for (const vi of nonRigidIndices) {
    if (!coreMask[vi]) continue;
    const by = clamp(Math.floor(((positions[vi * 3 + 1] - bodyMinY) / height) * SYM_BINS_Y), 0, SYM_BINS_Y - 1);
    const nx = clamp(((positions[vi * 3] - torsoAxisX) / halfSymW) * 0.5 + 0.5, 0, 0.9999);
    const bx = Math.floor(nx * SYM_BINS_X);
    symGrid[by * SYM_BINS_X + bx] = 1;
  }
  for (let by = 0; by < SYM_BINS_Y; by++) {
    for (let bx = 0; bx < SYM_BINS_X; bx++) {
      const a = symGrid[by * SYM_BINS_X + bx];
      const b = symGrid[by * SYM_BINS_X + (SYM_BINS_X - 1 - bx)];
      if (a && b) symMatches++;
      if (a || b) symTotal++;
    }
  }
  const symmetryScore = symTotal > 0 ? symMatches / symTotal : 1;

  // Compute S3 CapsuleFit from coreMask vertices only
  const coreXs: number[] = [];
  const coreZs: number[] = [];
  let coreMinY = Infinity;
  let coreMaxY = -Infinity;
  let coreCount = 0;

  for (const vi of nonRigidIndices) {
    if (!coreMask[vi]) continue;
    coreCount++;
    coreXs.push(positions[vi * 3]);
    coreZs.push(positions[vi * 3 + 2]);
    const y = positions[vi * 3 + 1];
    if (y < coreMinY) coreMinY = y;
    if (y > coreMaxY) coreMaxY = y;
  }

  // Fallback safety if coreMask somehow filtered almost everything
  if (coreCount < 8) {
    for (const vi of nonRigidIndices) coreMask[vi] = 1;
    coreCount = nonRigidIndices.length;
    coreMinY = bodyMinY;
    coreMaxY = bodyMaxY;
  }

  const coreHeightRaw = Math.max(1e-4, coreMaxY - coreMinY);
  const axisX = torsoAxisX;
  const axisZ = torsoAxisZ;

  // Core horizontal distances in 15%..75% (or slice-equalized 15%..90% for chibi so the giant head counts fairly)
  const bandDistances: number[] = [];
  if (proportion === 'chibi') {
    const startS = Math.floor(0.15 * SLICE_COUNT);
    const endS = Math.floor(0.92 * SLICE_COUNT);
    for (let s = startS; s <= endS; s++) {
      const sDists: number[] = [];
      for (const vi of sliceVerts[s]) {
        if (!coreMask[vi]) continue;
        sDists.push(Math.hypot(positions[vi * 3] - axisX, positions[vi * 3 + 2] - axisZ));
      }
      if (sDists.length === 0) continue;
      sDists.sort((a, b) => a - b);
      // Push balanced p50 & p90 per vertical slice so vertex density doesn't erase chibi's 40%-tall head
      bandDistances.push(
        percentileSorted(sDists, sDists.length, 0.5),
        percentileSorted(sDists, sDists.length, 0.9)
      );
    }
  } else {
    const bandLo = coreMinY + 0.15 * coreHeightRaw;
    const bandHi = coreMinY + 0.75 * coreHeightRaw;
    for (const vi of nonRigidIndices) {
      if (!coreMask[vi]) continue;
      const y = positions[vi * 3 + 1];
      if (y >= bandLo && y <= bandHi) {
        bandDistances.push(Math.hypot(positions[vi * 3] - axisX, positions[vi * 3 + 2] - axisZ));
      }
    }
  }
  bandDistances.sort((a, b) => a - b);
  const rawP90 =
    bandDistances.length > 0
      ? percentileSorted(bandDistances, bandDistances.length, 0.90)
      : proportion === 'chibi'
        ? coreHeightRaw * 0.22
        : coreHeightRaw * 0.13;

  const minClampRatio = proportion === 'chibi' ? 0.15 : 0.08;
  const maxClampRatio = proportion === 'chibi' ? 0.35 : 0.18;
  const clampMin = minClampRatio * coreHeightRaw;
  const clampMax = maxClampRatio * coreHeightRaw;

  const autoRadiusRaw = rawP90 + 0.01; // + 1 cm padding per spec
  let autoRadius = clamp(autoRadiusRaw, clampMin, clampMax);
  const clamped = Math.abs(autoRadius - autoRadiusRaw) > 1e-6;

  const evalContainedAt = (rVal: number, offY: number, hVal: number): number => {
    const yBot = offY + rVal;
    const yTop = offY + Math.max(rVal, hVal - rVal);
    const rLimSq = (rVal + 1e-3) * (rVal + 1e-3);
    let inside = 0;
    for (const vi of nonRigidIndices) {
      if (!coreMask[vi]) continue;
      const x = positions[vi * 3];
      const y = positions[vi * 3 + 1];
      const z = positions[vi * 3 + 2];
      const sy = clamp(y, yBot, yTop);
      const dSq = (x - axisX) * (x - axisX) + (y - sy) * (y - sy) + (z - axisZ) * (z - axisZ);
      if (dSq <= rLimSq) inside++;
    }
    return coreCount > 0 ? inside / coreCount : 0;
  };

  const finalHeight = Math.max(0.1, overrides?.heightMeters ?? coreHeightRaw);
  const finalOffsetY = overrides?.offsetYMeters ?? 0;

  // If P90 + 1cm gives < 95.5% containment (e.g. chibi rounded dome or boot corner), nudge up conservatively
  // without exceeding oversize 1.28 * rawP90 or clampMax
  if (!overrides?.radiusMeters) {
    const initialContained = evalContainedAt(autoRadius, finalOffsetY, finalHeight);
    if (initialContained < 0.955) {
      const upperAllowed = Math.min(clampMax, Math.max(autoRadius, rawP90 * 1.28));
      if (upperAllowed > autoRadius + 1e-4) {
        let lo = autoRadius;
        let hi = upperAllowed;
        if (evalContainedAt(hi, finalOffsetY, finalHeight) >= 0.955) {
          for (let iter = 0; iter < 12; iter++) {
            const mid = (lo + hi) * 0.5;
            if (evalContainedAt(mid, finalOffsetY, finalHeight) >= 0.955) hi = mid;
            else lo = mid;
          }
          autoRadius = hi;
        } else {
          autoRadius = upperAllowed;
        }
      }
    }
  }

  const finalRadius = Math.max(0.03, overrides?.radiusMeters ?? autoRadius);
  const halfSegment = Math.max(0, finalHeight * 0.5 - finalRadius);
  const containedRatio = evalContainedAt(finalRadius, finalOffsetY, finalHeight);
  const oversizeRatio = finalRadius / Math.max(1e-4, rawP90);

  // Hurtbox segments (head, torso, legs, and arms if inside)
  const buildSegmentHurtbox = (
    name: 'head' | 'torso' | 'legs' | 'arms',
    y0Frac: number,
    y1Frac: number,
    includeArms: boolean
  ) => {
    const segY0 = coreMinY + y0Frac * coreHeightRaw;
    const segY1 = coreMinY + y1Frac * coreHeightRaw;
    const segDists: number[] = [];
    const segXs: number[] = [];
    const segZs: number[] = [];
    for (const vi of nonRigidIndices) {
      if (!includeArms && !coreMask[vi]) continue;
      if (includeArms && coreMask[vi]) continue;
      const y = positions[vi * 3 + 1];
      if (y >= segY0 && y <= segY1) {
        segXs.push(positions[vi * 3]);
        segZs.push(positions[vi * 3 + 2]);
      }
    }
    if (segXs.length < 4) return null;
    const cx = medianValues(segXs);
    const cz = medianValues(segZs);
    for (let i = 0; i < segXs.length; i++) {
      segDists.push(Math.hypot(segXs[i] - cx, segZs[i] - cz));
    }
    segDists.sort((a, b) => a - b);
    const segR = clamp(
      percentileSorted(segDists, segDists.length, 0.90) + 0.01,
      0.04,
      finalRadius * 1.25
    );
    return {
      name,
      radius: Number(segR.toFixed(4)),
      height: Number(Math.max(0.05, segY1 - segY0).toFixed(4)),
      center: [Number(cx.toFixed(4)), Number(((segY0 + segY1) * 0.5).toFixed(4)), Number(cz.toFixed(4))] as [
        number,
        number,
        number,
      ],
    };
  };

  const hurtboxes: CapsuleFitMath['hurtboxes'] = [];
  const headHB = buildSegmentHurtbox('head', Math.max(0.55, 1 - headRatio), 1.0, false);
  const torsoHB = buildSegmentHurtbox('torso', proportion === 'chibi' ? 0.25 : 0.45, Math.min(0.88, 1 - headRatio), false);
  const legsHB = buildSegmentHurtbox('legs', 0.0, proportion === 'chibi' ? 0.28 : 0.48, false);
  if (headHB) hurtboxes.push(headHB);
  if (torsoHB) hurtboxes.push(torsoHB);
  if (legsHB) hurtboxes.push(legsHB);

  // Old bounding-box style capsule for UI comparison ("So sánh BBox cũ")
  const oldBboxRadius = Math.max(0.05, Math.min(allMaxX - allMinX, allMaxZ - allMinZ) * 0.5);
  const oldBboxHeight = Math.max(0.1, allMaxY - allMinY);

  return {
    analysis: {
      min: [bodyMinX, bodyMinY, bodyMinZ],
      max: [bodyMaxX, bodyMaxY, bodyMaxZ],
      size: [bodySizeX, height, bodySizeZ],
      slices,
      poseType,
      proportion,
      headRatio,
      coreMask,
      appendages,
      symmetryScore,
    },
    capsule: {
      radius: Number(finalRadius.toFixed(4)),
      height: Number(finalHeight.toFixed(4)),
      centerXZ: [Number(axisX.toFixed(4)), Number(axisZ.toFixed(4))],
      offsetY: Number(finalOffsetY.toFixed(4)),
      halfSegment: Number(halfSegment.toFixed(4)),
      center: [
        Number(axisX.toFixed(4)),
        Number((finalOffsetY + finalHeight * 0.5).toFixed(4)),
        Number(axisZ.toFixed(4)),
      ],
      hurtboxes,
      containedRatio: Number(containedRatio.toFixed(4)),
      oversizeRatio: Number(oversizeRatio.toFixed(4)),
      bboxComparison: {
        radius: Number(oldBboxRadius.toFixed(4)),
        height: Number(oldBboxHeight.toFixed(4)),
        center: [
          Number(((allMinX + allMaxX) * 0.5).toFixed(4)),
          Number(((allMinY + allMaxY) * 0.5).toFixed(4)),
          Number(((allMinZ + allMaxZ) * 0.5).toFixed(4)),
        ],
      },
      coreVertexCount: coreCount,
      excludedVertexCount: vertexCount - coreCount,
      clamped,
      clampRangeMeters: [Number(clampMin.toFixed(4)), Number(clampMax.toFixed(4))],
      proportion,
    },
  };
}
