import type {
  ArmPcaInfo,
  BodyAnalysis,
  LandmarkName,
  LandmarkPoint,
  Landmarks,
  PoseType,
  ProportionProfile,
  SkeletonBoneFit,
  SkeletonFit,
  SkeletonSanityCheck,
  SliceProfile,
  VoxelGridSummary,
} from './types';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function medianValues(vals: number[]): number {
  if (vals.length === 0) return 0;
  const sorted = [...vals].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5;
}

function dist3(a: readonly number[], b: readonly number[]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function sub3(a: readonly number[], b: readonly number[]): [number, number, number] {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function add3(a: readonly number[], b: readonly number[]): [number, number, number] {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function scale3(a: readonly number[], s: number): [number, number, number] {
  return [a[0] * s, a[1] * s, a[2] * s];
}

function lerp3(
  a: readonly number[],
  b: readonly number[],
  t: number
): [number, number, number] {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

function dot3(a: readonly number[], b: readonly number[]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a: readonly number[], b: readonly number[]): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function norm3(a: readonly number[]): [number, number, number] {
  const len = Math.hypot(a[0], a[1], a[2]);
  if (len < 1e-8) return [0, 1, 0];
  return [a[0] / len, a[1] / len, a[2] / len];
}

/**
 * 3x3 symmetric Jacobi eigen decomposition, returns dominant eigenvector + eigenvalues sorted desc.
 */
function symmetricEigen3(cxx: number, cxy: number, cxz: number, cyy: number, cyz: number, czz: number): {
  axis: [number, number, number];
  eigenvalues: [number, number, number];
} {
  const A = [
    [cxx, cxy, cxz],
    [cxy, cyy, cyz],
    [cxz, cyz, czz],
  ];
  const V = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];

  for (let sweep = 0; sweep < 15; sweep++) {
    for (let p = 0; p < 2; p++) {
      for (let q = p + 1; q < 3; q++) {
        const apq = A[p][q];
        if (Math.abs(apq) < 1e-12) continue;
        const app = A[p][p];
        const aqq = A[q][q];
        const tau = (aqq - app) / (2 * apq);
        const t =
          tau >= 0 ? 1 / (tau + Math.sqrt(1 + tau * tau)) : -1 / (-tau + Math.sqrt(1 + tau * tau));
        const c = 1 / Math.sqrt(1 + t * t);
        const s = t * c;

        A[p][p] = app - t * apq;
        A[q][q] = aqq + t * apq;
        A[p][q] = 0;
        A[q][p] = 0;

        for (let r = 0; r < 3; r++) {
          if (r === p || r === q) continue;
          const arp = A[r][p];
          const arq = A[r][q];
          A[r][p] = c * arp - s * arq;
          A[p][r] = A[r][p];
          A[r][q] = s * arp + c * arq;
          A[q][r] = A[r][q];
        }
        for (let r = 0; r < 3; r++) {
          const vrp = V[r][p];
          const vrq = V[r][q];
          V[r][p] = c * vrp - s * vrq;
          V[r][q] = s * vrp + c * vrq;
        }
      }
    }
  }

  const pairs = [
    { val: A[0][0], vec: [V[0][0], V[1][0], V[2][0]] as [number, number, number] },
    { val: A[1][1], vec: [V[0][1], V[1][1], V[2][1]] as [number, number, number] },
    { val: A[2][2], vec: [V[0][2], V[1][2], V[2][2]] as [number, number, number] },
  ].sort((a, b) => b.val - a.val);

  return {
    axis: norm3(pairs[0].vec),
    eigenvalues: [Math.max(0, pairs[0].val), Math.max(0, pairs[1].val), Math.max(0, pairs[2].val)],
  };
}

function computeArmPca(
  side: 'L' | 'R',
  pts: number[],
  torsoCenterXZ: [number, number]
): ArmPcaInfo | undefined {
  const count = pts.length / 3;
  if (count < 6) return undefined;

  let mx = 0,
    my = 0,
    mz = 0;
  for (let i = 0; i < count; i++) {
    mx += pts[i * 3];
    my += pts[i * 3 + 1];
    mz += pts[i * 3 + 2];
  }
  mx /= count;
  my /= count;
  mz /= count;

  let cxx = 0,
    cxy = 0,
    cxz = 0,
    cyy = 0,
    cyz = 0,
    czz = 0;
  for (let i = 0; i < count; i++) {
    const dx = pts[i * 3] - mx;
    const dy = pts[i * 3 + 1] - my;
    const dz = pts[i * 3 + 2] - mz;
    cxx += dx * dx;
    cxy += dx * dy;
    cxz += dx * dz;
    cyy += dy * dy;
    cyz += dy * dz;
    czz += dz * dz;
  }
  cxx /= count;
  cxy /= count;
  cxz /= count;
  cyy /= count;
  cyz /= count;
  czz /= count;

  const { axis: rawAxis, eigenvalues } = symmetricEigen3(cxx, cxy, cxz, cyy, cyz, czz);
  const sideSign = side === 'L' ? 1 : -1;
  // Orient axis outward away from the central spine (shoulder -> wrist)
  const dirToMean: [number, number, number] = [mx - torsoCenterXZ[0], 0, mz - torsoCenterXZ[1]];
  let axis = rawAxis;
  if (dot3(axis, [sideSign, 0, 0]) < -0.05 || (Math.abs(axis[0]) <= 0.05 && dot3(axis, dirToMean) < 0)) {
    axis = [-rawAxis[0], -rawAxis[1], -rawAxis[2]];
  }

  let minProj = Infinity;
  let maxProj = -Infinity;
  for (let i = 0; i < count; i++) {
    const px = pts[i * 3] - mx;
    const py = pts[i * 3 + 1] - my;
    const pz = pts[i * 3 + 2] - mz;
    const proj = px * axis[0] + py * axis[1] + pz * axis[2];
    if (proj < minProj) minProj = proj;
    if (proj > maxProj) maxProj = proj;
  }

  const length = Math.max(0, maxProj - minProj);
  const origin: [number, number, number] = [
    mx + axis[0] * minProj,
    my + axis[1] * minProj,
    mz + axis[2] * minProj,
  ];
  const handTip: [number, number, number] = [
    mx + axis[0] * maxProj,
    my + axis[1] * maxProj,
    mz + axis[2] * maxProj,
  ];

  // Check middle [0.35..0.65] span to capture true elbow bend offset perpendicular to main axis
  let sumEx = 0,
    sumEy = 0,
    sumEz = 0,
    midN = 0;
  for (let i = 0; i < count; i++) {
    const px = pts[i * 3] - mx;
    const py = pts[i * 3 + 1] - my;
    const pz = pts[i * 3 + 2] - mz;
    const proj = px * axis[0] + py * axis[1] + pz * axis[2];
    const t = length > 1e-5 ? (proj - minProj) / length : 0.5;
    if (t >= 0.35 && t <= 0.65) {
      sumEx += pts[i * 3];
      sumEy += pts[i * 3 + 1];
      sumEz += pts[i * 3 + 2];
      midN++;
    }
  }
  const elbowBendPoint: [number, number, number] =
    midN > 0 ? [sumEx / midN, sumEy / midN, sumEz / midN] : lerp3(origin, handTip, 0.5);

  const eigSum = eigenvalues[0] + eigenvalues[1] + eigenvalues[2] + 1e-8;
  return {
    side,
    origin,
    axis,
    length,
    handTip,
    elbowBendPoint,
    linearity: eigenvalues[0] / eigSum,
  };
}

/**
 * S2 FULL: ~64^3 surface voxelization + exterior flood fill + 128 horizontal slices + Arm Lobe PCA.
 */
export function analyzeBodyFullMath(
  positions: Float32Array,
  indices: Uint32Array | null,
  vertexComponentIds: Int32Array | null,
  rigidComponentIds: Set<number>,
  s3Base: BodyAnalysis
): BodyAnalysis {
  const vertexCount = Math.floor(positions.length / 3);
  const [bMinX, bMinY, bMinZ] = s3Base.bounds.min;
  const [bMaxX, bMaxY, bMaxZ] = s3Base.bounds.max;
  const sizeX = Math.max(1e-4, bMaxX - bMinX);
  const sizeY = Math.max(1e-4, bMaxY - bMinY);
  const sizeZ = Math.max(1e-4, bMaxZ - bMinZ);
  const maxExtent = Math.max(sizeX, sizeY, sizeZ);

  // Target <= 62 interior voxels + 2 outer padding layers = max 64 per axis
  const voxelSize = maxExtent / 58;
  const nx = clamp(Math.ceil(sizeX / voxelSize) + 2, 8, 64);
  const ny = clamp(Math.ceil(sizeY / voxelSize) + 2, 8, 64);
  const nz = clamp(Math.ceil(sizeZ / voxelSize) + 2, 8, 64);
  const gMinX = bMinX - voxelSize;
  const gMinY = bMinY - voxelSize;
  const gMinZ = bMinZ - voxelSize;

  const totalCells = nx * ny * nz;
  const grid = new Uint8Array(totalCells); // 0=unvisited, 1=surface, 2=outside_air

  const isRigidVert = new Uint8Array(vertexCount);
  if (vertexComponentIds) {
    for (let i = 0; i < vertexCount; i++) {
      if (rigidComponentIds.has(vertexComponentIds[i])) isRigidVert[i] = 1;
    }
  }

  const markPoint = (x: number, y: number, z: number) => {
    const ix = clamp(Math.floor((x - gMinX) / voxelSize), 1, nx - 2);
    const iy = clamp(Math.floor((y - gMinY) / voxelSize), 1, ny - 2);
    const iz = clamp(Math.floor((z - gMinZ) / voxelSize), 1, nz - 2);
    grid[(iy * nz + iz) * nx + ix] = 1;
  };

  for (let i = 0; i < vertexCount; i++) {
    if (isRigidVert[i]) continue;
    markPoint(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]);
  }

  // Rasterize triangle interior points so coarse meshes close cleanly in the voxel grid
  if (indices && indices.length >= 3) {
    const triCount = Math.floor(indices.length / 3);
    const step = triCount > 50000 ? Math.floor(triCount / 50000) : 1;
    for (let t = 0; t < triCount; t += step) {
      const i0 = indices[t * 3];
      const i1 = indices[t * 3 + 1];
      const i2 = indices[t * 3 + 2];
      if (isRigidVert[i0]) continue;
      const ax = positions[i0 * 3], ay = positions[i0 * 3 + 1], az = positions[i0 * 3 + 2];
      const bx = positions[i1 * 3], by = positions[i1 * 3 + 1], bz = positions[i1 * 3 + 2];
      const cx = positions[i2 * 3], cy = positions[i2 * 3 + 1], cz = positions[i2 * 3 + 2];
      const maxEdge = Math.max(
        Math.hypot(bx - ax, by - ay, bz - az),
        Math.hypot(cx - bx, cy - by, cz - bz),
        Math.hypot(ax - cx, ay - cy, az - cz)
      );
      const sub = clamp(Math.ceil(maxEdge / (voxelSize * 0.75)), 1, 10);
      for (let u = 0; u <= sub; u++) {
        for (let v = 0; v <= sub - u; v++) {
          const w0 = u / sub;
          const w1 = v / sub;
          const w2 = 1 - w0 - w1;
          markPoint(
            ax * w0 + bx * w1 + cx * w2,
            ay * w0 + by * w1 + cy * w2,
            az * w0 + bz * w1 + cz * w2
          );
        }
      }
    }
  }

  let surfaceCount = 0;
  for (let c = 0; c < totalCells; c++) {
    if (grid[c] === 1) surfaceCount++;
  }

  // Exterior BFS flood fill from (0, 0, 0)
  const queue = new Int32Array(totalCells);
  let qHead = 0;
  let qTail = 0;
  if (grid[0] === 0) {
    grid[0] = 2;
    queue[qTail++] = 0;
  }
  const strideY = nz * nx;
  const strideZ = nx;
  while (qHead < qTail) {
    const idx = queue[qHead++];
    const iy = Math.floor(idx / strideY);
    const rem = idx - iy * strideY;
    const iz = Math.floor(rem / strideZ);
    const ix = rem - iz * strideZ;

    if (ix > 0 && grid[idx - 1] === 0) {
      grid[idx - 1] = 2;
      queue[qTail++] = idx - 1;
    }
    if (ix + 1 < nx && grid[idx + 1] === 0) {
      grid[idx + 1] = 2;
      queue[qTail++] = idx + 1;
    }
    if (iz > 0 && grid[idx - strideZ] === 0) {
      grid[idx - strideZ] = 2;
      queue[qTail++] = idx - strideZ;
    }
    if (iz + 1 < nz && grid[idx + strideZ] === 0) {
      grid[idx + strideZ] = 2;
      queue[qTail++] = idx + strideZ;
    }
    if (iy > 0 && grid[idx - strideY] === 0) {
      grid[idx - strideY] = 2;
      queue[qTail++] = idx - strideY;
    }
    if (iy + 1 < ny && grid[idx + strideY] === 0) {
      grid[idx + strideY] = 2;
      queue[qTail++] = idx + strideY;
    }
  }

  let filledCount = 0;
  for (let c = 0; c < totalCells; c++) {
    if (grid[c] !== 2) filledCount++;
  }

  const voxelGrid: VoxelGridSummary = {
    dims: [nx, ny, nz],
    min: [gMinX, gMinY, gMinZ],
    voxelSize,
    surfaceCount,
    filledCount,
  };

  // Build 128 horizontal slices from vertices + triangle crossings + blob connectivity
  const SLICE_COUNT = 128;
  const slicePointsXZ: number[][] = Array.from({ length: SLICE_COUNT }, () => []);
  const sliceSegXs: number[][] = Array.from({ length: SLICE_COUNT }, () => []);
  for (let i = 0; i < vertexCount; i++) {
    if (isRigidVert[i]) continue;
    const yN = clamp((positions[i * 3 + 1] - bMinY) / sizeY, 0, 0.9999);
    const s = Math.floor(yN * SLICE_COUNT);
    slicePointsXZ[s].push(positions[i * 3], positions[i * 3 + 2]);
  }
  if (indices && indices.length >= 3) {
    const triCount = Math.floor(indices.length / 3);
    const triStep = triCount > 45000 ? Math.floor(triCount / 45000) : 1;
    const invSliceH = SLICE_COUNT / sizeY;
    const triVerts = [0, 0, 0];
    for (let t = 0; t < triCount; t += triStep) {
      const i0 = indices[t * 3];
      const i1 = indices[t * 3 + 1];
      const i2 = indices[t * 3 + 2];
      if (isRigidVert[i0]) continue;
      triVerts[0] = i0;
      triVerts[1] = i1;
      triVerts[2] = i2;
      const yLo = Math.min(positions[i0 * 3 + 1], positions[i1 * 3 + 1], positions[i2 * 3 + 1]);
      const yHi = Math.max(positions[i0 * 3 + 1], positions[i1 * 3 + 1], positions[i2 * 3 + 1]);
      if (yHi - yLo < 1e-7) continue;
      const sStart = Math.max(0, Math.ceil((yLo - bMinY) * invSliceH - 0.5));
      const sEnd = Math.min(SLICE_COUNT - 1, Math.floor((yHi - bMinY) * invSliceH - 0.5));
      if (sEnd < sStart) continue;
      const stepS = sEnd - sStart > 32 ? 2 : 1;
      for (let s = sStart; s <= sEnd; s += stepS) {
        const yPlane = bMinY + ((s + 0.5) / SLICE_COUNT) * sizeY;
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
        if (hits >= 2) sliceSegXs[s].push(segMinX, segMaxX);
      }
    }
  }

  // Estimate torso symmetry plane X from upper core vertices
  const symXs: number[] = [];
  const symZs: number[] = [];
  for (let i = 0; i < vertexCount; i++) {
    if (isRigidVert[i]) continue;
    const yN = (positions[i * 3 + 1] - bMinY) / sizeY;
    if (yN >= 0.40) symXs.push(positions[i * 3]);
    if (yN >= 0.55) symZs.push(positions[i * 3 + 2]);
  }
  symXs.sort((a, b) => a - b);
  symZs.sort((a, b) => a - b);
  const symX =
    symXs.length > 4
      ? (symXs[Math.floor((symXs.length - 1) * 0.1)] + symXs[Math.floor((symXs.length - 1) * 0.9)]) *
        0.5
      : (bMinX + bMaxX) * 0.5;
  const centerZ =
    symZs.length > 4
      ? (symZs[Math.floor((symZs.length - 1) * 0.15)] + symZs[Math.floor((symZs.length - 1) * 0.85)]) *
        0.5
      : (bMinZ + bMaxZ) * 0.5;

  const slices128: SliceProfile[] = [];
  const X_BINS = 32;
  for (let s = 0; s < SLICE_COUNT; s++) {
    const pts = slicePointsXZ[s];
    const ptCount = pts.length >> 1;
    const yRatio = (s + 0.5) / SLICE_COUNT;
    const yMeters = bMinY + yRatio * sizeY;
    if (ptCount === 0) {
      slices128.push({
        yRatio,
        yMeters,
        minX: symX,
        maxX: symX,
        minZ: centerZ,
        maxZ: centerZ,
        width: 0,
        depth: 0,
        centroid: [symX, yMeters, centerZ],
        blobCount: 0,
      });
      continue;
    }
    const occ = new Uint8Array(X_BINS);
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    let sumX = 0, sumZ = 0;
    for (let p = 0; p < ptCount; p++) {
      const x = pts[p * 2];
      const z = pts[p * 2 + 1];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
      sumX += x;
      sumZ += z;
      const bx = clamp(Math.floor(((x - bMinX) / sizeX) * X_BINS), 0, X_BINS - 1);
      occ[bx] = 1;
    }
    const segs = sliceSegXs[s];
    for (let k = 0; k < segs.length; k += 2) {
      const b0 = clamp(Math.floor(((segs[k] - bMinX) / sizeX) * X_BINS), 0, X_BINS - 1);
      const b1 = clamp(Math.floor(((segs[k + 1] - bMinX) / sizeX) * X_BINS), 0, X_BINS - 1);
      for (let b = b0; b <= b1; b++) occ[b] = 1;
    }
    let blobCount = 0;
    let inBlob = false;
    for (let b = 0; b < X_BINS; b++) {
      if (occ[b] && !inBlob) {
        blobCount++;
        inBlob = true;
      } else if (!occ[b]) {
        inBlob = false;
      }
    }
    slices128.push({
      yRatio,
      yMeters,
      minX,
      maxX,
      minZ,
      maxZ,
      width: maxX - minX,
      depth: maxZ - minZ,
      centroid: [sumX / ptCount, yMeters, sumZ / ptCount],
      blobCount,
    });
  }

  // Classify proportion using spec rule: <= 0.18 realistic, 0.18..0.28 stocky, > 0.28 chibi
  const headRatio = s3Base.headRatio;
  const proportion: ProportionProfile =
    headRatio > 0.28 ? 'chibi' : headRatio > 0.18 ? 'stocky' : 'realistic';

  // Waist / mid-torso half-width to separate protruding arm lobes without leaking torso sides
  const waistLo = proportion === 'chibi' ? 0.31 : 0.55;
  const waistHi = proportion === 'chibi' ? 0.41 : 0.65;
  const waistFilterMax = sizeY * (proportion === 'chibi' ? 0.19 : 0.135);
  let maxWaistAbsX = 0;
  let waistCount = 0;
  for (let i = 0; i < vertexCount; i++) {
    if (isRigidVert[i]) continue;
    const yN = (positions[i * 3 + 1] - bMinY) / sizeY;
    if (yN < waistLo || yN > waistHi) continue;
    const ax = Math.abs(positions[i * 3] - symX);
    if (ax < waistFilterMax) {
      waistCount++;
      if (ax > maxWaistAbsX) maxWaistAbsX = ax;
    }
  }
  const torsoHalfW =
    waistCount >= 4
      ? clamp(maxWaistAbsX, sizeY * 0.06, sizeY * 0.18)
      : sizeY * 0.11;

  // Arm PCA on protruding arm lobe vertices outside torso half-width (above thigh level)
  const armFloor = proportion === 'chibi' ? 0.28 : 0.52;
  const armCeil = 1 - headRatio + 0.03;
  const leftArmPts: number[] = [];
  const rightArmPts: number[] = [];
  let maxArmAbsX = 0;

  const armInnerX = torsoHalfW * 1.035;
  for (let i = 0; i < vertexCount; i++) {
    if (isRigidVert[i]) continue;
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];
    const yN = (y - bMinY) / sizeY;
    if (yN < armFloor || yN > armCeil) continue;
    const dx = x - symX;
    const ax = Math.abs(dx);
    if (ax <= armInnerX) continue;
    if (ax > maxArmAbsX) maxArmAbsX = ax;
    if (dx > 0) leftArmPts.push(x, y, z);
    else rightArmPts.push(x, y, z);
  }
  // Sample triangle midpoints so long low-ring cylinders (e.g. CapsuleGeometry shafts) contribute evenly along arm axis
  if (indices && indices.length >= 3) {
    const triTotal = Math.floor(indices.length / 3);
    const step = triTotal > 40000 ? Math.floor(triTotal / 40000) : 1;
    for (let t = 0; t < triTotal; t += step) {
      const i0 = indices[t * 3];
      const i1 = indices[t * 3 + 1];
      const i2 = indices[t * 3 + 2];
      if (isRigidVert[i0]) continue;
      const cx = (positions[i0 * 3] + positions[i1 * 3] + positions[i2 * 3]) / 3;
      const cy = (positions[i0 * 3 + 1] + positions[i1 * 3 + 1] + positions[i2 * 3 + 1]) / 3;
      const cz = (positions[i0 * 3 + 2] + positions[i1 * 3 + 2] + positions[i2 * 3 + 2]) / 3;
      const yN = (cy - bMinY) / sizeY;
      if (yN < armFloor || yN > armCeil) continue;
      const dx = cx - symX;
      const ax = Math.abs(dx);
      if (ax <= armInnerX) continue;
      if (ax > maxArmAbsX) maxArmAbsX = ax;
      if (dx > 0) leftArmPts.push(cx, cy, cz);
      else rightArmPts.push(cx, cy, cz);
    }
  }

  const leftPca = computeArmPca('L', leftArmPts, [symX, centerZ]);
  const rightPca = computeArmPca('R', rightArmPts, [symX, centerZ]);

  let poseType: PoseType = s3Base.poseType;
  const pcaSample = leftPca ?? rightPca;
  const armSpreadThreshold = Math.max(sizeY * 0.24, torsoHalfW * 1.35);
  if (pcaSample && maxArmAbsX > armSpreadThreshold && (leftArmPts.length >= 24 || rightArmPts.length >= 24)) {
    const absY = Math.abs(pcaSample.axis[1]);
    if (absY < 0.24) poseType = 'T';
    else if (pcaSample.axis[1] < -0.24 && pcaSample.axis[1] > -0.90) poseType = 'A';
    else if (pcaSample.axis[1] <= -0.90) poseType = 'arms_down';
    else poseType = 'other';
  } else if (maxArmAbsX <= torsoHalfW + sizeY * 0.08) {
    poseType = 'arms_down';
  }

  return {
    ...s3Base,
    slices128,
    proportion,
    poseType,
    symmetryPlaneX: symX,
    voxelGrid,
    armPca: {
      left: leftPca,
      right: rightPca,
    },
  };
}

interface ProportionPriors {
  chinNeckY: number;
  hipCenterY: number;
  crotchY: number;
  kneeY: number;
  ankleY: number;
  toeY: number;
  shoulderY: number;
  shoulderX: number;
  hipX: number;
}

function getPriors(proportion: ProportionProfile): ProportionPriors {
  if (proportion === 'chibi') {
    return {
      chinNeckY: 0.583,
      hipCenterY: 0.283,
      crotchY: 0.25,
      kneeY: 0.15,
      ankleY: 0.048,
      toeY: 0.025,
      shoulderY: 0.508,
      shoulderX: 0.133,
      hipX: 0.075,
    };
  }
  if (proportion === 'stocky') {
    return {
      chinNeckY: 0.74,
      hipCenterY: 0.42,
      crotchY: 0.37,
      kneeY: 0.21,
      ankleY: 0.045,
      toeY: 0.02,
      shoulderY: 0.66,
      shoulderX: 0.115,
      hipX: 0.065,
    };
  }
  return {
    chinNeckY: 0.835,
    hipCenterY: 0.50,
    crotchY: 0.455,
    kneeY: 0.267,
    ankleY: 0.045,
    toeY: 0.02,
    shoulderY: 0.767,
    shoulderX: 0.089,
    hipX: 0.056,
  };
}

/**
 * S4 LANDMARKS: Detect all 16 anatomical landmarks from S2 analysis + geometry, with confidence & mirror enforcement.
 */
export function computeLandmarksMath(
  positions: Float32Array,
  vertexComponentIds: Int32Array | null,
  rigidComponentIds: Set<number>,
  analysis: BodyAnalysis,
  userOverrides?: Partial<Record<LandmarkName, { pos: [number, number, number]; userEdited?: boolean }>>,
  options?: { mirrorEnforce?: boolean; armsConfirmed?: boolean }
): Landmarks {
  const vertexCount = Math.floor(positions.length / 3);
  const [bMinX, bMinY, bMinZ] = analysis.bounds.min;
  const [bMaxX, bMaxY, bMaxZ] = analysis.bounds.max;
  const height = Math.max(1e-4, bMaxY - bMinY);
  const symX = analysis.symmetryPlaneX ?? (bMinX + bMaxX) * 0.5;
  const centerZ = (bMinZ + bMaxZ) * 0.5;
  const priors = getPriors(analysis.proportion);
  const slices = analysis.slices128 && analysis.slices128.length > 0 ? analysis.slices128 : analysis.slices;

  const isRigidVert = new Uint8Array(vertexCount);
  if (vertexComponentIds) {
    for (let i = 0; i < vertexCount; i++) {
      if (rigidComponentIds.has(vertexComponentIds[i])) isRigidVert[i] = 1;
    }
  }

  // Helper: sample core vertices inside a height band [yN0, yN1] optionally filtered by side ('L'|'R'|'all')
  const sampleBand = (yN0: number, yN1: number, side: 'L' | 'R' | 'all' = 'all') => {
    const xs: number[] = [];
    const ys: number[] = [];
    const zs: number[] = [];
    for (let i = 0; i < vertexCount; i++) {
      if (isRigidVert[i]) continue;
      const x = positions[i * 3];
      const y = positions[i * 3 + 1];
      const z = positions[i * 3 + 2];
      const yN = (y - bMinY) / height;
      if (yN < yN0 || yN > yN1) continue;
      if (side === 'L' && x <= symX + 1e-4) continue;
      if (side === 'R' && x >= symX - 1e-4) continue;
      xs.push(x);
      ys.push(y);
      zs.push(z);
    }
    return { xs, ys, zs };
  };

  // 1. head_top
  const crown = sampleBand(0.95, 1.01, 'all');
  const headTopPos: [number, number, number] = [
    crown.xs.length > 0 ? medianValues(crown.xs) : symX,
    bMaxY,
    crown.zs.length > 0 ? medianValues(crown.zs) : centerZ,
  ];
  const headTopConf = crown.xs.length >= 3 ? 0.96 : 0.78;

  // 2. chin_neck: narrowest slice near expected neck window
  let bestNeckY = bMinY + priors.chinNeckY * height;
  let bestNeckMetric = Infinity;
  let foundNeckSlice = false;
  const neckLo = Math.max(0.45, priors.chinNeckY - 0.11);
  const neckHi = Math.min(0.94, priors.chinNeckY + 0.11);
  for (const s of slices) {
    if (s.blobCount === 0 || s.yRatio < neckLo || s.yRatio > neckHi) continue;
    const bandCore = sampleBand(s.yRatio - 0.012, s.yRatio + 0.012, 'all');
    let spanX = s.width;
    let spanZ = s.depth;
    if (bandCore.xs.length >= 4) {
      let lxMin = Infinity, lxMax = -Infinity, lzMin = Infinity, lzMax = -Infinity;
      for (let k = 0; k < bandCore.xs.length; k++) {
        const dx = Math.abs(bandCore.xs[k] - symX);
        if (dx > height * 0.22 && s.yRatio < 0.72) continue; // ignore horizontal arms at neck scan
        if (bandCore.xs[k] < lxMin) lxMin = bandCore.xs[k];
        if (bandCore.xs[k] > lxMax) lxMax = bandCore.xs[k];
        if (bandCore.zs[k] < lzMin) lzMin = bandCore.zs[k];
        if (bandCore.zs[k] > lzMax) lzMax = bandCore.zs[k];
      }
      if (lxMax > lxMin) spanX = lxMax - lxMin;
      if (lzMax > lzMin) spanZ = lzMax - lzMin;
    }
    const m = spanX + spanZ;
    if (m < bestNeckMetric) {
      bestNeckMetric = m;
      bestNeckY = s.yMeters;
      foundNeckSlice = true;
    }
  }
  const neckBand = sampleBand(
    (bestNeckY - bMinY) / height - 0.02,
    (bestNeckY - bMinY) / height + 0.02,
    'all'
  );
  const neckCoreXs = neckBand.xs.filter((vx) => Math.abs(vx - symX) < height * 0.18);
  const chinNeckPos: [number, number, number] = [
    neckCoreXs.length > 0 ? medianValues(neckCoreXs) : symX,
    clamp(bestNeckY, bMinY + (priors.chinNeckY - 0.08) * height, bMinY + (priors.chinNeckY + 0.08) * height),
    neckBand.zs.length > 0 ? medianValues(neckBand.zs) : centerZ,
  ];
  const neckDev = Math.abs((chinNeckPos[1] - bMinY) / height - priors.chinNeckY);
  const chinNeckConf = foundNeckSlice ? clamp(0.95 - neckDev * 2.5, 0.62, 0.96) : 0.6;

  // 3. crotch: highest vertical transition where two separate leg clusters merge into pelvis
  let crotchYRatio = priors.crotchY;
  let foundLegSplit = false;
  let lastSplitRatio = priors.crotchY;
  const crotchLo = Math.max(0.14, priors.crotchY - 0.12);
  const crotchHi = Math.min(0.62, priors.crotchY + 0.12);
  const midBandTol = height * 0.006;
  for (let yR = crotchLo; yR <= crotchHi; yR += 0.015) {
    const legSample = sampleBand(yR - 0.012, yR + 0.012, 'all');
    if (legSample.xs.length < 4) continue;
    const leftXs: number[] = [];
    const rightXs: number[] = [];
    for (const vx of legSample.xs) {
      if (vx > symX + midBandTol) leftXs.push(vx);
      else if (vx < symX - midBandTol) rightXs.push(vx);
    }
    if (leftXs.length >= 2 && rightXs.length >= 2) {
      const minLeft = Math.min(...leftXs);
      const maxRight = Math.max(...rightXs);
      if (minLeft - maxRight > height * 0.012) {
        lastSplitRatio = yR;
        foundLegSplit = true;
      }
    }
  }
  if (foundLegSplit) {
    crotchYRatio = clamp(
      lastSplitRatio + 0.015,
      Math.max(crotchLo, priors.crotchY - 0.045),
      Math.min(crotchHi, priors.crotchY + 0.045)
    );
  }
  const crotchBand = sampleBand(crotchYRatio - 0.025, crotchYRatio + 0.035, 'all');
  const crotchCoreZs = crotchBand.zs;
  const crotchPos: [number, number, number] = [
    symX,
    bMinY + crotchYRatio * height,
    crotchCoreZs.length > 0 ? medianValues(crotchCoreZs) : centerZ,
  ];
  const crotchConf = foundLegSplit
    ? clamp(0.94 - Math.abs(crotchYRatio - priors.crotchY) * 2.0, 0.72, 0.96)
    : 0.58;

  // 4. hip_center: sits in pelvis above crotch
  const hipOffsetRatio = analysis.proportion === 'chibi' ? 0.033 : 0.045;
  const hipYRatio = clamp(
    crotchYRatio + hipOffsetRatio,
    priors.hipCenterY - 0.025,
    priors.hipCenterY + 0.025
  );
  const hipBand = sampleBand(hipYRatio - 0.025, hipYRatio + 0.025, 'all');
  const hipZs = hipBand.zs;
  const hipCenterPos: [number, number, number] = [
    symX,
    bMinY + hipYRatio * height,
    hipZs.length > 0 ? medianValues(hipZs) : crotchPos[2],
  ];
  const hipConf = foundLegSplit ? 0.91 : 0.64;

  // 5. Legs: ankle, toe, knee for L and R
  const buildLegSide = (side: 'L' | 'R') => {
    const sign = side === 'L' ? 1 : -1;
    // Ankle = narrowest band in [0.04..0.09] above foot base
    let bestAnkleY = priors.ankleY;
    let bestAnkleSpan = Infinity;
    let ankleFound = false;
    for (let yR = 0.04; yR <= 0.095; yR += 0.012) {
      const b = sampleBand(yR - 0.012, yR + 0.012, side);
      if (b.xs.length < 3) continue;
      const spanX = Math.max(...b.xs) - Math.min(...b.xs);
      const spanZ = Math.max(...b.zs) - Math.min(...b.zs);
      const areaMetric = spanX + spanZ;
      if (areaMetric < bestAnkleSpan) {
        bestAnkleSpan = areaMetric;
        bestAnkleY = yR;
        ankleFound = true;
      }
    }
    const ankleBand = sampleBand(bestAnkleY - 0.015, bestAnkleY + 0.015, side);
    const anklePos: [number, number, number] = [
      ankleBand.xs.length > 0 ? medianValues(ankleBand.xs) : symX + sign * priors.hipX * height,
      bMinY + bestAnkleY * height,
      ankleBand.zs.length > 0 ? medianValues(ankleBand.zs) : centerZ,
    ];

    // Toe / foot center at bottom sole [0..0.032] so leg bottom hemisphere doesn't bias Z
    const footBand = sampleBand(0.0, 0.032, side);
    const footYMid =
      footBand.ys.length > 0 ? clamp(medianValues(footBand.ys), bMinY + 0.01 * height, bMinY + 0.04 * height) : bMinY + priors.toeY * height;
    const toePos: [number, number, number] = [
      footBand.xs.length > 0 ? medianValues(footBand.xs) : anklePos[0],
      footYMid,
      footBand.zs.length > 0 ? medianValues(footBand.zs) : centerZ + 0.04 * height,
    ];

    // Knee = midpoint between hip socket and ankle, aligned to leg column (guard torso dome overlap on chibi)
    const kneeYRatio = clamp(
      0.48 * hipYRatio + 0.52 * bestAnkleY,
      priors.kneeY - 0.05,
      priors.kneeY + 0.05
    );
    const kneeBand = sampleBand(kneeYRatio - 0.025, kneeYRatio + 0.025, side);
    const kneeBandSpan =
      kneeBand.xs.length >= 2 ? Math.max(...kneeBand.xs) - Math.min(...kneeBand.xs) : 0;
    const kneeLegXs =
      kneeBandSpan > height * 0.11
        ? []
        : kneeBand.xs.filter((vx) => Math.abs(vx - anklePos[0]) <= height * 0.045);
    const kneePos: [number, number, number] = [
      kneeLegXs.length > 0 ? medianValues(kneeLegXs) : anklePos[0],
      bMinY + kneeYRatio * height,
      kneeBand.zs.length > 0 ? medianValues(kneeBand.zs) : anklePos[2],
    ];

    return {
      ankle: { pos: anklePos, confidence: ankleFound ? 0.89 : 0.62, userEdited: false },
      toe: { pos: toePos, confidence: footBand.xs.length >= 3 ? 0.90 : 0.65, userEdited: false },
      knee: { pos: kneePos, confidence: kneeBand.xs.length >= 3 ? 0.88 : 0.62, userEdited: false },
    };
  };

  const legL = buildLegSide('L');
  const legR = buildLegSide('R');

  // 6. Arms: shoulder, elbow, wrist
  const needsArmsConfirmation = analysis.poseType === 'arms_down' || analysis.poseType === 'other';

  // Estimate torso shoulder half-width from torso slice below armpits
  const chestLo = Math.max(priors.hipCenterY + 0.03, priors.shoulderY - 0.14);
  const chestHi = Math.max(chestLo + 0.04, priors.shoulderY - 0.06);
  const chestBandYs = sampleBand(chestLo, chestHi, 'all');
  const maxTorsoFilter = height * (analysis.proportion === 'chibi' ? 0.20 : 0.115);
  const torsoShoulderHalfW = (() => {
    const candAbsX = chestBandYs.xs
      .map((vx) => Math.abs(vx - symX))
      .filter((ax) => ax < maxTorsoFilter);
    if (candAbsX.length < 4) return priors.shoulderX * height;
    candAbsX.sort((a, b) => a - b);
    const est = candAbsX[Math.floor((candAbsX.length - 1) * 0.92)];
    return clamp(est, height * 0.06, height * 0.18);
  })();

  const buildArmSide = (side: 'L' | 'R') => {
    const sign = side === 'L' ? 1 : -1;
    const pca = side === 'L' ? analysis.armPca?.left : analysis.armPca?.right;

    if (!needsArmsConfirmation && pca && pca.length > height * 0.09) {
      // Intersect PCA arm ray with lateral shoulder plane x = symX + sign * torsoShoulderHalfW
      const targetShoulderX = symX + sign * torsoShoulderHalfW;
      const dxAxis = pca.axis[0];
      let shoulderPos: [number, number, number];
      if (Math.abs(dxAxis) > 0.15) {
        const tShoulder = (targetShoulderX - pca.origin[0]) / dxAxis;
        const clampedT = clamp(tShoulder, -pca.length * 0.25, pca.length * 0.32);
        shoulderPos = add3(pca.origin, scale3(pca.axis, clampedT));
        shoulderPos[0] = targetShoulderX;
      } else {
        shoulderPos = [targetShoulderX, pca.origin[1], pca.origin[2]];
      }

      // Wrist retracted slightly inside handTip so wrist landmark lies inside hand/forearm capsule
      const wristInset = Math.min(pca.length * 0.12, height * 0.022);
      const wristPos = add3(pca.handTip, scale3(pca.axis, -wristInset));

      // Elbow from bent midpoint only if genuinely on the arm chord, otherwise 50% chord
      const midChord = lerp3(shoulderPos, wristPos, 0.5);
      const bendOk =
        Math.abs(pca.elbowBendPoint[0] - symX) > torsoShoulderHalfW * 1.05 &&
        dist3(pca.elbowBendPoint, midChord) < pca.length * 0.22;
      const elbowPos =
        bendOk && dist3(pca.elbowBendPoint, midChord) > height * 0.015
          ? pca.elbowBendPoint
          : midChord;

      const confBase = clamp(0.78 + pca.linearity * 0.2, 0.72, 0.96);
      return {
        shoulder: { pos: shoulderPos, confidence: confBase, userEdited: false },
        elbow: { pos: elbowPos, confidence: confBase - 0.04, userEdited: false },
        wrist: { pos: wristPos, confidence: confBase - 0.02, userEdited: false },
      };
    }

    // arms_down / fallback: snap to actual lateral mesh surface vertices (pulled slightly inward) with LOW confidence (<0.7)
    const snapInteriorLateral = (yRatio: number, fallbackX: number, fallbackZ: number): [number, number, number] => {
      const yMeters = bMinY + yRatio * height;
      const band = sampleBand(yRatio - 0.045, yRatio + 0.045, side);
      const pts: { x: number; z: number; ax: number }[] = [];
      for (let k = 0; k < band.xs.length; k++) {
        const z = band.zs[k];
        if (z < centerZ - height * 0.14) continue; // ignore rear capes
        const ax = Math.abs(band.xs[k] - symX);
        if (ax < torsoShoulderHalfW * 0.80 || ax > height * 0.30) continue;
        pts.push({ x: band.xs[k], z, ax });
      }
      if (pts.length < 3) {
        return [fallbackX, yMeters, fallbackZ];
      }
      pts.sort((a, b) => b.ax - a.ax);
      const topN = Math.max(2, Math.floor(pts.length * 0.14));
      const outerSlice = pts.slice(0, topN);
      const outerX = medianValues(outerSlice.map((p) => p.x));
      const outerZ = medianValues(outerSlice.map((p) => p.z));
      const insetX =
        symX +
        sign *
          clamp(
            Math.abs(outerX - symX) - height * 0.022,
            torsoShoulderHalfW * 0.85,
            height * 0.26
          );
      return [insetX, yMeters, outerZ];
    };

    const shYRatio = clamp(priors.shoulderY, 0.40, 0.86);
    const armBottomYRatio = clamp(hipYRatio + 0.02, 0.25, shYRatio - 0.16);
    const elbowYRatio = (shYRatio + armBottomYRatio) * 0.5;

    const shoulderPos = snapInteriorLateral(shYRatio, symX + sign * torsoShoulderHalfW, chinNeckPos[2]);
    const armSpanW = clamp(torsoShoulderHalfW + height * 0.02, torsoShoulderHalfW, height * 0.19);
    const elbowPos = snapInteriorLateral(elbowYRatio, symX + sign * armSpanW, shoulderPos[2]);
    const wristPos = snapInteriorLateral(armBottomYRatio, symX + sign * armSpanW, elbowPos[2]);

    return {
      shoulder: {
        pos: shoulderPos,
        confidence: 0.48,
        userEdited: false,
        reason: 'Tay sát thân (arms_down) — cần người dùng kiểm tra và xác nhận',
      },
      elbow: {
        pos: elbowPos,
        confidence: 0.44,
        userEdited: false,
        reason: 'Tay sát thân (arms_down) — cần người dùng kiểm tra và xác nhận',
      },
      wrist: {
        pos: wristPos,
        confidence: 0.42,
        userEdited: false,
        reason: 'Tay sát thân (arms_down) — cần người dùng kiểm tra và xác nhận',
      },
    };
  };

  const armL = buildArmSide('L');
  const armR = buildArmSide('R');

  const rawPoints: Record<LandmarkName, LandmarkPoint> = {
    head_top: { pos: headTopPos, confidence: headTopConf, userEdited: false },
    chin_neck: { pos: chinNeckPos, confidence: chinNeckConf, userEdited: false },
    shoulder_l: armL.shoulder,
    shoulder_r: armR.shoulder,
    elbow_l: armL.elbow,
    elbow_r: armR.elbow,
    wrist_l: armL.wrist,
    wrist_r: armR.wrist,
    hip_center: { pos: hipCenterPos, confidence: hipConf, userEdited: false },
    crotch: { pos: crotchPos, confidence: crotchConf, userEdited: false },
    knee_l: legL.knee,
    knee_r: legR.knee,
    ankle_l: legL.ankle,
    ankle_r: legR.ankle,
    toe_l: legL.toe,
    toe_r: legR.toe,
  };

  // Compute raw L/R symmetry discrepancy before optional mirror enforcement
  const PAIRS: [LandmarkName, LandmarkName][] = [
    ['shoulder_l', 'shoulder_r'],
    ['elbow_l', 'elbow_r'],
    ['wrist_l', 'wrist_r'],
    ['knee_l', 'knee_r'],
    ['ankle_l', 'ankle_r'],
    ['toe_l', 'toe_r'],
  ];

  const measureSymError = (pts: Record<LandmarkName, LandmarkPoint>): number => {
    let maxErr = 0;
    for (const [lKey, rKey] of PAIRS) {
      const l = pts[lKey].pos;
      const r = pts[rKey].pos;
      const rMirrored: [number, number, number] = [2 * symX - r[0], r[1], r[2]];
      const err = dist3(l, rMirrored) / height;
      if (err > maxErr) maxErr = err;
    }
    return maxErr;
  };

  const rawSymErr = measureSymError(rawPoints);
  const shouldMirror =
    options?.mirrorEnforce !== undefined ? options.mirrorEnforce : analysis.symmetryScore >= 0.8;

  if (shouldMirror) {
    for (const [lKey, rKey] of PAIRS) {
      const l = rawPoints[lKey].pos;
      const r = rawPoints[rKey].pos;
      const offX = Math.abs((l[0] - symX - (symX - r[0])) * 0.5) > 0 ? Math.abs(l[0] - r[0]) * 0.5 : Math.abs(l[0] - symX);
      const avgY = (l[1] + r[1]) * 0.5;
      const avgZ = (l[2] + r[2]) * 0.5;
      rawPoints[lKey] = { ...rawPoints[lKey], pos: [symX + offX, avgY, avgZ] };
      rawPoints[rKey] = { ...rawPoints[rKey], pos: [symX - offX, avgY, avgZ] };
    }
  }

  // Apply explicit user edits and enforce L/R mirror on edited pairs when mirrorEnforce is active
  if (userOverrides) {
    const mirrorMap = new Map<LandmarkName, LandmarkName>();
    for (const [lKey, rKey] of PAIRS) {
      mirrorMap.set(lKey, rKey);
      mirrorMap.set(rKey, lKey);
    }
    for (const key of Object.keys(userOverrides) as LandmarkName[]) {
      const ov = userOverrides[key];
      if (!ov) continue;
      rawPoints[key] = {
        pos: [ov.pos[0], ov.pos[1], ov.pos[2]],
        confidence: 1.0,
        userEdited: ov.userEdited ?? true,
      };
      const opp = mirrorMap.get(key);
      if (shouldMirror && opp && !userOverrides[opp]) {
        rawPoints[opp] = {
          pos: [2 * symX - ov.pos[0], ov.pos[1], ov.pos[2]],
          confidence: rawPoints[opp].confidence,
          userEdited: false,
        };
      }
    }
  }

  const finalSymError = measureSymError(rawPoints);

  return {
    points: rawPoints,
    mirrorApplied: shouldMirror,
    symmetryError: Number(finalSymError.toFixed(4)),
    symmetryPlaneX: symX,
    proportion: analysis.proportion,
    poseType: analysis.poseType,
    needsArmsConfirmation,
    armsConfirmed: !needsArmsConfirmation || Boolean(options?.armsConfirmed),
  };
}

/**
 * Compute bone roll relative to +Z forward axis (using limb bend plane normal when curved, +Z fallback when straight),
 * mirrored symmetrically for right-side bones.
 */
function computeBoneRoll(
  head: [number, number, number],
  tail: [number, number, number],
  limbPlaneNormal: [number, number, number] | null,
  isRightSide: boolean
): number {
  const yAxis = norm3(sub3(tail, head));
  const ref = limbPlaneNormal ?? ([0, 0, 1] as [number, number, number]);
  // Project ref orthogonal to bone Y axis
  const proj = sub3(ref, scale3(yAxis, dot3(ref, yAxis)));
  if (Math.hypot(proj[0], proj[1], proj[2]) < 1e-4) {
    return 0;
  }
  const refOrtho = norm3(proj);
  const worldZ: [number, number, number] = [0, 0, 1];
  const worldZOrtho = sub3(worldZ, scale3(yAxis, dot3(worldZ, yAxis)));
  if (Math.hypot(worldZOrtho[0], worldZOrtho[1], worldZOrtho[2]) < 1e-4) {
    return 0;
  }
  const wz = norm3(worldZOrtho);
  const sinVal = dot3(cross3(wz, refOrtho), yAxis);
  const cosVal = clamp(dot3(wz, refOrtho), -1, 1);
  const angle = Math.atan2(sinVal, cosVal);
  return isRightSide ? -Math.abs(angle) : Math.abs(angle);
}

function pointToTriDistSq(
  px: number,
  py: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number
): number {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;

  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return apx * apx + apy * apy + apz * apz;

  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return bpx * bpx + bpy * bpy + bpz * bpz;

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    const dx = apx - abx * v, dy = apy - aby * v, dz = apz - abz * v;
    return dx * dx + dy * dy + dz * dz;
  }

  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return cpx * cpx + cpy * cpy + cpz * cpz;

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const dx = apx - acx * w, dy = apy - acy * w, dz = apz - acz * w;
    return dx * dx + dy * dy + dz * dz;
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    const dx = px - (bx + (cx - bx) * w);
    const dy = py - (by + (cy - by) * w);
    const dz = pz - (bz + (cz - bz) * w);
    return dx * dx + dy * dy + dz * dz;
  }

  const denom = 1 / (va + vb + vc + 1e-12);
  const v = vb * denom;
  const w = vc * denom;
  const dx = px - (ax + abx * v + acx * w);
  const dy = py - (ay + aby * v + acy * w);
  const dz = pz - (az + abz * v + acz * w);
  return dx * dx + dy * dy + dz * dz;
}

