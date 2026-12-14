import { normBoneName } from '../rigging/BoneNameUtils';
import type {
  AnimClip,
  AnimatorController,
  Character,
  Move,
  PipelineStepId,
  ProjectState,
  StepGateResult,
  ValidationIssueItem,
} from './projectTypes';

/**
 * Compute a deterministic hash string from a skeleton's normalized bone names.
 * Used to verify clip-to-character rig compatibility.
 */
export function computeBoneMapHash(boneNames: string[]): string {
  const normalized = [...new Set(boneNames.map((n) => normBoneName(n)))].sort();
  let hash = 2166136261;
  const joined = normalized.join('|');
  for (let i = 0; i < joined.length; i++) {
    hash ^= joined.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `rig_${(hash >>> 0).toString(16).padStart(8, '0')}_${normalized.length}`;
}

/**
 * Verify whether a clip's boneMapHash matches the target character's rig.
 */
export function canAssignClipToCharacter(
  clip: AnimClip,
  character: Character
): { ok: boolean; reason?: string } {
  if (!character.rig) {
    return { ok: false, reason: 'Nhân vật chưa có rig hợp lệ.' };
  }
  if (clip.boneMapHash && character.rig.boneMapHash && clip.boneMapHash !== character.rig.boneMapHash) {
    return {
      ok: false,
      reason: `Clip "${clip.name}" thuộc rig khác (${clip.boneMapHash} ≠ ${character.rig.boneMapHash}). Không thể gán trực tiếp.`,
    };
  }
  return { ok: true };
}

/**
 * Validate the Animator state machine:
 * - Must have defaultStateId pointing to an existing state
 * - Every state must have a valid clipId
 * - No orphan/unreachable states from ENTRY / defaultStateId
 * - Transitions must reference valid states/params and avoid dead conditionless non-exit transitions
 */
export function validateAnimatorController(
  animator: AnimatorController,
  clips: AnimClip[],
  characterId: string
): ValidationIssueItem[] {
  const issues: ValidationIssueItem[] = [];
  const stateMap = new Map(animator.states.map((s) => [s.id, s]));
  const paramMap = new Map(animator.params.map((p) => [p.id, p]));
  const clipMap = new Map(clips.filter((c) => c.characterId === characterId).map((c) => [c.id, c]));

  if (animator.states.length === 0) {
    issues.push({
      id: 'anim_no_states',
      severity: 'error',
      code: 'ANIMATOR_NO_STATES',
      message: 'Animator chưa có State nào.',
      targetStep: 'animator',
    });
    return issues;
  }

  if (!animator.defaultStateId || !stateMap.has(animator.defaultStateId)) {
    issues.push({
      id: 'anim_no_default',
      severity: 'error',
      code: 'ANIMATOR_NO_DEFAULT_STATE',
      message: 'Animator chưa có Default State hợp lệ.',
      targetStep: 'animator',
    });
  }

  for (const state of animator.states) {
    if (!state.clipId) {
      issues.push({
        id: `state_no_clip_${state.id}`,
        severity: 'error',
        code: 'STATE_MISSING_CLIP',
        message: `State "${state.name}" chưa có clip.`,
        targetStep: 'animator',
        targetEntityId: state.id,
      });
    } else if (!clipMap.has(state.clipId)) {
      issues.push({
        id: `state_broken_clip_${state.id}`,
        severity: 'error',
        code: 'STATE_BROKEN_CLIP',
        message: `State "${state.name}" dùng clip đã bị xóa hoặc không thuộc nhân vật.`,
        targetStep: 'animator',
        targetEntityId: state.id,
      });
    }
  }

  // BFS reachability from defaultStateId and ENTRY transitions
  const reachable = new Set<string>();
  const queue: string[] = [];
  if (animator.defaultStateId && stateMap.has(animator.defaultStateId)) {
    reachable.add(animator.defaultStateId);
    queue.push(animator.defaultStateId);
  }
  for (const t of animator.transitions) {
    if ((t.from === 'ENTRY' || t.from === 'ANY') && t.to !== 'EXIT' && stateMap.has(t.to)) {
      if (!reachable.has(t.to)) {
        reachable.add(t.to);
        queue.push(t.to);
      }
    }
  }
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const t of animator.transitions) {
      if (t.from === cur && t.to !== 'EXIT' && stateMap.has(t.to) && !reachable.has(t.to)) {
        reachable.add(t.to);
        queue.push(t.to);
      }
    }
  }

  for (const state of animator.states) {
    if (!reachable.has(state.id)) {
      issues.push({
        id: `state_orphan_${state.id}`,
        severity: 'error',
        code: 'ANIMATOR_ORPHAN_STATE',
        message: `State "${state.name}" bị mồ côi (không tới được từ Entry hoặc Any State).`,
        targetStep: 'animator',
        targetEntityId: state.id,
      });
    }
  }

  for (const tr of animator.transitions) {
    if (tr.from !== 'ANY' && tr.from !== 'ENTRY' && !stateMap.has(tr.from)) {
      issues.push({
        id: `tr_bad_from_${tr.id}`,
        severity: 'error',
        code: 'TRANSITION_BAD_SOURCE',
        message: `Transition "${tr.id}" trỏ từ State nguồn không tồn tại.`,
        targetStep: 'animator',
        targetEntityId: tr.id,
      });
    }
    if (tr.to !== 'EXIT' && !stateMap.has(tr.to)) {
      issues.push({
        id: `tr_bad_to_${tr.id}`,
        severity: 'error',
        code: 'TRANSITION_BAD_TARGET',
        message: `Transition "${tr.id}" trỏ tới State đích không tồn tại.`,
        targetStep: 'animator',
        targetEntityId: tr.id,
      });
    }
    if (tr.from !== 'ENTRY' && !tr.hasExitTime && tr.conditions.length === 0) {
      issues.push({
        id: `tr_no_cond_${tr.id}`,
        severity: 'warning',
        code: 'TRANSITION_MISSING_CONDITION',
        message: `Transition (${tr.from} → ${tr.to}) chưa có Exit Time và cũng chưa có điều kiện chuyển.`,
        targetStep: 'animator',
        targetEntityId: tr.id,
      });
    }
    for (const cond of tr.conditions) {
      if (!paramMap.has(cond.paramId)) {
        issues.push({
          id: `tr_bad_param_${tr.id}_${cond.paramId}`,
          severity: 'error',
          code: 'TRANSITION_MISSING_PARAM',
          message: `Transition tham chiếu tham số không tồn tại (${cond.paramId}).`,
          targetStep: 'animator',
          targetEntityId: tr.id,
        });
      }
    }
  }

  return issues;
}

