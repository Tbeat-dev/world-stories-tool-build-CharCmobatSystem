import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { clone as cloneSkeleton } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { normBoneName } from '../rigging/BoneNameUtils';
import { hashBytes, hashStageInput } from './hash';
import { pipelineCache } from './cache';
import { pipelineWorker } from './PipelineWorkerClient';
import type { CleanMesh, RigidPart, StageResult, WorkerProgressCallback } from './types';

export const WARN_TRIANGLE_LIMIT = 150_000;
export const HARD_TRIANGLE_LIMIT = 1_000_000;

const DIRECT_ROLE_MAP: Record<string, string> = {
  hips: 'hips',
  pelvis: 'hips',
  root: 'hips',
  spine: 'spine',
  spine1: 'spine',
  spine001: 'spine',
  spine2: 'chest',
  spine002: 'chest',
  spine003: 'chest',
  chest: 'chest',
  upperchest: 'chest',
  neck: 'neck',
  spine004: 'neck',
  head: 'head',
  spine005: 'head',
  spine006: 'head',
  leftshoulder: 'shoulder_l',
  shoulderl: 'shoulder_l',
  claviclel: 'shoulder_l',
  rightshoulder: 'shoulder_r',
  shoulderr: 'shoulder_r',
  clavicler: 'shoulder_r',
  leftarm: 'upper_arm_l',
  upperarml: 'upper_arm_l',
  upperarml001: 'upper_arm_l',
  arml: 'upper_arm_l',
  rightarm: 'upper_arm_r',
  upperarmr: 'upper_arm_r',
  upperarmr001: 'upper_arm_r',
  armr: 'upper_arm_r',
  leftforearm: 'forearm_l',
  forearml: 'forearm_l',
  forearml001: 'forearm_l',
  lowerarml: 'forearm_l',
  rightforearm: 'forearm_r',
  forearmr: 'forearm_r',
  forearmr001: 'forearm_r',
  lowerarmr: 'forearm_r',
  lefthand: 'hand_l',
  handl: 'hand_l',
  leftwrist: 'hand_l',
  righthand: 'hand_r',
  handr: 'hand_r',
  rightwrist: 'hand_r',
  leftupleg: 'thigh_l',
  thighl: 'thigh_l',
  thighl001: 'thigh_l',
  rightupleg: 'thigh_r',
  thighr: 'thigh_r',
  thighr001: 'thigh_r',
  leftleg: 'shin_l',
  shinl: 'shin_l',
  shinl001: 'shin_l',
  calfl: 'shin_l',
  rightleg: 'shin_r',
  shinr: 'shin_r',
  shinr001: 'shin_r',
  calfr: 'shin_r',
  leftfoot: 'foot_l',
  footl: 'foot_l',
  rightfoot: 'foot_r',
  footr: 'foot_r',
  lefttoebase: 'toe_l',
  toel: 'toe_l',
  righttoebase: 'toe_r',
  toer: 'toe_r',
};

/**
 * Extended canonical bone role mapper supporting Mixamo, Rigify (DEF-*),
 * Unreal/Blender (.L/.R), and standard generic naming variants.
 */
export function mapBoneRoleWithRigify(boneName: string): string | null {
  const lowerTrim = boneName.trim().toLowerCase().replace(/^def[-_]/, '');
  const norm = normBoneName(lowerTrim);
  if (DIRECT_ROLE_MAP[norm]) return DIRECT_ROLE_MAP[norm];

  // Fallback suffix normalization (_l / .l / _left -> l, _r / .r / _right -> r)
  const sideNorm = lowerTrim
    .replace(/([._-])left\b/g, '$1l')
    .replace(/([._-])right\b/g, '$1r')
    .replace(/[^a-z0-9]/g, '');
  return DIRECT_ROLE_MAP[sideNorm] ?? null;
}

