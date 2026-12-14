import {
  solveSecondaryMotion,
  type SecondaryMotionSolverInput,
  type SecondaryMotionSolverOutput,
} from './SecondaryMotionSolver';
import type {
  SecondaryMotionWorkerRequest,
  SecondaryMotionWorkerResponse,
} from './secondaryMotion.worker';

export class SecondaryMotionWorkerClient {
  private worker: Worker | null = null;
  private seq = 0;
  private pending = new Map<
    string,
    {
      resolve: (res: SecondaryMotionSolverOutput) => void;
      reject: (err: Error) => void;
    }
  >();

  private ensureWorker(): Worker | null {
    if (typeof Worker === 'undefined') return null;
    if (!this.worker) {
      try {
        this.worker = new Worker(
          new URL('./secondaryMotion.worker.ts', import.meta.url),
          { type: 'module' }
        );
        this.worker.onmessage = (ev: MessageEvent<SecondaryMotionWorkerResponse>) => {
          const { id, ok, result, error } = ev.data;
          const entry = this.pending.get(id);
          if (!entry) return;
          this.pending.delete(id);
          if (ok && result) entry.resolve(result);
          else entry.reject(new Error(error || 'Secondary motion worker failed'));
        };
        this.worker.onerror = (ev) => {
          const err = new Error(ev.message || 'Secondary motion worker error');
          for (const [, p] of this.pending) p.reject(err);
          this.pending.clear();
        };
      } catch {
        this.worker = null;
      }
    }
    return this.worker;
  }

  public async solve(input: SecondaryMotionSolverInput): Promise<SecondaryMotionSolverOutput> {
    const worker = this.ensureWorker();
    if (!worker) {
      return solveSecondaryMotion(input);
    }

    const id = `sec_${Date.now()}_${++this.seq}`;
    return new Promise<SecondaryMotionSolverOutput>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      const req: SecondaryMotionWorkerRequest = { id, input };
      worker.postMessage(req);
    });
  }

  public dispose() {
    this.worker?.terminate();
    this.worker = null;
    for (const [, p] of this.pending) {
      p.reject(new Error('SecondaryMotionWorkerClient disposed'));
    }
    this.pending.clear();
  }
}

export const secondaryMotionWorker = new SecondaryMotionWorkerClient();
