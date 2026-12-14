import * as THREE from 'three';
import { hashStageInput } from './hash';
import { pipelineCache } from './cache';
import { pipelineWorker } from './PipelineWorkerClient';
import type {
  CleanMesh,
  NormalizedMesh,
  NormalizeOptions,
  StageResult,
  WorkerProgressCallback,
} from './types';

export async function runS1Normalize(
  clean: CleanMesh,
  options: NormalizeOptions = {},
  config?: { useWorker?: boolean; onProgress?: WorkerProgressCallback }
): Promise<StageResult<NormalizedMesh>> {
  const t0 = performance.now();
  const normOpts: NormalizeOptions = {
    unitOverride: options.unitOverride,
    targetHeightMeters: options.targetHeightMeters ?? 1.8,
    upAxisOverride: options.upAxisOverride,
    extraRotateYDeg: options.extraRotateYDeg ?? 0,
    flipFacing180: Boolean(options.flipFacing180),
    userConfirmedOrientation: Boolean(options.userConfirmedOrientation),
  };

  const cacheKey = hashStageInput(clean.inputHash, { stage: 'S1', normOpts });
  const cached = pipelineCache.get<NormalizedMesh>(cacheKey);
  if (cached) return { ...cached, ms: 0 };

  const warnings: string[] = [];
  const errors: string[] = [];

  const posAttr = clean.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
  if (!posAttr || posAttr.count === 0) {
    return {
      ok: false,
      confidence: 0,
      warnings,
      errors: ['Dữ liệu CleanMesh trống, không thể chuẩn hoá.'],
      ms: performance.now() - t0,
    };
  }

  const positions =
    posAttr.array instanceof Float32Array ? posAttr.array : Float32Array.from(posAttr.array);
  const normAttr = clean.geometry.getAttribute('normal') as THREE.BufferAttribute | undefined;
  const normals = normAttr
    ? normAttr.array instanceof Float32Array
      ? normAttr.array
      : Float32Array.from(normAttr.array)
    : null;
  const rigidCompIds = clean.rigidParts.map((rp) => rp.componentId);

  const mathRes = await pipelineWorker.runNormalize(
    positions,
    normals,
    clean.vertexComponentIds,
    rigidCompIds,
    normOpts,
    config?.useWorker ?? true,
    config?.onProgress
  );

  // Build fresh BufferGeometry with normalized positions & normals, preserving index & UV
  const normalizedGeo = clean.geometry.clone();
  normalizedGeo.setAttribute('position', new THREE.BufferAttribute(mathRes.positions, 3));
  if (mathRes.normals) {
    normalizedGeo.setAttribute('normal', new THREE.BufferAttribute(mathRes.normals, 3));
  } else {
    normalizedGeo.computeVertexNormals();
  }
  normalizedGeo.computeBoundingBox();
  normalizedGeo.computeBoundingSphere();

  const transformApplied = new THREE.Matrix4().fromArray(mathRes.matrixElements);

  // Transform rigidParts bounding boxes & centers cleanly into normalized meters space
  const tmpMin = new THREE.Vector3();
  const tmpMax = new THREE.Vector3();
  const normalizedRigidParts = clean.rigidParts.map((rp) => {
    const corners = [
      new THREE.Vector3(rp.boundingBox.min[0], rp.boundingBox.min[1], rp.boundingBox.min[2]),
      new THREE.Vector3(rp.boundingBox.max[0], rp.boundingBox.min[1], rp.boundingBox.min[2]),
      new THREE.Vector3(rp.boundingBox.min[0], rp.boundingBox.max[1], rp.boundingBox.min[2]),
      new THREE.Vector3(rp.boundingBox.max[0], rp.boundingBox.max[1], rp.boundingBox.min[2]),
      new THREE.Vector3(rp.boundingBox.min[0], rp.boundingBox.min[1], rp.boundingBox.max[2]),
      new THREE.Vector3(rp.boundingBox.max[0], rp.boundingBox.min[1], rp.boundingBox.max[2]),
      new THREE.Vector3(rp.boundingBox.min[0], rp.boundingBox.max[1], rp.boundingBox.max[2]),
      new THREE.Vector3(rp.boundingBox.max[0], rp.boundingBox.max[1], rp.boundingBox.max[2]),
    ];
    tmpMin.set(Infinity, Infinity, Infinity);
    tmpMax.set(-Infinity, -Infinity, -Infinity);
    for (const c of corners) {
      c.applyMatrix4(transformApplied);
      tmpMin.min(c);
      tmpMax.max(c);
    }
    return {
      ...rp,
      boundingBox: {
        min: [tmpMin.x, tmpMin.y, tmpMin.z] as [number, number, number],
        max: [tmpMax.x, tmpMax.y, tmpMax.z] as [number, number, number],
      },
      center: [
        (tmpMin.x + tmpMax.x) * 0.5,
        (tmpMin.y + tmpMax.y) * 0.5,
        (tmpMin.z + tmpMax.z) * 0.5,
      ] as [number, number, number],
    };
  });

  if (mathRes.guessedUnit !== 'm') {
    warnings.push(
      `Phát hiện đơn vị thô là "${mathRes.guessedUnit}" (kích thước tối đa ${Math.max(...mathRes.rawSize).toFixed(2)}); đang quy đổi về ${mathRes.heightMeters.toFixed(2)} m.`
    );
  }
  if (mathRes.upAxisDetected !== 'Y' && !normOpts.upAxisOverride) {
    warnings.push(
      `Trục đứng gốc là ${mathRes.upAxisDetected} (độ tin cậy ${(mathRes.upConfidence * 100).toFixed(0)}%); đã xoay về Y-up.`
    );
  }
  if (mathRes.facingConfidence < 0.7 && !normOpts.userConfirmedOrientation) {
    warnings.push(
      `Độ tin cậy hướng mặt thấp (${(mathRes.facingConfidence * 100).toFixed(0)}% < 70%). Hãy kiểm tra mũi tên "Mặt trước (+Z)" và bấm Xác nhận hướng.`
    );
  }
  if (mathRes.upConfidence < 0.7 && !normOpts.userConfirmedOrientation) {
    warnings.push(
      `Độ tin cậy trục đứng thấp (${(mathRes.upConfidence * 100).toFixed(0)}% < 70%). Hãy kiểm tra và đổi trục lên nếu cần.`
    );
  }

  const confidence = Number(Math.min(mathRes.upConfidence, mathRes.facingConfidence).toFixed(3));
  const data: NormalizedMesh = {
    geometry: normalizedGeo,
    heightMeters: Number(mathRes.heightMeters.toFixed(4)),
    transformApplied,
    facingConfidence: Number(mathRes.facingConfidence.toFixed(3)),
    upConfidence: Number(mathRes.upConfidence.toFixed(3)),
    guessedUnit: mathRes.guessedUnit,
    unitApplied: mathRes.unitApplied,
    upAxisDetected: mathRes.upAxisDetected,
    scaleFactor: mathRes.scaleFactor,
    feetCenterXZ: [
      Number(mathRes.feetCenterXZ[0].toFixed(4)),
      Number(mathRes.feetCenterXZ[1].toFixed(4)),
    ],
    minY: Number(mathRes.minY.toFixed(5)),
    rawBounds: {
      min: mathRes.rawMin,
      max: mathRes.rawMax,
      size: mathRes.rawSize,
    },
    rigidParts: normalizedRigidParts,
    hadSkeleton: clean.hadSkeleton,
    existingBones: clean.existingBones,
    mappedBones: clean.mappedBones,
    mainComponentId: clean.mainComponentId,
    vertexComponentIds: clean.vertexComponentIds,
    inputHash: clean.inputHash,
    orientationConfirmed: mathRes.needsOrientationConfirm ? false : true,
    needsOrientationConfirm: mathRes.needsOrientationConfirm,
    unitToMeterScale: mathRes.unitToMeterScale,
  };

  const result: StageResult<NormalizedMesh> = {
    ok: mathRes.heightMeters > 0.05,
    confidence,
    data,
    warnings,
    errors,
    ms: Number((performance.now() - t0).toFixed(2)),
  };

  pipelineCache.set(cacheKey, result);
  return result;
}
