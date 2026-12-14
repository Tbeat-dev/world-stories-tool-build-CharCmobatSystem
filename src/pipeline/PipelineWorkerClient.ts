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
import type { WorkerRequest, WorkerResponse } from './pipeline.worker';
import type {
  BodyAnalysis,
  Landmarks,
  NormalizeOptions,
  RigidPart,
  SkeletonFit,
  SkinOptions,
  SkinResult,
  WorkerProgressCallback,
} from './types';

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

interface PendingTask {
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
  onProgress?: WorkerProgressCallback;
}

class PipelineWorkerClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingTask>();

  public isWorkerSupported(): boolean {
    return typeof Worker !== 'undefined' && typeof window !== 'undefined';
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL('./pipeline.worker.ts', import.meta.url), {
      type: 'module',
    });
    worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
      const msg = ev.data;
      const task = this.pending.get(msg.id);
      if (!task) return;
      if (msg.type === 'PROGRESS') {
        task.onProgress?.({
          stage: msg.stage,
          progress: msg.progress,
          message: msg.message,
        });
        return;
      }
      this.pending.delete(msg.id);
      if (msg.type === 'ERROR') {
        task.reject(new Error(msg.error));
      } else {
        task.resolve(msg.data);
      }
    };
    worker.onerror = (err) => {
      const error = new Error(err.message || 'Lỗi Web Worker.');
      for (const [, task] of this.pending) {
        task.reject(error);
      }
      this.pending.clear();
      this.dispose();
    };
    this.worker = worker;
    return worker;
  }

  public cancelAll(): void {
    if (this.pending.size === 0 && !this.worker) return;
    for (const [, task] of this.pending) {
      task.reject(new Error('Người dùng đã huỷ xử lý pipeline.'));
    }
    this.pending.clear();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }

  public dispose(): void {
    this.cancelAll();
  }

  private postTask<T>(
    payload: DistributiveOmit<WorkerRequest, 'id'>,
    transfers: Transferable[],
    onProgress?: WorkerProgressCallback
  ): Promise<T> {
    const worker = this.ensureWorker();
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        onProgress,
      });
      worker.postMessage({ ...payload, id } as WorkerRequest, transfers);
    });
  }

  public async runComponents(
    positions: Float32Array,
    indices: Uint32Array,
    useWorker = true,
    onProgress?: WorkerProgressCallback
  ): Promise<ComponentSplitResult> {
    // Only dispatch worker for non-trivial meshes when Web Worker exists
    if (!useWorker || !this.isWorkerSupported() || indices.length < 3000) {
      onProgress?.({ stage: 'S0', progress: 0.5, message: 'Đang phân tách thành phần...' });
      return analyzeComponentsMath(positions, indices);
    }
    // Send copies so caller keeps original geometry buffers intact
    const posCopy = new Float32Array(positions);
    const idxCopy = new Uint32Array(indices);
    return this.postTask<ComponentSplitResult>(
      { type: 'S0_COMPONENTS', positions: posCopy, indices: idxCopy },
      [posCopy.buffer, idxCopy.buffer],
      onProgress
    );
  }

  public async runNormalize(
    positions: Float32Array,
    normals: Float32Array | null,
    vertexComponentIds: Int32Array | null,
    rigidComponentIds: number[],
    options: NormalizeOptions,
    useWorker = true,
    onProgress?: WorkerProgressCallback
  ): Promise<NormalizeMathResult> {
    if (!useWorker || !this.isWorkerSupported() || positions.length < 3000) {
      onProgress?.({ stage: 'S1', progress: 0.5, message: 'Đang chuẩn hoá kích thước & hướng...' });
      return normalizeGeometryMath(
        positions,
        normals,
        vertexComponentIds,
        new Set(rigidComponentIds),
        options
      );
    }
    const posCopy = new Float32Array(positions);
    const normCopy = normals ? new Float32Array(normals) : null;
    const compCopy = vertexComponentIds ? new Int32Array(vertexComponentIds) : null;
    const transfers: Transferable[] = [posCopy.buffer];
    if (normCopy) transfers.push(normCopy.buffer);
    if (compCopy) transfers.push(compCopy.buffer);
    return this.postTask<NormalizeMathResult>(
      {
        type: 'S1_NORMALIZE',
        positions: posCopy,
        normals: normCopy,
        vertexComponentIds: compCopy,
        rigidComponentIds,
        options,
      },
      transfers,
      onProgress
    );
  }

  public async runCapsule(
    positions: Float32Array,
    vertexComponentIds: Int32Array | null,
    rigidComponentIds: number[],
    overrides?: { radiusMeters?: number; heightMeters?: number; offsetYMeters?: number },
    useWorker = true,
    onProgress?: WorkerProgressCallback,
    indices?: Uint32Array | null
  ): Promise<{ analysis: BodyAnalysisLiteMath; capsule: CapsuleFitMath }> {
    if (!useWorker || !this.isWorkerSupported() || positions.length < 3000) {
      onProgress?.({ stage: 'S3', progress: 0.5, message: 'Đang tính toán capsule bền vững...' });
      return analyzeBodyLiteAndCapsuleMath(
        positions,
        vertexComponentIds,
        new Set(rigidComponentIds),
        overrides,
        indices
      );
    }
    const posCopy = new Float32Array(positions);
    const idxCopy = indices ? new Uint32Array(indices) : null;
    const compCopy = vertexComponentIds ? new Int32Array(vertexComponentIds) : null;
    const transfers: Transferable[] = [posCopy.buffer];
    if (idxCopy) transfers.push(idxCopy.buffer);
    if (compCopy) transfers.push(compCopy.buffer);
    return this.postTask<{ analysis: BodyAnalysisLiteMath; capsule: CapsuleFitMath }>(
      {
        type: 'S3_CAPSULE',
        positions: posCopy,
        indices: idxCopy,
        vertexComponentIds: compCopy,
        rigidComponentIds,
        overrides,
      },
      transfers,
      onProgress
    );
  }

  public async runAnalyzeFull(
    positions: Float32Array,
    indices: Uint32Array | null,
    vertexComponentIds: Int32Array | null,
    rigidComponentIds: number[],
    s3Base: BodyAnalysis,
    useWorker = true,
    onProgress?: WorkerProgressCallback
  ): Promise<BodyAnalysis> {
    if (!useWorker || !this.isWorkerSupported() || positions.length < 3000) {
      onProgress?.({ stage: 'S2', progress: 0.5, message: 'Đang voxel hoá 64³ & phân tích PCA tay...' });
      return analyzeBodyFullMath(
        positions,
        indices,
        vertexComponentIds,
        new Set(rigidComponentIds),
        s3Base
      );
    }
    const posCopy = new Float32Array(positions);
    const idxCopy = indices ? new Uint32Array(indices) : null;
    const compCopy = vertexComponentIds ? new Int32Array(vertexComponentIds) : null;
    // Clone coreMask before transferring so cached s3Base on main thread never gets detached
    const s3BaseCopy: BodyAnalysis = {
      ...s3Base,
      coreMask: new Uint8Array(s3Base.coreMask),
    };
    const transfers: Transferable[] = [posCopy.buffer, s3BaseCopy.coreMask.buffer];
    if (idxCopy) transfers.push(idxCopy.buffer);
    if (compCopy) transfers.push(compCopy.buffer);
    return this.postTask<BodyAnalysis>(
      {
        type: 'S2_FULL',
        positions: posCopy,
        indices: idxCopy,
        vertexComponentIds: compCopy,
        rigidComponentIds,
        s3Base: s3BaseCopy,
      },
      transfers,
      onProgress
    );
  }

  public async runSkinning(
    params: {
      positions: Float32Array;
      indices: Uint32Array | null;
      vertexComponentIds: Int32Array | null;
      rigidParts: RigidPart[];
      skeletonFit: SkeletonFit;
      landmarks: Landmarks;
      options?: SkinOptions;
    },
    useWorker = true,
    onProgress?: WorkerProgressCallback
  ): Promise<SkinResult> {
    if (!useWorker || !this.isWorkerSupported() || params.positions.length < 3000) {
      onProgress?.({ stage: 'S6', progress: 0.85, message: 'Đang tính trọng số Geodesic Voxel (S6)...' });
      return computeGeodesicSkinMath(params);
    }
    const posCopy = new Float32Array(params.positions);
    const idxCopy = params.indices ? new Uint32Array(params.indices) : null;
    const compCopy = params.vertexComponentIds ? new Int32Array(params.vertexComponentIds) : null;
    const rigidCopy = params.rigidParts.map((rp) => ({
      ...rp,
      triangleIndices: new Uint32Array(rp.triangleIndices),
    }));
    const transfers: Transferable[] = [posCopy.buffer];
    if (idxCopy) transfers.push(idxCopy.buffer);
    if (compCopy) transfers.push(compCopy.buffer);
    for (const rp of rigidCopy) transfers.push(rp.triangleIndices.buffer);

    return this.postTask<SkinResult>(
      {
        type: 'S6_SKIN',
        positions: posCopy,
        indices: idxCopy,
        vertexComponentIds: compCopy,
        rigidParts: rigidCopy,
        skeletonFit: params.skeletonFit,
        landmarks: params.landmarks,
        options: params.options,
      },
      transfers,
      onProgress
    );
  }
}

export const pipelineWorker = new PipelineWorkerClient();
