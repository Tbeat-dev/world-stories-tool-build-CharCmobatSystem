import * as THREE from 'three';
import type {
  CapsuleFit,
  DeformationPoseId,
  DeformationPoseResult,
  Landmarks,
  NormalizedMesh,
  ProofAnimResult,
  QualityCheckItem,
  QualityGrade,
  QualityReport,
  SkeletonBoneFit,
  SkeletonFit,
  SkinResult,
} from './types';

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function computeBoneBindWorldMatrices(bones: SkeletonBoneFit[]): {
  bindWorld: THREE.Matrix4[];
  invBindWorld: THREE.Matrix4[];
  parentIndices: number[];
  bindLocalPos: THREE.Vector3[];
  bindLocalQuat: THREE.Quaternion[];
} {
  const n = bones.length;
  const nameToIdx = new Map(bones.map((b, i) => [b.name, i]));
  const parentIndices = bones.map((b) => (b.parent ? nameToIdx.get(b.parent) ?? -1 : -1));
  const bindWorld: THREE.Matrix4[] = [];
  const invBindWorld: THREE.Matrix4[] = [];
  const bindLocalPos: THREE.Vector3[] = [];
  const bindLocalQuat: THREE.Quaternion[] = [];

  for (let i = 0; i < n; i++) {
    const b = bones[i];
    const yAxis = new THREE.Vector3(b.tail[0] - b.head[0], b.tail[1] - b.head[1], b.tail[2] - b.head[2]);
    if (yAxis.lengthSq() < 1e-10) yAxis.set(0, 1, 0);
    else yAxis.normalize();

    const refZ = Math.abs(yAxis.z) > 0.97 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1);
    const xOrtho = new THREE.Vector3().crossVectors(yAxis, refZ).normalize();
    const zOrtho = new THREE.Vector3().crossVectors(xOrtho, yAxis).normalize();
    if (Math.abs(b.roll) > 1e-6) {
      const rq = new THREE.Quaternion().setFromAxisAngle(yAxis, b.roll);
      xOrtho.applyQuaternion(rq).normalize();
      zOrtho.applyQuaternion(rq).normalize();
    }
    const rotMat = new THREE.Matrix4().makeBasis(xOrtho, yAxis, zOrtho);
    const qWorld = new THREE.Quaternion().setFromRotationMatrix(rotMat).normalize();
    const posWorld = new THREE.Vector3(b.head[0], b.head[1], b.head[2]);

    const mat = new THREE.Matrix4().compose(posWorld, qWorld, new THREE.Vector3(1, 1, 1));
    bindWorld.push(mat);
    invBindWorld.push(mat.clone().invert());

    const pIdx = parentIndices[i];
    if (pIdx < 0) {
      bindLocalPos.push(posWorld.clone());
      bindLocalQuat.push(qWorld.clone());
    } else {
      const localMat = invBindWorld[pIdx].clone().multiply(mat);
      const lp = new THREE.Vector3();
      const lq = new THREE.Quaternion();
      const ls = new THREE.Vector3();
      localMat.decompose(lp, lq, ls);
      bindLocalPos.push(lp);
      bindLocalQuat.push(lq);
    }
  }

  return { bindWorld, invBindWorld, parentIndices, bindLocalPos, bindLocalQuat };
}