function bakeMeshGeometry(mesh: THREE.Mesh): THREE.BufferGeometry | null {
  const src = mesh.geometry;
  if (!src) return null;
  const posAttr = src.getAttribute('position');
  if (!posAttr || posAttr.count === 0) return null;

  const cloned = src.clone();
  // Ensure indexed so triangle winding & merging work uniformly
  if (!cloned.index) {
    const count = posAttr.count;
    const idx = new Uint32Array(count);
    for (let i = 0; i < count; i++) idx[i] = i;
    cloned.setIndex(new THREE.BufferAttribute(idx, 1));
  }

  // Bake world matrix into positions & normals
  mesh.updateWorldMatrix(true, false);
  const worldMat = mesh.matrixWorld;
  const det = worldMat.determinant();
  cloned.applyMatrix4(worldMat);

  // Fix negative scale determinant by flipping triangle winding and recomputing outward normals
  if (det < 0 && cloned.index) {
    const idxAttr = cloned.index;
    const arr = idxAttr.array as Uint16Array | Uint32Array;
    for (let i = 0; i + 2 < arr.length; i += 3) {
      const tmp = arr[i + 1];
      arr[i + 1] = arr[i + 2];
      arr[i + 2] = tmp;
    }
    idxAttr.needsUpdate = true;
    cloned.computeVertexNormals();
  } else if (!cloned.getAttribute('normal')) {
    cloned.computeVertexNormals();
  }

  // Strip mismatched custom attributes so mergeGeometries succeeds reliably
  const posCount = cloned.getAttribute('position').count;
  const keepNames = new Set(['position', 'normal', 'uv']);
  for (const attrName of Object.keys(cloned.attributes)) {
    if (!keepNames.has(attrName)) {
      cloned.deleteAttribute(attrName);
    }
  }
  if (!cloned.getAttribute('uv')) {
    cloned.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(posCount * 2), 2));
  }
  // Ensure consistent Uint32 index buffer across merged submeshes
  if (cloned.index && !(cloned.index.array instanceof Uint32Array)) {
    cloned.setIndex(new THREE.BufferAttribute(Uint32Array.from(cloned.index.array), 1));
  }
  return cloned;
}