/**
 * Validate a Move's hard references before saving (Rule 4.5).
 */
export function validateMoveReferences(move: Move, state: ProjectState): ValidationIssueItem[] {
  const issues: ValidationIssueItem[] = [];
  const clipExists = state.clips.some(
    (c) => c.id === move.clipId && c.characterId === state.character.id
  );
  if (!move.clipId || !clipExists) {
    issues.push({
      id: `move_clip_${move.id}`,
      severity: 'error',
      code: 'MOVE_MISSING_CLIP',
      message: `Move "${move.name}" dùng clip đã bị xóa hoặc chưa chọn clip.`,
      targetStep: 'items_moves',
      targetEntityId: move.id,
    });
  }

  const triggerExists = state.animator.params.some(
    (p) => p.id === move.triggerParamId && p.type === 'trigger'
  );
  if (!move.triggerParamId || !triggerExists) {
    issues.push({
      id: `move_trigger_${move.id}`,
      severity: 'error',
      code: 'MOVE_MISSING_TRIGGER',
      message: `Move "${move.name}" thiếu trigger hợp lệ trong Animator.`,
      targetStep: 'items_moves',
      targetEntityId: move.id,
    });
  }

  if (move.requiredItemId) {
    const itemExists = state.items.some((it) => it.id === move.requiredItemId);
    if (!itemExists) {
      issues.push({
        id: `move_item_${move.id}`,
        severity: 'error',
        code: 'MOVE_MISSING_ITEM',
        message: `Move "${move.name}" yêu cầu vật phẩm không tồn tại.`,
        targetStep: 'items_moves',
        targetEntityId: move.id,
      });
    }
  }

  const socketIds = new Set(state.character.sockets.map((s) => s.id));
  const socketNames = new Set(state.character.sockets.map((s) => s.name));
  for (const hb of move.hitboxes) {
    const sid = hb.attach.socketId;
    if (sid && !socketIds.has(sid) && !socketNames.has(sid)) {
      issues.push({
        id: `move_hb_sock_${move.id}_${hb.id}`,
        severity: 'error',
        code: 'HITBOX_MISSING_SOCKET',
        message: `Hitbox của Move "${move.name}" gắn vào socket đã bị xóa.`,
        targetStep: 'items_moves',
        targetEntityId: move.id,
      });
    }
  }

  return issues;
}

