import type {
  AnimClip,
  AnimatorController,
  AnimatorParam,
  AnimatorState,
  Transition,
  TransitionCondition,
} from './projectTypes';

export interface AnimatorRuntimeState {
  currentStateId: string;
  stateElapsedSec: number;
  stateDurationSec: number;
  paramValues: Record<string, number | boolean>;
  activeTriggers: string[];
}

export interface AnimatorTransitionEvent {
  transition: Transition;
  fromStateId: string;
  toStateId: string;
  fadeDuration: number;
  targetClipName: string | null;
  loop: boolean;
  speed: number;
}

function getClipDurationForState(
  state: AnimatorState | undefined,
  clips: AnimClip[]
): number {
  if (!state || !state.clipId) return 1;
  const clip = clips.find((c) => c.id === state.clipId);
  if (!clip) return 1;
  return Math.max(0.05, clip.duration / Math.max(0.1, state.speed || 1));
}

export function createAnimatorRuntime(
  controller: AnimatorController,
  clips: AnimClip[]
): AnimatorRuntimeState {
  const paramValues: Record<string, number | boolean> = {};
  for (const p of controller.params) {
    paramValues[p.id] = p.default;
  }
  const startId =
    controller.defaultStateId &&
    controller.states.some((s) => s.id === controller.defaultStateId)
      ? controller.defaultStateId
      : controller.states[0]?.id ?? '';
  const startState = controller.states.find((s) => s.id === startId);
  return {
    currentStateId: startId,
    stateElapsedSec: 0,
    stateDurationSec: getClipDurationForState(startState, clips),
    paramValues,
    activeTriggers: [],
  };
}

export function setAnimatorParamValue(
  runtime: AnimatorRuntimeState,
  paramId: string,
  value: number | boolean
): AnimatorRuntimeState {
  return {
    ...runtime,
    paramValues: {
      ...runtime.paramValues,
      [paramId]: value,
    },
  };
}

export function fireAnimatorTrigger(
  runtime: AnimatorRuntimeState,
  paramId: string
): AnimatorRuntimeState {
  if (runtime.activeTriggers.includes(paramId)) return runtime;
  return {
    ...runtime,
    activeTriggers: [...runtime.activeTriggers, paramId],
  };
}

export function evaluateTransitionCondition(
  cond: TransitionCondition,
  paramValues: Record<string, number | boolean>,
  activeTriggers: string[],
  params: AnimatorParam[]
): boolean {
  const param = params.find((p) => p.id === cond.paramId);
  if (!param) return false;
  if (param.type === 'trigger') {
    const isSet = activeTriggers.includes(param.id);
    return cond.op === '!=' ? !isSet : isSet;
  }
  const actual = paramValues[param.id] ?? param.default;
  if (param.type === 'bool') {
    const bActual = Boolean(actual);
    const bTarget = Boolean(cond.value);
    return cond.op === '!=' ? bActual !== bTarget : bActual === bTarget;
  }
  const nActual = Number(actual) || 0;
  const nTarget = Number(cond.value) || 0;
  switch (cond.op) {
    case '==':
      return Math.abs(nActual - nTarget) < 1e-4;
    case '!=':
      return Math.abs(nActual - nTarget) >= 1e-4;
    case '>':
      return nActual > nTarget;
    case '<':
      return nActual < nTarget;
    default:
      return false;
  }
}

/**
 * Advance the Animator state machine by dtSec and return any fired transition
 * so the caller can invoke AnimationMixer + crossFadeTo cleanly.
 */
export function stepAnimatorRuntime(
  runtime: AnimatorRuntimeState,
  controller: AnimatorController,
  clips: AnimClip[],
  dtSec: number
): { nextRuntime: AnimatorRuntimeState; transitionFired?: AnimatorTransitionEvent } {
  if (!runtime.currentStateId || controller.states.length === 0) {
    return { nextRuntime: runtime };
  }

  const nextElapsed = runtime.stateElapsedSec + Math.max(0, dtSec);
  const normalizedTime = nextElapsed / Math.max(0.05, runtime.stateDurationSec);

  // Evaluate ANY transitions first (excluding self-retrigger unless trigger explicitly allows, avoid infinite loop),
  // then outgoing transitions from currentStateId.
  const candidates = controller.transitions.filter((t) => {
    if (t.from === 'ANY') {
      return t.to !== runtime.currentStateId && t.to !== 'EXIT';
    }
    return t.from === runtime.currentStateId;
  });

  for (const tr of candidates) {
    // Prevent conditionless non-exit transitions from firing immediately with 0 conditions
    if (!tr.hasExitTime && tr.conditions.length === 0) continue;
    if (tr.hasExitTime && normalizedTime < tr.exitTime) continue;

    const allConditionsMet = tr.conditions.every((cond) =>
      evaluateTransitionCondition(
        cond,
        runtime.paramValues,
        runtime.activeTriggers,
        controller.params
      )
    );
    if (!allConditionsMet) continue;

    const resolvedTargetId =
      tr.to === 'EXIT' ? controller.defaultStateId || controller.states[0].id : tr.to;
    const targetState = controller.states.find((s) => s.id === resolvedTargetId);
    if (!targetState) continue;

    // Consume triggers used by this transition
    const consumedTriggers = new Set(
      tr.conditions
        .filter((c) => controller.params.find((p) => p.id === c.paramId)?.type === 'trigger')
        .map((c) => c.paramId)
    );
    const remainingTriggers = runtime.activeTriggers.filter((id) => !consumedTriggers.has(id));
    const targetClip = clips.find((c) => c.id === targetState.clipId);

    const nextRuntime: AnimatorRuntimeState = {
      ...runtime,
      currentStateId: targetState.id,
      stateElapsedSec: 0,
      stateDurationSec: getClipDurationForState(targetState, clips),
      activeTriggers: remainingTriggers,
    };

    return {
      nextRuntime,
      transitionFired: {
        transition: tr,
        fromStateId: runtime.currentStateId,
        toStateId: targetState.id,
        fadeDuration: Math.max(0.02, tr.duration),
        targetClipName: targetClip?.name ?? null,
        loop: targetState.loop,
        speed: targetState.speed,
      },
    };
  }

  const currState = controller.states.find((s) => s.id === runtime.currentStateId);
  const loopedElapsed =
    currState?.loop && runtime.stateDurationSec > 0
      ? nextElapsed % runtime.stateDurationSec
      : nextElapsed;

  return {
    nextRuntime: {
      ...runtime,
      stateElapsedSec: loopedElapsed,
    },
  };
}
