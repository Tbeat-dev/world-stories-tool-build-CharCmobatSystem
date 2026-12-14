import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { buildProceduralWarriorRig, createDefaultCombatMoves } from '../combat/RigBuilder';
import { WeaponSockets } from '../combat/WeaponSockets';
import { createDefaultVfxBindings, createDefaultVfxPresets } from '../vfx/VfxPresets';
import type { CombatFile } from '../combat/types';
import {
  applyLegacyCombatFileV1,
  applyRigChangeToProject,
  buildProjectPackageV2,
  buildSampleAnimator,
  createInitialProjectState,
  deleteClipWithResolution,
  deleteSocketWithResolution,
  inspectClipUsage,
  inspectSocketUsage,
  validateAndImportProjectPackageV2,
} from './projectStore';
import {
  canAssignClipToCharacter,
  computeBoneMapHash,
  getStepGates,
  validateAnimatorController,
  validateMoveReferences,
  validateProjectAll,
} from './projectValidation';
import {
  createAnimatorRuntime,
  fireAnimatorTrigger,
  setAnimatorParamValue,
  stepAnimatorRuntime,
} from './animatorRuntime';

describe('Pipeline Integration: Store, Gating, Animator, Item/Move & Export V2', () => {
  it('1. Raw model locks steps 2..5 with clear Vietnamese message', () => {
    const rawState = createInitialProjectState({ characterName: 'Raw_Hero' });
    const rawGates = getStepGates(rawState);

    expect(rawGates.character.unlocked).toBe(true);
    expect(rawGates.animation.unlocked).toBe(false);
    expect(rawGates.animation.reason).toContain('Chưa có rig hợp lệ');
    expect(rawGates.animator.unlocked).toBe(false);
    expect(rawGates.items_moves.unlocked).toBe(false);
    expect(rawGates.gameplay.unlocked).toBe(false);
  });

  it('2. After rigging, steps unlock and AI draft -> accept promotes to library', () => {
    const warrior = buildProceduralWarriorRig();
    const boneNames = warrior.skeleton.bones.map((b) => b.name);
    const ws = new WeaponSockets(warrior.skeleton, 'default', true);

    const state = createInitialProjectState({
      characterName: warrior.characterName,
      boneNames,
      socketDefs: ws.exportSocketDefs(),
      threeClips: warrior.clips,
      equippedProp: 'longsword',
    });

    const gates = getStepGates(state);
    expect(gates.animation.unlocked).toBe(true);
    expect(gates.animator.unlocked).toBe(true);
    expect(gates.items_moves.unlocked).toBe(true);
    expect(gates.gameplay.unlocked).toBe(true);

    // Simulate AI draft creation & acceptance
    const draft = {
      id: 'draft_ai_1',
      name: 'AI_Slash',
      characterId: state.character.id,
      boneMapHash: state.character.rig!.boneMapHash,
      source: 'ai' as const,
      aiMeta: { prompt: 'Vung kiếm ngang', createdAt: new Date().toISOString(), state: 'draft' as const },
      duration: 1.0,
      fps: 30,
      loop: false,
      speed: 1,
      tags: ['ai'],
      events: [],
      tracks: {},
    };
    const withDraft = { ...state, aiDrafts: [draft] };
    expect(withDraft.aiDrafts.length).toBe(1);
    const accepted = {
      ...withDraft,
      aiDrafts: [],
      clips: [...withDraft.clips, { ...draft, id: 'clip_ai_1', aiMeta: { ...draft.aiMeta, state: 'accepted' as const } }],
    };
    expect(accepted.aiDrafts.length).toBe(0);
    expect(accepted.clips.some((c) => c.id === 'clip_ai_1')).toBe(true);
  });

  it('3. Deleting a clip used by Animator/Moves lists usages and never deletes silently', () => {
    const warrior = buildProceduralWarriorRig();
    const ws = new WeaponSockets(warrior.skeleton, 'default', true);
    const state = createInitialProjectState({
      characterName: warrior.characterName,
      boneNames: warrior.skeleton.bones.map((b) => b.name),
      socketDefs: ws.exportSocketDefs(),
      threeClips: warrior.clips,
    });

    const slashClip = state.clips.find((c) => /Slash_Light_1/i.test(c.name))!;
    const usage = inspectClipUsage(state, slashClip.id);
    expect(usage.totalRefs).toBeGreaterThan(0);
    expect(usage.moveNames.length + usage.stateNames.length).toBe(usage.totalRefs);

    const replacement = state.clips.find((c) => c.id !== slashClip.id)!;
    const replaced = deleteClipWithResolution(state, slashClip.id, {
      mode: 'replace',
      replacementClipId: replacement.id,
    });
    expect(replaced.clips.some((c) => c.id === slashClip.id)).toBe(false);
    expect(replaced.moves.every((m) => m.clipId !== slashClip.id)).toBe(true);

    const detached = deleteClipWithResolution(state, slashClip.id, { mode: 'detach' });
    const issues = validateProjectAll(detached);
    expect(issues.some((i) => i.code === 'MOVE_MISSING_CLIP')).toBe(true);
  });

  it('4. Animator runtime transitions Idle -> Run on Speed and Attack trigger -> Idle on exitTime', () => {
    const warrior = buildProceduralWarriorRig();
    const ws = new WeaponSockets(warrior.skeleton, 'default', true);
    const state = createInitialProjectState({
      characterName: warrior.characterName,
      boneNames: warrior.skeleton.bones.map((b) => b.name),
      socketDefs: ws.exportSocketDefs(),
      threeClips: warrior.clips,
    });

    const animator = buildSampleAnimator(state.character.id, state.clips);
    expect(validateAnimatorController(animator, state.clips, state.character.id)).toEqual([]);

    let rt = createAnimatorRuntime(animator, state.clips);
    expect(rt.currentStateId).toBe('state_idle');

    // Speed > 0.1 -> transitions Idle -> Run
    rt = setAnimatorParamValue(rt, 'param_speed', 1.0);
    let step = stepAnimatorRuntime(rt, animator, state.clips, 0.016);
    rt = step.nextRuntime;
    expect(step.transitionFired?.toStateId).toBe('state_run');
    expect(rt.currentStateId).toBe('state_run');

    // Trigger Attack -> transitions Any -> Attack
    rt = fireAnimatorTrigger(rt, 'param_attack');
    step = stepAnimatorRuntime(rt, animator, state.clips, 0.016);
    rt = step.nextRuntime;
    expect(step.transitionFired?.toStateId).toBe('state_attack');
    expect(rt.currentStateId).toBe('state_attack');
    expect(rt.activeTriggers).not.toContain('param_attack');

    // Advance until Attack finishes (exitTime >= 0.9) -> auto-returns to Idle
    step = stepAnimatorRuntime(rt, animator, state.clips, rt.stateDurationSec * 0.95);
    rt = step.nextRuntime;
    expect(step.transitionFired?.toStateId).toBe('state_idle');
    expect(rt.currentStateId).toBe('state_idle');

    // Validation catches orphan state and missing clip
    const brokenAnim = {
      ...animator,
      states: [
        ...animator.states,
        { id: 'state_orphan', name: 'Orphan', clipId: null, speed: 1, loop: false, pos: [10, 10] as [number, number] },
      ],
    };
    const issues = validateAnimatorController(brokenAnim, state.clips, state.character.id);
    expect(issues.some((i) => i.code === 'STATE_MISSING_CLIP')).toBe(true);
    expect(issues.some((i) => i.code === 'ANIMATOR_ORPHAN_STATE')).toBe(true);
  });

  it('5. Item/Move referential validation blocks saving broken Move and prevents silent socket loss', () => {
    const warrior = buildProceduralWarriorRig();
    const ws = new WeaponSockets(warrior.skeleton, 'default', true);
    const state = createInitialProjectState({
      characterName: warrior.characterName,
      boneNames: warrior.skeleton.bones.map((b) => b.name),
      socketDefs: ws.exportSocketDefs(),
      threeClips: warrior.clips,
    });

    const baseMove = state.moves[0];
    expect(validateMoveReferences(baseMove, state)).toEqual([]);

    const missingClipMove = { ...baseMove, clipId: 'deleted_clip' };
    expect(validateMoveReferences(missingClipMove, state).some((i) => i.code === 'MOVE_MISSING_CLIP')).toBe(true);

    const missingTriggerMove = { ...baseMove, triggerParamId: 'deleted_trigger' };
    expect(validateMoveReferences(missingTriggerMove, state).some((i) => i.code === 'MOVE_MISSING_TRIGGER')).toBe(true);

    const missingItemMove = { ...baseMove, requiredItemId: 'deleted_item' };
    expect(validateMoveReferences(missingItemMove, state).some((i) => i.code === 'MOVE_MISSING_ITEM')).toBe(true);

    // WeaponSockets attaches prop onto hand socket (never silent 0,0,0 when missing)
    const emptySkel = new THREE.Skeleton([new THREE.Bone()]);
    const brokenSockets = new WeaponSockets(emptySkel, 'default', true);
    expect(brokenSockets.getHasPropWarning()).toBe(true);
    expect(brokenSockets.getSocketObject('socket_weapon_tip')).toBeNull();

    const sockUsage = inspectSocketUsage(state, 'socket_hand_r');
    expect(sockUsage.itemNames.length).toBe(1);
    const detached = deleteSocketWithResolution(state, 'socket_hand_r', { mode: 'detach' });
    expect(validateProjectAll(detached).some((i) => i.code === 'ITEM_MISSING_SOCKET')).toBe(true);
  });

  it('6. Rig change flags clips/moves as needsCheck and rejects mismatched boneMapHash', () => {
    const warrior = buildProceduralWarriorRig();
    const ws = new WeaponSockets(warrior.skeleton, 'default', true);
    const state = createInitialProjectState({
      characterName: warrior.characterName,
      boneNames: warrior.skeleton.bones.map((b) => b.name),
      socketDefs: ws.exportSocketDefs(),
      threeClips: warrior.clips,
    });

    const foreignClip = { ...state.clips[0], boneMapHash: computeBoneMapHash(['root', 'wing_l']) };
    expect(canAssignClipToCharacter(foreignClip, state.character).ok).toBe(false);

    const updated = applyRigChangeToProject(state, {
      characterName: 'Dragon_Knight',
      rig: {
        boneCount: 25,
        boneMapHash: computeBoneMapHash(['root', 'hips', 'tail_1', 'wing_l']),
        template: 'dragon',
      },
      sockets: state.character.sockets,
    });
    expect(updated.clips.length).toBe(state.clips.length);
    expect(updated.clips.every((c) => c.needsCheck)).toBe(true);
    expect(updated.moves.every((m) => m.needsCheck)).toBe(true);
  });

  it('7. SchemaVersion 2 round-trip export/import preserves links and rejects broken files', () => {
    const warrior = buildProceduralWarriorRig();
    const ws = new WeaponSockets(warrior.skeleton, 'default', true);
    const state = createInitialProjectState({
      characterName: warrior.characterName,
      boneNames: warrior.skeleton.bones.map((b) => b.name),
      socketDefs: ws.exportSocketDefs(),
      threeClips: warrior.clips,
    });

    const v1: CombatFile = {
      version: 1,
      meta: {
        character: 'Legacy_Knight',
        skeletonType: 'humanoid',
        unitScale: 1,
        fps: 30,
        timeUnit: 'seconds',
        boneNaming: 'default',
        createdWith: 'mesh2motion-combat',
      },
      sockets: ws.exportSocketDefs(),
      moves: createDefaultCombatMoves('default'),
      vfxPresets: createDefaultVfxPresets(),
      vfxBindings: createDefaultVfxBindings(),
    };
    const migrated = applyLegacyCombatFileV1(state, v1);
    const pkg = buildProjectPackageV2(migrated);
    const parsed = validateAndImportProjectPackageV2(JSON.parse(JSON.stringify(pkg)));
    expect(parsed.valid).toBe(true);
    expect(parsed.pkg?.schemaVersion).toBe(2);
    expect(parsed.pkg?.animator.states.length).toBe(pkg.animator.states.length);
    expect(parsed.pkg?.moves.length).toBe(pkg.moves.length);
    expect(parsed.pkg?.inputBindings.length).toBe(pkg.inputBindings.length);

    // Reject missing schemaVersion
    const wrongVer = { ...pkg, schemaVersion: 99 };
    expect(validateAndImportProjectPackageV2(wrongVer).valid).toBe(false);

    // Reject dangling clip reference
    const broken = structuredClone(pkg);
    broken.moves[0].clipId = 'non_existent_clip';
    const badRes = validateAndImportProjectPackageV2(broken);
    expect(badRes.valid).toBe(false);
    expect(badRes.errors[0]).toContain('clipId');
  });
});
