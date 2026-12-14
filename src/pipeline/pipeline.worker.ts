import {
  analyzeBodyLiteAndCapsuleMath,
  analyzeComponentsMath,
  normalizeGeometryMath,
  type BodyAnalysisLiteMath,
  type CapsuleFitMath,
  type ComponentSplitResult,
  type NormalizeMathResult,
} from './coreMath';
import { analyzeBodyFullMath } from './p2Math';
import { computeGeodesicSkinMath } from './s6Math';
import type {
  BodyAnalysis,
  Landmarks,
  NormalizeOptions,
  RigidPart,
  SkeletonFit,
  SkinOptions,
  SkinResult,
} from './types';

export type WorkerRequest =
  | {
      id: number;
      type: 'S0_COMPONENTS';
      positions: Float32Array;
      indices: Uint32Array;
    }
  | {
      id: number;
      type: 'S1_NORMALIZE';
      positions: Float32Array;
      normals: Float32Array | null;
      vertexComponentIds: Int32Array | null;
      rigidComponentIds: number[];
      options: NormalizeOptions;
    }
  | {
      id: number;
      type: 'S3_CAPSULE';
      positions: Float32Array;
      indices?: Uint32Array | null;
      vertexComponentIds: Int32Array | null;
      rigidComponentIds: number[];
      overrides?: { radiusMeters?: number; heightMeters?: number; offsetYMeters?: number };
    }
  | {
      id: number;
      type: 'S2_FULL';
      positions: Float32Array;
      indices?: Uint32Array | null;
      vertexComponentIds: Int32Array | null;
      rigidComponentIds: number[];
      s3Base: BodyAnalysis;
    }
  | {
      id: number;
      type: 'S6_SKIN';
      positions: Float32Array;
      indices: Uint32Array | null;
      vertexComponentIds: Int32Array | null;
      rigidParts: RigidPart[];
      skeletonFit: SkeletonFit;
      landmarks: Landmarks;
      options?: SkinOptions;
    };

export type WorkerResponse =
  | {
      id: number;
      type: 'PROGRESS';
      stage: 'S0' | 'S1' | 'S2' | 'S3' | 'S4' | 'S5' | 'S6' | 'S7' | 'S8';
      progress: number;
      message: string;
    }
  | {
      id: number;
      type: 'RESULT_S0_COMPONENTS';
      data: ComponentSplitResult;
      ms: number;
    }
  | {
      id: number;
      type: 'RESULT_S1_NORMALIZE';
      data: NormalizeMathResult;
      ms: number;
    }
  | {
      id: number;
      type: 'RESULT_S3_CAPSULE';
      data: { analysis: BodyAnalysisLiteMath; capsule: CapsuleFitMath };
      ms: number;
    }
  | {
      id: number;
      type: 'RESULT_S2_FULL';
      data: BodyAnalysis;
      ms: number;
    }
  | {
      id: number;
      type: 'RESULT_S6_SKIN';
      data: SkinResult;
      ms: number;
    }
  | {
      id: number;
      type: 'ERROR';
      error: string;
    };

const ctx = self as unknown as {
  onmessage: ((ev: MessageEvent<WorkerRequest>) => void) | null;
  postMessage: (msg: WorkerResponse, transfer?: Transferable[]) => void;
};

ctx.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const req = ev.data;
  const t0 = performance.now();
  try {
    if (req.type === 'S0_COMPONENTS') {
      ctx.postMessage({
        id: req.id,
        type: 'PROGRESS',
        stage: 'S0',
        progress: 0.25,
        message: 'Đang tách thành phần & phụ kiện...',
      });
      const res = analyzeComponentsMath(req.positions, req.indices);
      const ms = performance.now() - t0;
      const transfers: Transferable[] = [res.vertexComponentIds.buffer];
      for (const rp of res.rigidParts) transfers.push(rp.triangleIndices.buffer);
      ctx.postMessage(
        {
          id: req.id,
          type: 'RESULT_S0_COMPONENTS',
          data: res,
          ms,
        },
        transfers
      );
      return;
    }

    if (req.type === 'S1_NORMALIZE') {
      ctx.postMessage({
        id: req.id,
        type: 'PROGRESS',
        stage: 'S1',
        progress: 0.35,
        message: 'Đang phát hiện trục lên, hướng mặt & chuẩn hoá...',
      });
      const res = normalizeGeometryMath(
        req.positions,
        req.normals,
        req.vertexComponentIds,
        new Set(req.rigidComponentIds),
        req.options
      );
      const ms = performance.now() - t0;
      const transfers: Transferable[] = [res.positions.buffer];
      if (res.normals) transfers.push(res.normals.buffer);
      ctx.postMessage(
        {
          id: req.id,
          type: 'RESULT_S1_NORMALIZE',
          data: res,
          ms,
        },
        transfers
      );
      return;
    }

    if (req.type === 'S3_CAPSULE') {
      ctx.postMessage({
        id: req.id,
        type: 'PROGRESS',
        stage: 'S3',
        progress: 0.4,
        message: 'Đang phân tích lát cắt & tính capsule bền vững...',
      });
      const res = analyzeBodyLiteAndCapsuleMath(
        req.positions,
        req.vertexComponentIds,
        new Set(req.rigidComponentIds),
        req.overrides,
        req.indices
      );
      const ms = performance.now() - t0;
      ctx.postMessage(
        {
          id: req.id,
          type: 'RESULT_S3_CAPSULE',
          data: res,
          ms,
        },
        [res.analysis.coreMask.buffer]
      );
      return;
    }

    if (req.type === 'S2_FULL') {
      ctx.postMessage({
        id: req.id,
        type: 'PROGRESS',
        stage: 'S2',
        progress: 0.55,
        message: 'Đang voxel hoá 64³ & phân tích PCA tay...',
      });
      const res = analyzeBodyFullMath(
        req.positions,
        req.indices ?? null,
        req.vertexComponentIds,
        new Set(req.rigidComponentIds),
        req.s3Base
      );
      const ms = performance.now() - t0;
      ctx.postMessage(
        {
          id: req.id,
          type: 'RESULT_S2_FULL',
          data: res,
          ms,
        },
        [res.coreMask.buffer]
      );
      return;
    }

    if (req.type === 'S6_SKIN') {
      ctx.postMessage({
        id: req.id,
        type: 'PROGRESS',
        stage: 'S6',
        progress: 0.85,
        message: 'Đang tính trọng số Geodesic Voxel (S6)...',
      });
      const res = computeGeodesicSkinMath({
        positions: req.positions,
        indices: req.indices,
        vertexComponentIds: req.vertexComponentIds,
        rigidParts: req.rigidParts,
        skeletonFit: req.skeletonFit,
        landmarks: req.landmarks,
        options: req.options,
      });
      const ms = performance.now() - t0;
      ctx.postMessage(
        {
          id: req.id,
          type: 'RESULT_S6_SKIN',
          data: res,
          ms,
        },
        [res.indices.buffer, res.weights.buffer]
      );
    }
  } catch (err) {
    ctx.postMessage({
      id: req.id,
      type: 'ERROR',
      error: err instanceof Error ? err.message : 'Lỗi xử lý trong Web Worker.',
    });
  }
};