/**
 * Run comprehensive validation across all 5 pipeline stages ("Kiểm tra toàn bộ").
 */
export function validateProjectAll(state: ProjectState): ValidationIssueItem[] {
  const issues: ValidationIssueItem[] = [];
  const { character } = state;

  // Stage 1: Character
  if (!character.rig || character.status === 'raw') {
    issues.push({
      id: 'char_not_rigged',
      severity: 'error',
      code: 'CHARACTER_RAW',
      message: 'Nhân vật chưa có rig hợp lệ. Cần Auto-Rig hoặc nạp skeleton.',
      targetStep: 'character',
      targetEntityId: character.id,
    });
  } else if (character.rigGrade === 'Fail') {
    issues.push({
      id: 'char_rig_grade_fail',
      severity: 'error',
      code: 'CHARACTER_RIG_FAIL',
      message: 'Rig bị Bác sĩ đánh giá Fail. Hãy bấm "Sửa tự động" hoặc "Chỉnh thủ công" để đạt hạng C trở lên.',
      targetStep: 'character',
      targetEntityId: character.id,
    });
  }
  if (character.needsCheck) {
    issues.push({
      id: 'char_needs_check',
      severity: 'warning',
      code: 'CHARACTER_NEEDS_CHECK',
      message: 'Rig nhân vật vừa thay đổi — cần kiểm tra lại.',
      targetStep: 'character',
      targetEntityId: character.id,
    });
  }
  for (const sock of character.sockets) {
    if (!sock.boneName) {
      issues.push({
        id: `sock_no_bone_${sock.id}`,
        severity: 'error',
        code: 'SOCKET_MISSING_BONE',
        message: `Socket "${sock.name}" chưa gắn vào xương.`,
        targetStep: 'items_moves',
        targetEntityId: sock.id,
      });
    } else if (sock.needsCheck) {
      issues.push({
        id: `sock_check_${sock.id}`,
        severity: 'warning',
        code: 'SOCKET_NEEDS_CHECK',
        message: `Socket "${sock.name}" cần kiểm tra sau khi đổi rig.`,
        targetStep: 'items_moves',
        targetEntityId: sock.id,
      });
    }
  }

  // Stage 2: Clips
  const charClips = state.clips.filter((c) => c.characterId === character.id);
  if (charClips.length === 0) {
    issues.push({
      id: 'no_clips',
      severity: 'warning',
      code: 'NO_CLIPS',
      message: 'Chưa có clip animation nào trong thư viện của nhân vật.',
      targetStep: 'animation',
    });
  }
  for (const clip of charClips) {
    if (clip.needsCheck) {
      issues.push({
        id: `clip_check_${clip.id}`,
        severity: 'warning',
        code: 'CLIP_NEEDS_CHECK',
        message: `Clip "${clip.name}" cần kiểm tra tương thích sau khi đổi rig.`,
        targetStep: 'animation',
        targetEntityId: clip.id,
      });
    }
  }

  // Stage 3: Animator
  issues.push(...validateAnimatorController(state.animator, state.clips, character.id));

  // Stage 4: Items & Moves
  const socketIds = new Set(character.sockets.map((s) => s.id));
  for (const item of state.items) {
    if (!item.socketId || !socketIds.has(item.socketId)) {
      issues.push({
        id: `item_no_sock_${item.id}`,
        severity: 'error',
        code: 'ITEM_MISSING_SOCKET',
        message: `Item "${item.name}" chưa gắn socket.`,
        targetStep: 'items_moves',
        targetEntityId: item.id,
      });
    }
  }
  if (state.moves.length === 0) {
    issues.push({
      id: 'no_moves',
      severity: 'warning',
      code: 'NO_MOVES',
      message: 'Chưa có Move nào được cấu hình.',
      targetStep: 'items_moves',
    });
  }
  for (const move of state.moves) {
    issues.push(...validateMoveReferences(move, state));
    if (move.needsCheck) {
      issues.push({
        id: `move_check_${move.id}`,
        severity: 'warning',
        code: 'MOVE_NEEDS_CHECK',
        message: `Move "${move.name}" cần kiểm tra sau khi đổi rig.`,
        targetStep: 'items_moves',
        targetEntityId: move.id,
      });
    }
  }

  // Stage 5: Input bindings
  const paramIds = new Set(state.animator.params.map((p) => p.id));
  for (const binding of state.inputBindings) {
    if (!paramIds.has(binding.paramId)) {
      issues.push({
        id: `input_bad_param_${binding.id}`,
        severity: 'error',
        code: 'INPUT_MISSING_PARAM',
        message: `Phím "${binding.key}" đang trỏ tới tham số Animator đã bị xóa.`,
        targetStep: 'gameplay',
        targetEntityId: binding.id,
      });
    }
  }

  return issues;
}