function buildPosedSkinMatrices(
  bones: SkeletonBoneFit[],
  bindData: ReturnType<typeof computeBoneBindWorldMatrices>,
  localRotOverrides: Record<string, THREE.Euler>,
  rootOffsetY = 0
): THREE.Matrix4[] {
  const n = bones.length;
  const worldMats: THREE.Matrix4[] = new Array(n);
  const skinMats: THREE.Matrix4[] = new Array(n);
  const tmpQ = new THREE.Quaternion();
  const tmpExtraQ = new THREE.Quaternion();
  const tmpPos = new THREE.Vector3();
  const one = new THREE.Vector3(1, 1, 1);

  for (let i = 0; i < n; i++) {
    const b = bones[i];
    tmpPos.copy(bindData.bindLocalPos[i]);
    if (b.name === 'hips' || b.name === 'root') {
      tmpPos.y += rootOffsetY;
    }
    tmpQ.copy(bindData.bindLocalQuat[i]);
    const ov = localRotOverrides[b.name];
    if (ov) {
      tmpExtraQ.setFromEuler(ov);
      tmpQ.multiply(tmpExtraQ).normalize();
    }
    const localMat = new THREE.Matrix4().compose(tmpPos, tmpQ, one);
    const pIdx = bindData.parentIndices[i];
    worldMats[i] = pIdx >= 0 ? worldMats[pIdx].clone().multiply(localMat) : localMat;
    skinMats[i] = worldMats[i].clone().multiply(bindData.invBindWorld[i]);
  }
  return skinMats;
}

const DEFORMATION_POSES: {
  id: DeformationPoseId;
  label: string;
  rotations: Record<string, [number, number, number]>;
  targetBoneNames: string[];
  jointFocusBone: string;
}[] = [
  {
    id: 'arm_raise_l_90',
    label: 'Giơ tay trái 90°',
    rotations: { upper_arm_l: [0, 0, Math.PI / 2] },
    targetBoneNames: ['shoulder_l', 'upper_arm_l', 'forearm_l', 'hand_l'],
    jointFocusBone: 'upper_arm_l',
  },
  {
    id: 'elbow_bend_90',
    label: 'Gập khuỷu trái 90°',
    rotations: { forearm_l: [0, Math.PI / 2, 0] },
    targetBoneNames: ['forearm_l', 'hand_l'],
    jointFocusBone: 'forearm_l',
  },
  {
    id: 'knee_bend_90',
    label: 'Gập gối trái 90°',
    rotations: { shin_l: [-Math.PI / 2, 0, 0] },
    targetBoneNames: ['shin_l', 'foot_l'],
    jointFocusBone: 'shin_l',
  },
  {
    id: 'spine_bend_30',
    label: 'Cúi lưng 30°',
    rotations: { spine: [Math.PI / 9, 0, 0], chest: [Math.PI / 18, 0, 0] },
    targetBoneNames: ['spine', 'chest', 'neck', 'head', 'shoulder_l', 'upper_arm_l', 'forearm_l', 'hand_l', 'shoulder_r', 'upper_arm_r', 'forearm_r', 'hand_r'],
    jointFocusBone: 'spine',
  },
  {
    id: 'head_yaw_60',
    label: 'Xoay đầu 60°',
    rotations: { head: [0, Math.PI / 3, 0] },
    targetBoneNames: ['head', 'neck'],
    jointFocusBone: 'head',
  },
  {
    id: 'hip_abduction_30',
    label: 'Dang hông 30°',
    rotations: { thigh_l: [0, 0, Math.PI / 6] },
    targetBoneNames: ['thigh_l', 'shin_l', 'foot_l'],
    jointFocusBone: 'thigh_l',
  },
];