/**
 * Möller–Trumbore ray-triangle hit test along axis-aligned ray. Returns signed distance t or null.
 */
function rayHitsTriAxis(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number
): boolean {
  const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
  const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
  const px = dy * e2z - dz * e2y;
  const py = dz * e2x - dx * e2z;
  const pz = dx * e2y - dy * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (det > -1e-7 && det < 1e-7) return false;
  const invDet = 1 / det;
  const tx = ox - ax, ty = oy - ay, tz = oz - az;
  const u = (tx * px + ty * py + tz * pz) * invDet;
  if (u < 0 || u > 1) return false;
  const qx = ty * e1z - tz * e1y;
  const qy = tz * e1x - tx * e1z;
  const qz = tx * e1y - ty * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * invDet;
  if (v < 0 || u + v > 1) return false;
  const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
  return t > 1e-5;
}

/**
 * S5 SKELETON FIT: Construct 20 standard template bones from Landmarks & enforce all hard sanity rules strictly.
 */
export function computeSkeletonFitMath(
  landmarks: Landmarks,
  positions: Float32Array,
  analysis: BodyAnalysis,
  indices: Uint32Array | null = null
): SkeletonFit {
  const [bMinX, bMinY, bMinZ] = analysis.bounds.min;
  const [bMaxX, bMaxY, bMaxZ] = analysis.bounds.max;
  const height = Math.max(1e-4, bMaxY - bMinY);
  const pts = landmarks.points;
  const symX = landmarks.symmetryPlaneX;

  const headTop = pts.head_top.pos;
  const chinNeck = pts.chin_neck.pos;
  const hipCenter = pts.hip_center.pos;
  const crotch = pts.crotch.pos;
  const shoulderL = pts.shoulder_l.pos;
  const shoulderR = pts.shoulder_r.pos;
  const elbowL = pts.elbow_l.pos;
  const elbowR = pts.elbow_r.pos;
  const wristL = pts.wrist_l.pos;
  const wristR = pts.wrist_r.pos;
  const kneeL = pts.knee_l.pos;
  const kneeR = pts.knee_r.pos;
  const ankleL = pts.ankle_l.pos;
  const ankleR = pts.ankle_r.pos;
  const toeL = pts.toe_l.pos;
  const toeR = pts.toe_r.pos;

  // Spine & torso joints anchored from landmarks with clean connected heads/tails
  const rootPos: [number, number, number] = [symX, bMinY, (hipCenter[2] + crotch[2]) * 0.5];
  const hipsHead = lerp3(hipCenter, crotch, 0.35);

  const shoulderMidY = (shoulderL[1] + shoulderR[1]) * 0.5;
  const shoulderMidZ = (shoulderL[2] + shoulderR[2]) * 0.5;
  // Ensure clavicle top, chest, spine, neck, head stay strictly separated and connected
  const clavicleCenter: [number, number, number] = [
    symX,
    clamp(shoulderMidY, hipsHead[1] + 0.14 * height, headTop[1] - 0.10 * height),
    (shoulderMidZ + chinNeck[2]) * 0.5,
  ];
  const spineTail = lerp3(hipsHead, clavicleCenter, 0.42);
  const chestHead = spineTail;

  // Head/Neck separation: neck runs from clavicleCenter -> neckTop, head runs from neckTop -> headTop
  const neckTop: [number, number, number] = [
    (chinNeck[0] + headTop[0]) * 0.5,
    clamp(
      Math.max(chinNeck[1], clavicleCenter[1] + 0.03 * height),
      clavicleCenter[1] + 0.025 * height,
      headTop[1] - 0.08 * height
    ),
    (chinNeck[2] + headTop[2]) * 0.5,
  ];

  // Hand tip extends modestly along forearm axis from wrist landmark
  const handTipFromArm = (elbow: [number, number, number], wrist: [number, number, number]): [number, number, number] => {
    const dir = norm3(sub3(wrist, elbow));
    const handLen = clamp(dist3(elbow, wrist) * 0.28, 0.022 * height, 0.055 * height);
    return add3(wrist, scale3(dir, handLen));
  };
  const handTipL = handTipFromArm(elbowL, wristL);
  const handTipR = handTipFromArm(elbowR, wristR);

  // Hip leg socket aligns horizontally with thigh direction while staying inside pelvis at hipsHead.y
  const hipSocketL: [number, number, number] = [
    lerp3(hipsHead, kneeL, 0.55)[0],
    hipsHead[1],
    hipsHead[2],
  ];
  const hipSocketR: [number, number, number] = [
    lerp3(hipsHead, kneeR, 0.55)[0],
    hipsHead[1],
    hipsHead[2],
  ];

  // Compute limb plane normals for natural mirrored bone roll
  const limbNormal = (
    p0: [number, number, number],
    p1: [number, number, number],
    p2: [number, number, number]
  ): [number, number, number] | null => {
    const c = cross3(sub3(p1, p0), sub3(p2, p1));
    return Math.hypot(c[0], c[1], c[2]) > 1e-4 ? norm3(c) : null;
  };
  const armNormalL = limbNormal(shoulderL, elbowL, wristL);
  const armNormalR = limbNormal(shoulderR, elbowR, wristR);
  const legNormalL = limbNormal(hipSocketL, kneeL, ankleL);
  const legNormalR = limbNormal(hipSocketR, kneeR, ankleR);

  const mkBone = (
    name: string,
    parent: string | null,
    head: [number, number, number],
    tail: [number, number, number],
    confidence: number,
    planeNormal: [number, number, number] | null = null
  ): SkeletonBoneFit => ({
    name,
    parent,
    head: [Number(head[0].toFixed(5)), Number(head[1].toFixed(5)), Number(head[2].toFixed(5))],
    tail: [Number(tail[0].toFixed(5)), Number(tail[1].toFixed(5)), Number(tail[2].toFixed(5))],
    length: Number(dist3(head, tail).toFixed(5)),
    roll: Number(computeBoneRoll(head, tail, planeNormal, name.endsWith('_r')).toFixed(5)),
    confidence: Number(confidence.toFixed(3)),
  });

  const bones: SkeletonBoneFit[] = [
    mkBone('root', null, rootPos, hipsHead, pts.hip_center.confidence),
    mkBone('hips', 'root', hipsHead, spineTail, pts.hip_center.confidence),
    mkBone('spine', 'hips', spineTail, chestHead, pts.hip_center.confidence), // fix below: spineTail -> midSpine -> clavicle!
    mkBone('chest', 'spine', chestHead, clavicleCenter, Math.min(pts.shoulder_l.confidence, pts.shoulder_r.confidence)),
    mkBone('neck', 'chest', clavicleCenter, neckTop, pts.chin_neck.confidence),
    mkBone('head', 'neck', neckTop, headTop, pts.head_top.confidence),

    mkBone('shoulder_l', 'chest', clavicleCenter, shoulderL, pts.shoulder_l.confidence, armNormalL),
    mkBone('upper_arm_l', 'shoulder_l', shoulderL, elbowL, pts.elbow_l.confidence, armNormalL),
    mkBone('forearm_l', 'upper_arm_l', elbowL, wristL, pts.wrist_l.confidence, armNormalL),
    mkBone('hand_l', 'forearm_l', wristL, handTipL, pts.wrist_l.confidence, armNormalL),

    mkBone('shoulder_r', 'chest', clavicleCenter, shoulderR, pts.shoulder_r.confidence, armNormalR),
    mkBone('upper_arm_r', 'shoulder_r', shoulderR, elbowR, pts.elbow_r.confidence, armNormalR),
    mkBone('forearm_r', 'upper_arm_r', elbowR, wristR, pts.wrist_r.confidence, armNormalR),
    mkBone('hand_r', 'forearm_r', wristR, handTipR, pts.wrist_r.confidence, armNormalR),

    mkBone('thigh_l', 'hips', hipSocketL, kneeL, pts.knee_l.confidence, legNormalL),
    mkBone('shin_l', 'thigh_l', kneeL, ankleL, pts.ankle_l.confidence, legNormalL),
    mkBone('foot_l', 'shin_l', ankleL, toeL, pts.toe_l.confidence, legNormalL),

    mkBone('thigh_r', 'hips', hipSocketR, kneeR, pts.knee_r.confidence, legNormalR),
    mkBone('shin_r', 'thigh_r', kneeR, ankleR, pts.ankle_r.confidence, legNormalR),
    mkBone('foot_r', 'shin_r', ankleR, toeR, pts.toe_r.confidence, legNormalR),
  ];

  // Ensure spine and chest split hipsHead -> clavicleCenter cleanly (0-length bug guard: split 0.45 / 0.55)
  const midSpine = lerp3(hipsHead, clavicleCenter, 0.36);
  const upperChestSplit = lerp3(hipsHead, clavicleCenter, 0.68);
  bones[1] = mkBone('hips', 'root', hipsHead, midSpine, pts.hip_center.confidence);
  bones[2] = mkBone('spine', 'hips', midSpine, upperChestSplit, pts.hip_center.confidence);
  bones[3] = mkBone(
    'chest',
    'spine',
    upperChestSplit,
    clavicleCenter,
    Math.min(pts.shoulder_l.confidence, pts.shoulder_r.confidence)
  );

  // HARD SANITY RULES (reject and report, NEVER fix silently!)
  const boneMap = new Map<string, SkeletonBoneFit>();
  for (const b of bones) boneMap.set(b.name, b);

  // Rule 1: bone count == 20
  const expectedTemplateCount = 20;
  const countPass = bones.length === expectedTemplateCount;
  const sanityChecks: SkeletonSanityCheck[] = [
    {
      id: 'bone_count',
      status: countPass ? 'PASS' : 'FAIL',
      message: countPass
        ? `Đủ ${expectedTemplateCount} xương theo template chuẩn.`
        : `Số xương là ${bones.length}, khác template chuẩn (${expectedTemplateCount}).`,
    },
  ];

  // Rule 2: every bone length >= 1.5% height
  const minBoneLen = 0.015 * height;
  const tooShort = bones.filter((b) => b.length < minBoneLen).map((b) => b.name);
  sanityChecks.push({
    id: 'min_bone_length',
    status: tooShort.length === 0 ? 'PASS' : 'FAIL',
    message:
      tooShort.length === 0
        ? `Tất cả 20 xương đều dài ≥ ${(minBoneLen * 100).toFixed(1)} cm (1.5% chiều cao).`
        : `${tooShort.length} xương quá ngắn (< 1.5% chiều cao): ${tooShort.join(', ')}.`,
    offendingBones: tooShort,
  });

  // Rule 3: no two joint positions closer than 0.5% height unless they are parent/child shared pivot
  const minJointDist = 0.005 * height;
  const overlappingPairs: string[] = [];
  for (let i = 0; i < bones.length; i++) {
    for (let j = i + 1; j < bones.length; j++) {
      const a = bones[i];
      const b = bones[j];
      if (b.parent === a.name) continue; // child head intentionally meets parent tail
      if (a.parent === b.parent && a.parent === 'chest') continue; // neck & shoulder_l/r share clavicle pivot
      if (dist3(a.head, b.head) < minJointDist) {
        overlappingPairs.push(`${a.name}/${b.name}`);
      }
      if (dist3(a.tail, b.tail) < minJointDist && !((a.name === 'spine' || a.name === 'hips') && a.tail === b.tail)) {
        overlappingPairs.push(`${a.name}.tail/${b.name}.tail`);
      }
    }
  }
  sanityChecks.push({
    id: 'no_overlapping_joints',
    status: overlappingPairs.length === 0 ? 'PASS' : 'FAIL',
    message:
      overlappingPairs.length === 0
        ? `Không có khớp trùng nhau (< ${(minJointDist * 100).toFixed(2)} cm).`
        : `Phát hiện khớp nằm chồng lên nhau: ${overlappingPairs.join(', ')}.`,
    offendingBones: overlappingPairs,
  });

  // Rule 4: chain connected (child head == parent tail within 1 mm for linear continuation bones)
  const disconnectedBones: string[] = [];
  const pelvisBranches = new Set(['thigh_l', 'thigh_r']);
  for (const b of bones) {
    if (!b.parent || pelvisBranches.has(b.name)) continue;
    const p = boneMap.get(b.parent);
    if (!p) {
      disconnectedBones.push(b.name);
      continue;
    }
    const gap = dist3(b.head, p.tail);
    if (gap > 0.001) {
      disconnectedBones.push(`${b.name} (${(gap * 1000).toFixed(1)}mm)`);
    }
  }
  sanityChecks.push({
    id: 'chain_connected',
    status: disconnectedBones.length === 0 ? 'PASS' : 'FAIL',
    message:
      disconnectedBones.length === 0
        ? 'Chuỗi xương liên thông (đầu con trùng đuôi cha ≤ 1 mm).'
        : `Chuỗi xương bị hở khớp (> 1 mm): ${disconnectedBones.join(', ')}.`,
    offendingBones: disconnectedBones,
  });

  // Rule 5: arm bones lie inside or touch the body surface/volume
  const armBoneNames = [
    'shoulder_l',
    'upper_arm_l',
    'forearm_l',
    'hand_l',
    'shoulder_r',
    'upper_arm_r',
    'forearm_r',
    'hand_r',
  ];
  const vertCount = Math.floor(positions.length / 3);
  const vertStep = vertCount > 6000 ? Math.floor(vertCount / 6000) : 1;
  const triTotal = indices ? Math.floor(indices.length / 3) : Math.floor(vertCount / 3);
  const triStep = triTotal > 25000 ? Math.floor(triTotal / 25000) : 1;
  const armTolerance = 0.062 * height;
  const outOfVolumeArms: string[] = [];

  const isProbeInsideOrNearMesh = (pr: [number, number, number]): boolean => {
    if (
      pr[0] < bMinX - armTolerance ||
      pr[0] > bMaxX + armTolerance ||
      pr[1] < bMinY - armTolerance ||
      pr[1] > bMaxY + armTolerance ||
      pr[2] < bMinZ - armTolerance ||
      pr[2] > bMaxZ + armTolerance
    ) {
      return false;
    }

    if (indices && indices.length >= 3) {
      let minTriSq = Infinity;
      for (let t = 0; t < triTotal; t += triStep) {
        const i0 = indices[t * 3];
        const i1 = indices[t * 3 + 1];
        const i2 = indices[t * 3 + 2];
        const ax = positions[i0 * 3], ay = positions[i0 * 3 + 1], az = positions[i0 * 3 + 2];
        const bx = positions[i1 * 3], by = positions[i1 * 3 + 1], bz = positions[i1 * 3 + 2];
        const cx = positions[i2 * 3], cy = positions[i2 * 3 + 1], cz = positions[i2 * 3 + 2];

        const dSq = pointToTriDistSq(pr[0], pr[1], pr[2], ax, ay, az, bx, by, bz, cx, cy, cz);
        if (dSq < minTriSq) minTriSq = dSq;
      }
      if (Math.sqrt(minTriSq) <= armTolerance) return true;

      // 6-cardinal-ray enclosure check with 2-of-3-axis tolerance for decimated/porous meshes
      let hitsPosX = 0, hitsNegX = 0, hitsPosZ = 0, hitsNegZ = 0, hitsPosY = 0, hitsNegY = 0;
      const px = pr[0], py = pr[1], pz = pr[2];
      for (let t = 0; t < triTotal; t++) {
        const i0 = indices[t * 3];
        const i1 = indices[t * 3 + 1];
        const i2 = indices[t * 3 + 2];
        const ax = positions[i0 * 3], ay = positions[i0 * 3 + 1], az = positions[i0 * 3 + 2];
        const bx = positions[i1 * 3], by = positions[i1 * 3 + 1], bz = positions[i1 * 3 + 2];
        const cx = positions[i2 * 3], cy = positions[i2 * 3 + 1], cz = positions[i2 * 3 + 2];

        const inY = !((ay < py && by < py && cy < py) || (ay > py && by > py && cy > py));
        const inZ = !((az < pz && bz < pz && cz < pz) || (az > pz && bz > pz && cz > pz));
        const inX = !((ax < px && bx < px && cx < px) || (ax > px && bx > px && cx > px));

        if (inY && inZ) {
          if ((ax > px || bx > px || cx > px) && rayHitsTriAxis(px, py, pz, 1, 0, 0, ax, ay, az, bx, by, bz, cx, cy, cz)) hitsPosX++;
          if ((ax < px || bx < px || cx < px) && rayHitsTriAxis(px, py, pz, -1, 0, 0, ax, ay, az, bx, by, bz, cx, cy, cz)) hitsNegX++;
        }
        if (inX && inY) {
          if ((az > pz || bz > pz || cz > pz) && rayHitsTriAxis(px, py, pz, 0, 0, 1, ax, ay, az, bx, by, bz, cx, cy, cz)) hitsPosZ++;
          if ((az < pz || bz < pz || cz < pz) && rayHitsTriAxis(px, py, pz, 0, 0, -1, ax, ay, az, bx, by, bz, cx, cy, cz)) hitsNegZ++;
        }
        if (inX && inZ) {
          if ((ay > py || by > py || cy > py) && rayHitsTriAxis(px, py, pz, 0, 1, 0, ax, ay, az, bx, by, bz, cx, cy, cz)) hitsPosY++;
          if ((ay < py || by < py || cy < py) && rayHitsTriAxis(px, py, pz, 0, -1, 0, ax, ay, az, bx, by, bz, cx, cy, cz)) hitsNegY++;
        }
      }
      const xEnclosed = hitsPosX > 0 && hitsNegX > 0 ? 1 : 0;
      const zEnclosed = hitsPosZ > 0 && hitsNegZ > 0 ? 1 : 0;
      const yEnclosed = hitsPosY > 0 && hitsNegY > 0 ? 1 : 0;
      const dirHits =
        (hitsPosX > 0 ? 1 : 0) +
        (hitsNegX > 0 ? 1 : 0) +
        (hitsPosZ > 0 ? 1 : 0) +
        (hitsNegZ > 0 ? 1 : 0) +
        (hitsPosY > 0 ? 1 : 0) +
        (hitsNegY > 0 ? 1 : 0);
      return xEnclosed + zEnclosed + yEnclosed >= 1 && dirHits >= 3;
    }

    // Fallback vertex distance when no index buffer exists
    let minSq = Infinity;
    for (let i = 0; i < vertCount; i += vertStep) {
      const dx = positions[i * 3] - pr[0];
      const dy = positions[i * 3 + 1] - pr[1];
      const dz = positions[i * 3 + 2] - pr[2];
      const dSq = dx * dx + dy * dy + dz * dz;
      if (dSq < minSq) minSq = dSq;
    }
    return Math.sqrt(minSq) <= armTolerance;
  };

  for (const armName of armBoneNames) {
    const b = boneMap.get(armName);
    if (!b) continue;
    const probes = armName.startsWith('hand_')
      ? [b.head, lerp3(b.head, b.tail, 0.5)]
      : [b.head, lerp3(b.head, b.tail, 0.5), b.tail];
    const allInside = probes.every((pr) => isProbeInsideOrNearMesh(pr));
    if (!allInside) {
      outOfVolumeArms.push(armName);
    }
  }
  sanityChecks.push({
    id: 'arms_inside_volume',
    status: outOfVolumeArms.length === 0 ? 'PASS' : 'FAIL',
    message:
      outOfVolumeArms.length === 0
        ? 'Các xương tay nằm trọn bên trong / chạm thân thể mesh.'
        : `Xương tay bị lệch ra ngoài khối mesh: ${outOfVolumeArms.join(', ')}.`,
    offendingBones: outOfVolumeArms,
  });

  const sanityPassed = sanityChecks.every((c) => c.status === 'PASS');

  return {
    bones,
    templateId: analysis.proportion === 'chibi' ? 'chibi' : 'humanoid',
    symmetryError: landmarks.symmetryError,
    sanityPassed,
    sanityChecks,
    poseType: analysis.poseType,
    proportion: analysis.proportion,
  };
}