export async function sanitizeObject3D(
  root: THREE.Object3D,
  sourceName: string,
  options?: {
    inputHash?: string;
    clips?: THREE.AnimationClip[];
    useWorker?: boolean;
    onProgress?: WorkerProgressCallback;
  }
): Promise<StageResult<CleanMesh>> {
  const t0 = performance.now();
  const warnings: string[] = [];
  const errors: string[] = [];

  const inputHash = options?.inputHash ?? hashStageInput(sourceName, { meshes: root.children.length });
  const cacheKey = hashStageInput(inputHash, { stage: 'S0', sourceName });
  const cached = pipelineCache.get<CleanMesh>(cacheKey);
  if (cached) {
    return { ...cached, ms: 0 };
  }

  root.updateMatrixWorld(true);

  const skinnedMeshes: THREE.SkinnedMesh[] = [];
  const bones: THREE.Bone[] = [];
  const rawMeshes: THREE.Mesh[] = [];
  const materials: THREE.Material[] = [];
  const matSeen = new Set<THREE.Material>();
  let droppedNonMeshNodes = 0;
  let lineOrPointCount = 0;

  root.traverse((obj) => {
    if (obj.userData?.excludeFromImportedBounds || obj.userData?.isImportedModelCollider) return;
    if ((obj as THREE.Light).isLight || (obj as THREE.Camera).isCamera) {
      droppedNonMeshNodes++;
      return;
    }
    if ((obj as THREE.Line).isLine || (obj as THREE.Points).isPoints) {
      lineOrPointCount++;
      return;
    }
    if ((obj as THREE.Bone).isBone) {
      bones.push(obj as THREE.Bone);
    }
    if ((obj as THREE.SkinnedMesh).isSkinnedMesh) {
      skinnedMeshes.push(obj as THREE.SkinnedMesh);
    }
    if ((obj as THREE.Mesh).isMesh) {
      const meshObj = obj as THREE.Mesh;
      rawMeshes.push(meshObj);
      const rawMat = meshObj.material as THREE.Material | THREE.Material[] | undefined;
      const mList: THREE.Material[] = Array.isArray(rawMat) ? rawMat : rawMat ? [rawMat] : [];
      for (const m of mList) {
        if (m && !matSeen.has(m)) {
          matSeen.add(m);
          materials.push(m);
        }
      }
    }
  });

  if (rawMeshes.length === 0) {
    const reason =
      lineOrPointCount > 0
        ? 'File chỉ chứa đường thẳng hoặc điểm (Lines/Points), không có bề mặt tam giác.'
        : 'Không tìm thấy mesh có tam giác nào trong mô hình.';
    return {
      ok: false,
      confidence: 0,
      warnings,
      errors: [reason],
      ms: performance.now() - t0,
    };
  }

  // Check raw triangle count before expensive merge so > 1M tris fails fast (< 2s)
  let rawTriEstimate = 0;
  for (const m of rawMeshes) {
    const pos = m.geometry?.getAttribute('position');
    if (!pos) continue;
    rawTriEstimate += m.geometry.index ? Math.floor(m.geometry.index.count / 3) : Math.floor(pos.count / 3);
  }
  if (rawTriEstimate === 0) {
    return {
      ok: false,
      confidence: 0,
      warnings,
      errors: ['Mô hình có 0 tam giác (mesh rỗng).'],
      ms: performance.now() - t0,
    };
  }
  if (rawTriEstimate > HARD_TRIANGLE_LIMIT) {
    return {
      ok: false,
      confidence: 0,
      warnings,
      errors: [
        `Mô hình quá nặng (${rawTriEstimate.toLocaleString('vi-VN')} tam giác > giới hạn 1.000.000). Hãy giảm lưới (decimate) trước khi nạp.`,
      ],
      ms: performance.now() - t0,
    };
  }

  const bakedGeos: THREE.BufferGeometry[] = [];
  let negativeScaleFixed = 0;
  for (const m of rawMeshes) {
    m.updateWorldMatrix(true, false);
    if (m.matrixWorld.determinant() < 0) negativeScaleFixed++;
    const baked = bakeMeshGeometry(m);
    if (baked) bakedGeos.push(baked);
  }

  if (bakedGeos.length === 0) {
    return {
      ok: false,
      confidence: 0,
      warnings,
      errors: ['Không trích xuất được dữ liệu hình học từ các mesh.'],
      ms: performance.now() - t0,
    };
  }

  let merged: THREE.BufferGeometry;
  if (bakedGeos.length === 1) {
    merged = bakedGeos[0];
  } else {
    const maybeMerged = mergeGeometries(bakedGeos, false);
    for (const g of bakedGeos) g.dispose();
    if (!maybeMerged) {
      return {
        ok: false,
        confidence: 0,
        warnings,
        errors: ['Không thể gộp các submesh thành một lưới thống nhất.'],
        ms: performance.now() - t0,
      };
    }
    merged = maybeMerged;
  }

  const posAttr = merged.getAttribute('position') as THREE.BufferAttribute;
  const idxAttr = merged.index;
  if (!posAttr || !idxAttr) {
    merged.dispose();
    return {
      ok: false,
      confidence: 0,
      warnings,
      errors: ['Lưới sau khi gộp thiếu thuộc tính vị trí hoặc chỉ mục tam giác.'],
      ms: performance.now() - t0,
    };
  }

  const positions = posAttr.array instanceof Float32Array ? posAttr.array : Float32Array.from(posAttr.array);
  const indices = idxAttr.array instanceof Uint32Array ? idxAttr.array : Uint32Array.from(idxAttr.array);

  // Reject NaN / Infinity positions cleanly
  for (let i = 0; i < positions.length; i++) {
    if (!Number.isFinite(positions[i])) {
      merged.dispose();
      return {
        ok: false,
        confidence: 0,
        warnings,
        errors: ['Mô hình chứa tọa độ đỉnh bị lỗi (NaN hoặc Infinity).'],
        ms: performance.now() - t0,
      };
    }
  }

  const triCount = Math.floor(indices.length / 3);
  if (triCount === 0) {
    merged.dispose();
    return {
      ok: false,
      confidence: 0,
      warnings,
      errors: ['Mô hình không có tam giác hợp lệ (0 triangles).'],
      ms: performance.now() - t0,
    };
  }

  // Reject flat 2D planes (zero or negligible thickness along one axis)
  let bbMinX = Infinity, bbMinY = Infinity, bbMinZ = Infinity;
  let bbMaxX = -Infinity, bbMaxY = -Infinity, bbMaxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    if (x < bbMinX) bbMinX = x;
    if (x > bbMaxX) bbMaxX = x;
    if (y < bbMinY) bbMinY = y;
    if (y > bbMaxY) bbMaxY = y;
    if (z < bbMinZ) bbMinZ = z;
    if (z > bbMaxZ) bbMaxZ = z;
  }
  const bbSx = bbMaxX - bbMinX;
  const bbSy = bbMaxY - bbMinY;
  const bbSz = bbMaxZ - bbMinZ;
  const bbMaxDim = Math.max(bbSx, bbSy, bbSz);
  const bbMinDim = Math.min(bbSx, bbSy, bbSz);
  if (bbMaxDim === 0 || bbMinDim <= bbMaxDim * 0.002) {
    merged.dispose();
    return {
      ok: false,
      confidence: 0,
      warnings,
      errors: ['Mô hình chỉ là mặt phẳng 2D (độ dày bằng 0), không đủ khối 3D để dựng khung xương.'],
      ms: performance.now() - t0,
    };
  }

  if (triCount > WARN_TRIANGLE_LIMIT) {
    warnings.push(
      `Mô hình nặng (${triCount.toLocaleString('vi-VN')} tam giác > 150.000). Một số bước phân tích có thể chậm.`
    );
  }
  if (negativeScaleFixed > 0) {
    warnings.push(`Đã tự động sửa ${negativeScaleFixed} mesh có scale âm (đảo winding & pháp tuyến).`);
  }
  if (droppedNonMeshNodes > 0) {
    warnings.push(`Đã bỏ qua ${droppedNonMeshNodes} node camera/đèn khi chuẩn hoá.`);
  }

  // Warn on oversized textures (> 4096px) without blocking load
  let hugeTextureCount = 0;
  for (const m of materials) {
    const std = m as THREE.MeshStandardMaterial;
    for (const tex of [std.map, std.normalMap, std.roughnessMap, std.metalnessMap, std.emissiveMap]) {
      if (!tex) continue;
      const img = tex.image as { width?: number; height?: number } | undefined;
      const w = Number(img?.width ?? tex.userData?.simulatedWidth ?? 0);
      const h = Number(img?.height ?? tex.userData?.simulatedHeight ?? 0);
      if (w > 4096 || h > 4096) hugeTextureCount++;
    }
  }
  if (hugeTextureCount > 0) {
    warnings.push(
      `Phát hiện ${hugeTextureCount} texture kích thước lớn (> 4096px). Nên giảm độ phân giải để tránh tràn VRAM.`
    );
  }

  // Detect existing skeleton / SkinnedMesh
  const skeletonBones = new Set<string>();
  const mappedBones: Record<string, string> = {};
  for (const sm of skinnedMeshes) {
    for (const b of sm.skeleton?.bones ?? []) {
      skeletonBones.add(b.name);
      const role = mapBoneRoleWithRigify(b.name);
      if (role) mappedBones[b.name] = role;
    }
  }
  for (const b of bones) {
    skeletonBones.add(b.name);
    if (!mappedBones[b.name]) {
      const role = mapBoneRoleWithRigify(b.name);
      if (role) mappedBones[b.name] = role;
    }
  }
  const hadSkeleton = skinnedMeshes.length > 0 && skeletonBones.size > 1;
  let existingSkeletonRoot: THREE.Group | undefined;
  if (hadSkeleton) {
    existingSkeletonRoot = cloneSkeleton(root) as THREE.Group;
    warnings.push(
      `Phát hiện model đã có skeleton (${skeletonBones.size} xương, ${skinnedMeshes.length} SkinnedMesh). Không tự động rig đè; hãy chọn "Dùng rig có sẵn" hoặc "Gỡ rig và dựng lại".`
    );
  }

  // Run connected component & RigidPart separation (Worker off-thread for large meshes)
  const compSplit = await pipelineWorker.runComponents(
    positions,
    indices,
    options?.useWorker ?? true,
    options?.onProgress
  );

  if ((compSplit.majorComponentCount ?? 1) >= 2) {
    warnings.push(
      `Phát hiện ${compSplit.majorComponentCount} nhân vật/khối lớn tách rời trong cùng file. Cần chọn một nhân vật chính hoặc tách file riêng.`
    );
  }

  const rigidParts: RigidPart[] = compSplit.rigidParts.map((rp) => ({
    id: rp.id,
    name: rp.name,
    componentId: rp.componentId,
    vertexStart: 0,
    vertexCount: rp.vertexCount,
    triangleCount: rp.triangleCount,
    triangleIndices: rp.triangleIndices,
    volume: rp.volume,
    volumeRatio: rp.volumeRatio,
    boundingBox: { min: rp.min, max: rp.max },
    center: rp.center,
  }));

  if (rigidParts.length > 0) {
    warnings.push(
      `Đã tách ${rigidParts.length} phụ kiện/vũ khí rời (< 5% thể tích) khỏi phép đo thân người.`
    );
  }

  merged.computeBoundingBox();
  merged.computeBoundingSphere();

  const data: CleanMesh = {
    geometry: merged,
    rigidParts,
    hadSkeleton,
    existingBones: hadSkeleton ? Array.from(skeletonBones) : undefined,
    mappedBones: hadSkeleton ? mappedBones : undefined,
    existingSkinnedMeshCount: skinnedMeshes.length,
    triCount,
    meshCount: rawMeshes.length,
    materials,
    sourceName,
    issues: [...warnings],
    inputHash,
    existingSkeletonRoot,
    existingClips: options?.clips,
    mainComponentId: compSplit.mainComponentId,
    vertexComponentIds: compSplit.vertexComponentIds,
    totalVolume: compSplit.totalVolume,
  };

  const result: StageResult<CleanMesh> = {
    ok: errors.length === 0,
    confidence: errors.length === 0 ? (hadSkeleton ? 0.92 : 0.96) : 0,
    data,
    warnings,
    errors,
    ms: Number((performance.now() - t0).toFixed(2)),
  };

  pipelineCache.set(cacheKey, result);
  return result;
}