function evaluateWeightSymmetryPct(
  positions: Float32Array,
  isRigidVert: Uint8Array,
  skinResult: SkinResult,
  symX: number,
  height: number
): number {
  const vCount = skinResult.vertexCount;
  if (vCount === 0) return 0;

  const { boneNames, indices, weights } = skinResult;
  const mirrorBoneMap = boneNames.map((n) => {
    if (n.endsWith('_l')) {
      const m = boneNames.indexOf(`${n.slice(0, -2)}_r`);
      return m >= 0 ? m : -1;
    }
    if (n.endsWith('_r')) {
      const m = boneNames.indexOf(`${n.slice(0, -2)}_l`);
      return m >= 0 ? m : -1;
    }
    return boneNames.indexOf(n);
  });

  // Fine spatial bucket lookup (multiple verts per cell + 3x3x3 search for closest mirror)
  const cell = Math.max(0.012, height * 0.02);
  const grid = new Map<string, number[]>();
  const keyOf = (ix: number, iy: number, iz: number) => `${ix},${iy},${iz}`;

  for (let i = 0; i < vCount; i++) {
    if (isRigidVert[i]) continue;
    if (positions[i * 3] <= symX + 0.01 * height) {
      const ix = Math.round(positions[i * 3] / cell);
      const iy = Math.round(positions[i * 3 + 1] / cell);
      const iz = Math.round(positions[i * 3 + 2] / cell);
      const k = keyOf(ix, iy, iz);
      let arr = grid.get(k);
      if (!arr) {
        arr = [];
        grid.set(k, arr);
      }
      if (arr.length < 8) arr.push(i);
    }
  }

  const step = Math.max(1, Math.floor(vCount / 1800));
  const maxMatchSq = (cell * 1.45) ** 2;
  let errSum = 0;
  let pairs = 0;
  const wA = new Float32Array(boneNames.length);
  const wB = new Float32Array(boneNames.length);

  for (let i = 0; i < vCount; i += step) {
    if (isRigidVert[i]) continue;
    const x = positions[i * 3];
    if (x <= symX + 0.03 * height) continue;
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];
    const mx = 2 * symX - x;
    const cx = Math.round(mx / cell);
    const cy = Math.round(y / cell);
    const cz = Math.round(z / cell);

    let match = -1;
    let bestSq = maxMatchSq;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const cand = grid.get(keyOf(cx + dx, cy + dy, cz + dz));
          if (!cand) continue;
          for (let ci = 0; ci < cand.length; ci++) {
            const j = cand[ci];
            const ddx = positions[j * 3] - mx;
            const ddy = positions[j * 3 + 1] - y;
            const ddz = positions[j * 3 + 2] - z;
            const dSq = ddx * ddx + ddy * ddy + ddz * ddz;
            if (dSq < bestSq) {
              bestSq = dSq;
              match = j;
            }
          }
        }
      }
    }
    if (match < 0) continue;

    wA.fill(0);
    wB.fill(0);
    for (let k = 0; k < 4; k++) {
      wA[indices[i * 4 + k]] += weights[i * 4 + k];
      wB[indices[match * 4 + k]] += weights[match * 4 + k];
    }
    let l1 = 0;
    for (let b = 0; b < boneNames.length; b++) {
      const mb = mirrorBoneMap[b];
      if (mb < 0) continue;
      l1 += Math.abs(wA[b] - wB[mb]);
    }
    errSum += l1 * 0.5;
    pairs++;
  }

  return pairs > 0 ? Number(((errSum / pairs) * 100).toFixed(2)) : 0;
}

/**
 * S7 Automated Quality Doctor:
 * Checks weights, bone sanity, symmetry, capsule fit, orientation, 6 standard deformation poses,
 * and a 3s procedural Idle+Walk+Slash proof simulation. Produces A / B / C / Fail grade.
 */
