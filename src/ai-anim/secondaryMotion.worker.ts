import {
  solveSecondaryMotion,
  type SecondaryMotionSolverInput,
  type SecondaryMotionSolverOutput,
} from './SecondaryMotionSolver';

export interface SecondaryMotionWorkerRequest {
  id: string;
  input: SecondaryMotionSolverInput;
}

export interface SecondaryMotionWorkerResponse {
  id: string;
  ok: boolean;
  result?: SecondaryMotionSolverOutput;
  error?: string;
}

const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent<SecondaryMotionWorkerRequest>) => void) | null;
  postMessage: (message: SecondaryMotionWorkerResponse) => void;
};

workerScope.onmessage = (event: MessageEvent<SecondaryMotionWorkerRequest>) => {
  const { id, input } = event.data;
  try {
    const result = solveSecondaryMotion(input);
    workerScope.postMessage({ id, ok: true, result });
  } catch (err) {
    workerScope.postMessage({
      id,
      ok: false,
      error: err instanceof Error ? err.message : 'Secondary motion solver error',
    });
  }
};