/**
 * Compute gating locks and status badges for each of the 5 pipeline stages (Section 3).
 */
export function getStepGates(state: ProjectState): Record<PipelineStepId, StepGateResult> {
  const { character, clips, animator, items, moves, inputBindings } = state;
  const allIssues = validateProjectAll(state);
  const issuesByStep = (step: PipelineStepId) => allIssues.filter((i) => i.targetStep === step);
  const hasErrors = (step: PipelineStepId) => issuesByStep(step).some((i) => i.severity === 'error');
  const hasWarnings = (step: PipelineStepId) => issuesByStep(step).some((i) => i.severity === 'warning');

  const isRigGradeBlocking = character.rigGrade === 'Fail';
  const isRigged =
    (character.status === 'rigged' || character.status === 'ready') &&
    character.rig !== null &&
    character.rig.boneCount > 0 &&
    !isRigGradeBlocking;

  const charClips = clips.filter((c) => c.characterId === character.id);
  const hasClip = charClips.length >= 1;
  const hasSocket = character.rig !== null && character.sockets.length >= 1;
  const animatorErrors = validateAnimatorController(animator, clips, character.id).filter(
    (i) => i.severity === 'error'
  );
  const isAnimatorOk = animatorErrors.length === 0;
  const hasMove = moves.some((m) => m.characterId === character.id);

  const step1: StepGateResult = {
    stepId: 'character',
    unlocked: true,
    reason: null,
    badge: isRigGradeBlocking
      ? 'error'
      : !isRigged
        ? 'in_progress'
        : hasErrors('character')
          ? 'error'
          : hasWarnings('character')
            ? 'in_progress'
            : 'valid',
  };

  const lockReasonNoRig = isRigGradeBlocking
    ? 'Chưa có rig hợp lệ (Hạng Fail — cần đạt C trở lên).'
    : 'Chưa có rig hợp lệ. Cần hoàn tất dựng nhân vật ở bước 1.';

  const step2Unlocked = isRigged;
  const step2: StepGateResult = {
    stepId: 'animation',
    unlocked: step2Unlocked,
    reason: step2Unlocked ? null : lockReasonNoRig,
    badge: !step2Unlocked
      ? 'locked'
      : !hasClip
        ? 'empty'
        : hasErrors('animation')
          ? 'error'
          : 'valid',
  };

  const step3Unlocked = step2Unlocked && hasClip;
  const step3: StepGateResult = {
    stepId: 'animator',
    unlocked: step3Unlocked,
    reason: step3Unlocked
      ? null
      : !step2Unlocked
        ? lockReasonNoRig
        : 'Cần ít nhất 1 clip của nhân vật này để mở Animator.',
    badge: !step3Unlocked
      ? 'locked'
      : animator.states.length === 0
        ? 'empty'
        : hasErrors('animator')
          ? 'error'
          : 'valid',
  };

  const step4Unlocked = isRigged && hasSocket;
  const step4: StepGateResult = {
    stepId: 'items_moves',
    unlocked: step4Unlocked,
    reason: step4Unlocked
      ? null
      : isRigGradeBlocking
        ? lockReasonNoRig
        : 'Nhân vật cần có rig hợp lệ và ít nhất 1 socket.',
    badge: !step4Unlocked
      ? 'locked'
      : moves.length === 0 && items.length === 0
        ? 'empty'
        : hasErrors('items_moves')
          ? 'error'
          : 'valid',
  };

  const step5Unlocked = isRigged && isAnimatorOk && hasMove;
  const step5: StepGateResult = {
    stepId: 'gameplay',
    unlocked: step5Unlocked,
    reason: step5Unlocked
      ? null
      : !isRigged
        ? lockReasonNoRig
        : !isAnimatorOk
          ? 'Animator chưa hợp lệ (cần Default State và không có State mồ côi/thiếu clip).'
          : 'Cần ít nhất 1 Move để chạy Gameplay.',
    badge: !step5Unlocked
      ? 'locked'
      : hasErrors('gameplay')
        ? 'error'
        : inputBindings.length > 0
          ? 'valid'
          : 'in_progress',
  };

  return {
    character: step1,
    animation: step2,
    animator: step3,
    items_moves: step4,
    gameplay: step5,
  };
}