export function evaluateQualityDoctorMath(params: {
  norm: NormalizedMesh;
  capsule: CapsuleFit;
  landmarks: Landmarks;
  skeletonFit: SkeletonFit;
  skinResult: SkinResult;
}): QualityReport {
  const { norm, capsule, landmarks, skeletonFit, skinResult } = params;
  const h = Math.max(0.2, norm.heightMeters || 1.8);
  const pos = norm.geometry.getAttribute('position').array as Float32Array;
  const idx = norm.geometry.getIndex()?.array as Uint32Array | undefined;
  const vCount = skinResult.vertexCount;

  const rigidCompSet = new Set(norm.rigidParts.map((r) => r.componentId));
  const isRigidVert = new Uint8Array(vCount);
  for (let i = 0; i < vCount; i++) {
    const cid = norm.vertexComponentIds ? norm.vertexComponentIds[i] : 0;
    if (rigidCompSet.has(cid)) isRigidVert[i] = 1;
  }

  // 1. Weights check
  let invalidWeightVerts = 0;
  for (let i = 0; i < vCount; i++) {
    const b = i * 4;
    const sum =
      skinResult.weights[b] +
      skinResult.weights[b + 1] +
      skinResult.weights[b + 2] +
      skinResult.weights[b + 3];
    if (!Number.isFinite(sum) || Math.abs(sum - 1) > 1e-3) {
      invalidWeightVerts++;
    }
  }
  const weightsStatus: QualityCheckItem['status'] = invalidWeightVerts === 0 ? 'PASS' : 'FAIL';

  // 2. Bone sanity check
  const boneSanityStatus: QualityCheckItem['status'] = skeletonFit.sanityPassed ? 'PASS' : 'FAIL';

  // 3. Symmetry check
  const jointSymmetryErrorPct = Number(((skeletonFit.symmetryError / h) * 100).toFixed(2));
  const weightSymmetryErrorPct =
    invalidWeightVerts === vCount
      ? 100
      : evaluateWeightSymmetryPct(pos, isRigidVert, skinResult, landmarks.symmetryPlaneX, h);
  const symStatus: QualityCheckItem['status'] =
    jointSymmetryErrorPct < 1.5 && weightSymmetryErrorPct < 5.0 ? 'PASS' : 'WARN';

  // 4. Capsule fit check
  const capsuleOk = capsule.containedRatio >= 0.95 && capsule.oversizeRatio <= 1.3;
  const capsuleStatus: QualityCheckItem['status'] = capsuleOk ? 'PASS' : 'WARN';

  // 5. Orientation check
  const minYOk = Math.abs(norm.minY) <= 0.002;
  const orientConf = Math.min(norm.upConfidence, norm.facingConfidence);
  const orientStatus: QualityCheckItem['status'] = !minYOk
    ? 'FAIL'
    : norm.orientationConfirmed || orientConf >= 0.7
      ? 'PASS'
      : 'WARN';

  const checks: QualityCheckItem[] = [
    {
      id: 'weights_valid',
      label: 'Trọng số skin hợp lệ (tổng = 1, <= 4 ảnh hưởng)',
      value: `${invalidWeightVerts} đỉnh lỗi`,
      limit: '0 đỉnh lỗi',
      status: weightsStatus,
      fixAction: weightsStatus === 'PASS' ? undefined : 'auto_reskin',
    },
    {
      id: 'bone_sanity',
      label: 'Quy tắc bộ xương (20 đốt, không trùng khớp)',
      value: skeletonFit.sanityPassed ? 'Hợp lệ' : 'Vi phạm quy tắc xương',
      limit: '5/5 quy tắc PASS',
      status: boneSanityStatus,
      fixAction: boneSanityStatus === 'PASS' ? undefined : 'edit_landmarks',
    },
    {
      id: 'symmetry',
      label: 'Đối xứng khớp & trọng số trái/phải',
      value: `khớp ${jointSymmetryErrorPct}%, weight ${weightSymmetryErrorPct}%`,
      limit: 'khớp < 1.5%, weight < 5%',
      status: symStatus,
      fixAction: symStatus === 'PASS' ? undefined : 'edit_weights',
    },
    {
      id: 'capsule_fit',
      label: 'Độ ôm Capsule va chạm',
      value: `in=${capsule.containedRatio}, over=${capsule.oversizeRatio}`,
      limit: '>= 0.95 / <= 1.3',
      status: capsuleStatus,
      fixAction: capsuleStatus === 'PASS' ? undefined : 'edit_landmarks',
    },
    {
      id: 'orientation',
      label: 'Hướng mặt (+Z), Y-up & bàn chân chạm sàn',
      value: `minY=${(norm.minY * 1000).toFixed(1)}mm, conf=${Math.round(orientConf * 100)}%`,
      limit: '|minY| <= 2mm, conf >= 70%',
      status: orientStatus,
      fixAction: orientStatus === 'PASS' ? undefined : 'confirm_orientation',
    },
  ];

  // Sample vertices & edges once for fast LBS deformation evaluation
  const sampleStep = Math.max(1, Math.floor(vCount / 3000));
  const sampledVerts: number[] = [];
  for (let i = 0; i < vCount; i += sampleStep) {
    if (!isRigidVert[i]) sampledVerts.push(i);
  }
  const triCount = idx ? Math.floor(idx.length / 3) : Math.floor(vCount / 3);
  const edgeStep = Math.max(1, Math.floor(triCount / 1500));
  const sampledEdges: [number, number, number][] = [];
  for (let t = 0; t < triCount; t += edgeStep) {
    const a = idx ? idx[t * 3] : t * 3;
    const b = idx ? idx[t * 3 + 1] : t * 3 + 1;
    if (isRigidVert[a] || isRigidVert[b]) continue;
    const d0 = Math.hypot(
      pos[a * 3] - pos[b * 3],
      pos[a * 3 + 1] - pos[b * 3 + 1],
      pos[a * 3 + 2] - pos[b * 3 + 2]
    );
    if (d0 > 1e-4) sampledEdges.push([a, b, d0]);
  }

  const bindData = computeBoneBindWorldMatrices(skeletonFit.bones);
  const boneNameToIdx = new Map(skinResult.boneNames.map((n, i) => [n, i]));

  const transformVertexLbs = (v: number, skinMats: THREE.Matrix4[]): [number, number, number] => {
    const px = pos[v * 3];
    const py = pos[v * 3 + 1];
    const pz = pos[v * 3 + 2];
    const base = v * 4;
    let ox = 0;
    let oy = 0;
    let oz = 0;
    for (let k = 0; k < 4; k++) {
      const w = skinResult.weights[base + k];
      if (w <= 1e-6) continue;
      const bi = skinResult.indices[base + k];
      const e = skinMats[bi]?.elements;
      if (!e) continue;
      ox += w * (e[0] * px + e[4] * py + e[8] * pz + e[12]);
      oy += w * (e[1] * px + e[5] * py + e[9] * pz + e[13]);
      oz += w * (e[2] * px + e[6] * py + e[10] * pz + e[14]);
    }
    return [ox, oy, oz];
  };

  // 6. Run 6 standard deformation poses
  const deformations: DeformationPoseResult[] = [];
  for (const pose of DEFORMATION_POSES) {
    const rots: Record<string, THREE.Euler> = {};
    for (const [bName, [rx, ry, rz]] of Object.entries(pose.rotations)) {
      rots[bName] = new THREE.Euler(rx, ry, rz, 'XYZ');
    }
    const skinMats = buildPosedSkinMatrices(skeletonFit.bones, bindData, rots);
    const targetBoneIdxSet = new Set(
      pose.targetBoneNames.map((n) => boneNameToIdx.get(n)).filter((x): x is number => x !== undefined && x >= 0)
    );
    const focusBone = skeletonFit.bones.find((b) => b.name === pose.jointFocusBone) ?? skeletonFit.bones[0];
    const focusPos = focusBone.head;
    const focusRadius = h * 0.12;
    const distantRadius = h * 0.14;

    let maxDistantDisp = 0;
    let bindLocalDispSum = 0;
    let posedLocalDispSum = 0;
    let localCount = 0;

    // For local volume preservation around the posed joint, compute centroid first
    let localBindCx = 0, localBindCy = 0, localBindCz = 0;
    let localPosedCx = 0, localPosedCy = 0, localPosedCz = 0;
    const localSamples: { bx: number; by: number; bz: number; px: number; py: number; pz: number }[] = [];

    for (const v of sampledVerts) {
      const bx = pos[v * 3];
      const by = pos[v * 3 + 1];
      const bz = pos[v * 3 + 2];
      const [pxOut, pyOut, pzOut] = transformVertexLbs(v, skinMats);

      const dJoint = Math.hypot(bx - focusPos[0], by - focusPos[1], bz - focusPos[2]);
      // Distant vertex check (vertices strictly unbound to the posed limb & far from joint)
      let targetW = 0;
      for (let k = 0; k < 4; k++) {
        if (targetBoneIdxSet.has(skinResult.indices[v * 4 + k])) {
          targetW += skinResult.weights[v * 4 + k];
        }
      }
      if (targetW < 0.02 && dJoint > distantRadius) {
        const disp = Math.hypot(pxOut - bx, pyOut - by, pzOut - bz);
        if (disp > maxDistantDisp) maxDistantDisp = disp;
      }
      if (dJoint <= focusRadius) {
        localBindCx += bx;
        localBindCy += by;
        localBindCz += bz;
        localPosedCx += pxOut;
        localPosedCy += pyOut;
        localPosedCz += pzOut;
        localSamples.push({ bx, by, bz, px: pxOut, py: pyOut, pz: pzOut });
        localCount++;
      }
    }

    let localVolumeRatio = 1;
    if (localCount >= 4) {
      localBindCx /= localCount;
      localBindCy /= localCount;
      localBindCz /= localCount;
      localPosedCx /= localCount;
      localPosedCy /= localCount;
      localPosedCz /= localCount;
      for (const ls of localSamples) {
        bindLocalDispSum += Math.hypot(ls.bx - localBindCx, ls.by - localBindCy, ls.bz - localBindCz);
        posedLocalDispSum += Math.hypot(ls.px - localPosedCx, ls.py - localPosedCy, ls.pz - localPosedCz);
      }
      if (bindLocalDispSum > 1e-4) {
        localVolumeRatio = clamp(posedLocalDispSum / bindLocalDispSum, 0.2, 2.0);
      }
    }

    let maxEdgeStretch = 1;
    for (const [a, b, d0] of sampledEdges) {
      const pa = transformVertexLbs(a, skinMats);
      const pb = transformVertexLbs(b, skinMats);
      const d1 = Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]);
      const ratio = d1 / d0;
      if (ratio > maxEdgeStretch) maxEdgeStretch = ratio;
    }

    const bleeds = maxDistantDisp >= 0.02;
    const deformFail =
      maxDistantDisp >= 0.036 || localVolumeRatio < 0.7 || maxEdgeStretch > 3.0 || invalidWeightVerts === vCount;
    const status: DeformationPoseResult['status'] = deformFail ? 'FAIL' : bleeds ? 'WARN' : 'PASS';

    deformations.push({
      poseId: pose.id,
      label: pose.label,
      distantTorsoDispMeters: Number(maxDistantDisp.toFixed(4)),
      localVolumeRatio: Number(localVolumeRatio.toFixed(3)),
      maxEdgeStretch: Number(maxEdgeStretch.toFixed(3)),
      status,
    });
  }

  // 7. Proof animation: 3 seconds procedural Idle (0..1s) + Walk (1..2s) + Slash (2..3s)
  let nanCount = 0;
  let maxDispMeters = 0;
  const proofVerts = sampledVerts.filter((_, i) => i % 2 === 0);

  for (let step = 0; step < 15; step++) {
    const t = (step / 14) * 3.0;
    const rots: Record<string, THREE.Euler> = {};
    let bobY = 0;

    if (t < 1.0) {
      const s = Math.sin(t * Math.PI * 2);
      bobY = s * 0.015;
      rots.chest = new THREE.Euler(s * 0.04, 0, 0);
      rots.upper_arm_l = new THREE.Euler(0, 0, -0.08 + s * 0.04);
      rots.upper_arm_r = new THREE.Euler(0, 0, 0.08 - s * 0.04);
    } else if (t < 2.0) {
      const cyc = (t - 1.0) * Math.PI * 2;
      const swing = Math.sin(cyc);
      bobY = Math.abs(Math.cos(cyc)) * 0.025;
      rots.thigh_l = new THREE.Euler(swing * 0.45, 0, 0);
      rots.thigh_r = new THREE.Euler(-swing * 0.45, 0, 0);
      rots.shin_l = new THREE.Euler(Math.max(0, -swing) * 0.55, 0, 0);
      rots.shin_r = new THREE.Euler(Math.max(0, swing) * 0.55, 0, 0);
      rots.upper_arm_l = new THREE.Euler(-swing * 0.4, 0, -0.1);
      rots.upper_arm_r = new THREE.Euler(swing * 0.4, 0, 0.1);
    } else {
      const p = (t - 2.0) * Math.PI;
      const arc = Math.sin(p);
      rots.spine = new THREE.Euler(arc * 0.22, arc * 0.35, 0);
      rots.upper_arm_r = new THREE.Euler(-arc * 1.1, arc * 0.5, 0.25);
      rots.forearm_r = new THREE.Euler(-arc * 0.7, 0, 0);
    }

    const skinMats = buildPosedSkinMatrices(skeletonFit.bones, bindData, rots, bobY);
    for (const v of proofVerts) {
      const [ox, oy, oz] = transformVertexLbs(v, skinMats);
      if (!Number.isFinite(ox) || !Number.isFinite(oy) || !Number.isFinite(oz)) {
        nanCount++;
      } else {
        const d = Math.hypot(ox - pos[v * 3], oy - pos[v * 3 + 1], oz - pos[v * 3 + 2]);
        if (d > maxDispMeters) maxDispMeters = d;
      }
    }
  }

  const maxDispRatio = Number((maxDispMeters / h).toFixed(3));
  const exploded = nanCount > 0 || maxDispRatio >= 1.2 || invalidWeightVerts === vCount;
  const proof: ProofAnimResult = {
    passed: !exploded,
    exploded,
    nanCount,
    maxDisplacementRatioHeight: maxDispRatio,
    durationSec: 3,
  };

  // 8. Final Grade calculation
  const criticalFail =
    weightsStatus === 'FAIL' ||
    boneSanityStatus === 'FAIL' ||
    orientStatus === 'FAIL' ||
    !proof.passed;
  const deformFail = deformations.some((d) => d.status === 'FAIL');
  const anyWarn =
    checks.some((c) => c.status === 'WARN') || deformations.some((d) => d.status === 'WARN');

  let grade: QualityGrade = 'A';
  if (criticalFail) grade = 'Fail';
  else if (deformFail) grade = 'C';
  else if (anyWarn) grade = 'B';

  const summaryParts: string[] = [];
  for (const c of checks) {
    if (c.status !== 'PASS') summaryParts.push(`${c.label}: ${c.value}`);
  }
  for (const d of deformations) {
    if (d.status !== 'PASS') {
      summaryParts.push(
        `${d.label}: bleed=${(d.distantTorsoDispMeters * 100).toFixed(1)}cm, vol=${d.localVolumeRatio}, stretch=${d.maxEdgeStretch}x`
      );
    }
  }

  const summaryMessage =
    grade === 'A'
      ? 'Đạt hạng A — Rig và trọng số đều sạch, không phát hiện weight bleed hoặc biến dạng lỗi.'
      : grade === 'B'
        ? `Đạt hạng B (có cảnh báo nhẹ): ${summaryParts.join(' · ')}`
        : grade === 'C'
          ? `Đạt hạng C (dùng được, biến dạng còn thô): ${summaryParts.join(' · ')}`
          : `Hạng Fail — Cần sửa lỗi nghiêm trọng trước khi dùng: ${summaryParts.join(' · ') || 'Trọng số hoặc xương bị lỗi.'}`;

  return {
    grade,
    checks,
    deformations,
    proof,
    invalidWeightVerts,
    jointSymmetryErrorPct,
    weightSymmetryErrorPct,
    summaryMessage,
  };
}