export async function runS0SanitizeFromBuffer(
  buffer: ArrayBuffer,
  fileName: string,
  options?: { useWorker?: boolean; onProgress?: WorkerProgressCallback }
): Promise<StageResult<CleanMesh>> {
  const t0 = performance.now();
  const inputHash = hashBytes(buffer);
  const cacheKey = hashStageInput(inputHash, { stage: 'S0_BUF', fileName });
  const cached = pipelineCache.get<CleanMesh>(cacheKey);
  if (cached) return { ...cached, ms: 0 };

  const lower = fileName.toLowerCase();
  let loadedRoot: THREE.Object3D;
  let clips: THREE.AnimationClip[] = [];

  try {
    if (lower.endsWith('.obj')) {
      const text = new TextDecoder().decode(buffer);
      const loader = new OBJLoader();
      loadedRoot = loader.parse(text);
    } else if (lower.endsWith('.fbx')) {
      const loader = new FBXLoader();
      loadedRoot = loader.parse(buffer, '');
      const fbxAnims = (loadedRoot as { animations?: THREE.AnimationClip[] }).animations;
      if (Array.isArray(fbxAnims)) clips = fbxAnims;
    } else if (lower.endsWith('.glb') || lower.endsWith('.gltf')) {
      if (
        typeof globalThis !== 'undefined' &&
        typeof (globalThis as { self?: unknown }).self === 'undefined'
      ) {
        (globalThis as { self?: unknown }).self = globalThis;
      }
      const manager = new THREE.LoadingManager();
      if (typeof document === 'undefined') {
        // Headless Node/Vitest environment lacks DOM <img>; geometry + materials still load cleanly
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
          loader.parse(buffer, '', resolve, reject);
        }
      );
      loadedRoot = gltf.scene;
      clips = Array.isArray(gltf.animations) ? gltf.animations : [];
    } else {
      return {
        ok: false,
        confidence: 0,
        warnings: [],
        errors: [`Định dạng file "${fileName}" chưa hỗ trợ. Hãy dùng .glb, .gltf, .obj hoặc .fbx.`],
        ms: performance.now() - t0,
      };
    }
  } catch (err) {
    return {
      ok: false,
      confidence: 0,
      warnings: [],
      errors: [
        `Không đọc được dữ liệu mô hình "${fileName}": ${err instanceof Error ? err.message : 'File bị hỏng hoặc không đúng chuẩn.'}`,
      ],
      ms: performance.now() - t0,
    };
  }

  const res = await sanitizeObject3D(loadedRoot, fileName.replace(/\.(glb|gltf|obj|fbx)$/i, ''), {
    inputHash,
    clips,
    useWorker: options?.useWorker,
    onProgress: options?.onProgress,
  });

  if (res.ok) pipelineCache.set(cacheKey, res);
  return res;
}

export async function runS0SanitizeFile(
  file: File,
  options?: { useWorker?: boolean; onProgress?: WorkerProgressCallback }
): Promise<StageResult<CleanMesh>> {
  const buffer = await file.arrayBuffer();
  return runS0SanitizeFromBuffer(buffer, file.name, options);
}
