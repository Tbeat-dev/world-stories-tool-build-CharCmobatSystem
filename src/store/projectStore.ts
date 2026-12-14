import * as THREE from 'three';
import { createDefaultCombatMoves, PROP_CATALOG } from '../combat/RigBuilder';
import { mapBoneNameForExport, normalizeClipName } from '../combat/combatMath';
import type {
  BoneNamingMode,
  CombatFile,
  CombatHitboxDef,
  CombatMoveDef,
  PropWeaponId,
  SocketDef,
} from '../combat/types';
import { createDefaultVfxBindings, createDefaultVfxPresets } from '../vfx/VfxPresets';
import type { VfxBinding, VfxPreset } from '../vfx/VfxSystem';
import type {
  AnimClip,
  AnimatorController,
  AnimatorParam,
  AnimatorState,
  Character,
  ClipUsageSummary,
  CombatProjectPackageV2,
  InputBinding,
  Item,
  Move,
  MoveHitbox,
  MoveVfxRef,
  ProjectState,
  Socket,
  SocketUsageSummary,
  Transition,
} from './projectTypes';
import type { RigGroup } from '../rigging/RigGroups';
import { computeBoneMapHash } from './projectValidation';

export const PROJECT_STORAGE_KEY_PREFIX = 'bladeforge_project_v2_';

export function socketDefsToSockets(defs: SocketDef[]): Socket[] {
  return defs.map((d) => ({
    id: d.name,
    name: d.name,
    boneName: d.bone,
    boneExport: d.boneExport,
    offset: [...d.position],
    rotation: [...d.rotation],
    scale: [...d.scale],
  }));
}

export function socketsToSocketDefs(sockets: Socket[], boneNaming: BoneNamingMode): SocketDef[] {
  return sockets.map((s) => ({
    name: s.name,
    bone: s.boneName,
    boneExport: mapBoneNameForExport(s.boneName, boneNaming),
    position: [...s.offset],
    rotation: [...s.rotation],
    scale: s.scale ? [...s.scale] : [1, 1, 1],
  }));
}

export function serializeThreeClipTracks(clip: THREE.AnimationClip) {
  return {
    name: normalizeClipName(clip.name),
    duration: clip.duration,
    tracks: clip.tracks.map((t) => ({
      name: t.name,
      type: t.ValueTypeName,
      times: Array.from(t.times),
      values: Array.from(t.values),
    })),
  };
}

export function threeClipToAnimClip(
  clip: THREE.AnimationClip,
  characterId: string,
  boneMapHash: string,
  source: 'ai' | 'imported' | 'manual',
  options?: {
    id?: string;
    aiMeta?: AnimClip['aiMeta'];
    tags?: string[];
    loop?: boolean;
  }
): AnimClip {
  const norm = normalizeClipName(clip.name);
  const isLoop = options?.loop ?? /idle|run|walk|guard|breath/i.test(norm);
  return {
    id: options?.id ?? `clip_${norm}_${Math.random().toString(36).slice(2, 6)}`,
    name: norm,
    characterId,
    boneMapHash,
    source,
    ...(options?.aiMeta ? { aiMeta: options.aiMeta } : {}),
    duration: Number(Math.max(0.05, clip.duration).toFixed(4)),
    fps: 30,
    loop: isLoop,
    speed: 1,
    tags: options?.tags ?? (isLoop ? ['locomotion'] : ['combat']),
    events: [],
    tracks: serializeThreeClipTracks(clip),
  };
}

/**
 * Create a starter Unity-style Animator controller with Idle <-> Run and Any -> Attack (trigger).
 */
export function buildSampleAnimator(characterId: string, clips: AnimClip[]): AnimatorController {
  const findClip = (pattern: RegExp) => clips.find((c) => pattern.test(c.name)) ?? clips[0] ?? null;
  const idleClip = findClip(/idle/i);
  const runClip = findClip(/run|walk/i) ?? idleClip;
  const attackClip = findClip(/slash|attack|cleave|punch/i) ?? clips[clips.length - 1] ?? idleClip;

  const params: AnimatorParam[] = [
    { id: 'param_speed', name: 'Speed', type: 'float', default: 0 },
    { id: 'param_attack', name: 'Attack', type: 'trigger', default: false },
    { id: 'param_heavy', name: 'Heavy', type: 'trigger', default: false },
    { id: 'param_dash', name: 'Dash', type: 'trigger', default: false },
  ];

  const states: AnimatorState[] = [
    {
      id: 'state_idle',
      name: 'Idle',
      clipId: idleClip?.id ?? null,
      speed: 1,
      loop: true,
      pos: [130, 55],
    },
    {
      id: 'state_run',
      name: 'Run',
      clipId: runClip?.id ?? null,
      speed: 1,
      loop: true,
      pos: [340, 55],
    },
    {
      id: 'state_attack',
      name: 'Attack',
      clipId: attackClip?.id ?? null,
      speed: 1,
      loop: false,
      pos: [235, 170],
    },
  ];

  const transitions: Transition[] = [
    {
      id: 'tr_entry_idle',
      from: 'ENTRY',
      to: 'state_idle',
      hasExitTime: false,
      exitTime: 0,
      duration: 0.1,
      conditions: [],
    },
    {
      id: 'tr_idle_run',
      from: 'state_idle',
      to: 'state_run',
      hasExitTime: false,
      exitTime: 0,
      duration: 0.16,
      conditions: [{ paramId: 'param_speed', op: '>', value: 0.1 }],
    },
    {
      id: 'tr_run_idle',
      from: 'state_run',
      to: 'state_idle',
      hasExitTime: false,
      exitTime: 0,
      duration: 0.16,
      conditions: [{ paramId: 'param_speed', op: '<', value: 0.1 }],
    },
    {
      id: 'tr_any_attack',
      from: 'ANY',
      to: 'state_attack',
      hasExitTime: false,
      exitTime: 0,
      duration: 0.08,
      conditions: [{ paramId: 'param_attack', op: '==', value: true }],
    },
    {
      id: 'tr_attack_idle',
      from: 'state_attack',
      to: 'state_idle',
      hasExitTime: true,
      exitTime: 0.9,
      duration: 0.14,
      conditions: [],
    },
  ];

  return {
    id: `anim_ctrl_${characterId}`,
    characterId,
    params,
    states,
    transitions,
    defaultStateId: 'state_idle',
  };
}

export function combatMovesToProjectMoves(
  combatMoves: CombatMoveDef[],
  vfxBindings: VfxBinding[],
  clips: AnimClip[],
  characterId: string,
  animator: AnimatorController,
  defaultItemId?: string
): Move[] {
  const triggerByInput: Record<string, string> = {
    light: animator.params.find((p) => p.name === 'Attack')?.id ?? 'param_attack',
    heavy: animator.params.find((p) => p.name === 'Heavy')?.id ?? 'param_attack',
    dash: animator.params.find((p) => p.name === 'Dash')?.id ?? 'param_attack',
  };

  return combatMoves.map((cm) => {
    const norm = normalizeClipName(cm.animationName);
    const clip = clips.find((c) => normalizeClipName(c.name) === norm) ?? clips[0];
    const fps = clip?.fps ?? 30;
    const durationFrames = Math.max(1, Math.round((clip?.duration ?? 0.8) * fps));
    const startupFrames = Math.max(0, Math.round(cm.startupEnd * fps));
    const activeEndFrames = Math.max(startupFrames, Math.round(cm.activeEnd * fps));
    const activeFrames = Math.max(1, activeEndFrames - startupFrames);
    const recoveryFrames = Math.max(0, durationFrames - activeEndFrames);

    const hitboxes: MoveHitbox[] = cm.hitboxes.map((hb) => ({
      id: hb.id,
      attach: { socketId: hb.socket, boneName: hb.bone },
      shape: hb.shape,
      offset: [...hb.offset],
      radius: hb.radius,
      length: hb.length,
      activeFrom: Math.round(hb.startTime * fps),
      activeTo: Math.round(hb.endTime * fps),
      damage: hb.damage,
      knockback: hb.knockback,
      hitStopMs: hb.hitStopMs,
    }));

    const vfx: MoveVfxRef[] = vfxBindings
      .filter((b) => b.moveId === cm.id)
      .map((b) => ({
        id: b.id,
        vfxId: b.presetId,
        atFrame: Math.round(b.time * fps),
        socketId: b.socket,
        socketTip: b.socketTip,
        trigger: b.trigger,
        offset: [...b.offset],
        rotation: [...b.rotation],
      }));

    return {
      id: cm.id,
      name: cm.name,
      characterId,
      clipId: clip?.id ?? '',
      triggerParamId: triggerByInput[cm.input] ?? 'param_attack',
      inputKind: cm.input,
      requiredItemId: cm.input !== 'dash' ? defaultItemId : undefined,
      frames: {
        startup: startupFrames,
        active: activeFrames,
        recovery: recoveryFrames,
      },
      cancelStartFrame: Math.round(cm.cancelStart * fps),
      nextComboMoveId: cm.nextComboMoveId,
      mirrorOf: cm.mirrorOf,
      lungeDistance: cm.lungeDistance ?? 0,
      hitboxes,
      vfx,
    };
  });
}

export function projectMovesToCombatMoves(
  moves: Move[],
  clips: AnimClip[],
  sockets: Socket[],
  boneNaming: BoneNamingMode
): { combatMoves: CombatMoveDef[]; vfxBindings: VfxBinding[] } {
  const clipById = new Map(clips.map((c) => [c.id, c]));
  const socketById = new Map(sockets.map((s) => [s.id, s]));
  const vfxBindings: VfxBinding[] = [];

  const combatMoves: CombatMoveDef[] = moves.map((m) => {
    const clip = clipById.get(m.clipId);
    const fps = clip?.fps ?? 30;
    const startupEnd = Number((m.frames.startup / fps).toFixed(3));
    const activeEnd = Number(((m.frames.startup + m.frames.active) / fps).toFixed(3));
    const cancelStart = Number((m.cancelStartFrame / fps).toFixed(3));

    const hitboxes: CombatHitboxDef[] = m.hitboxes.map((hb) => {
      const sock = hb.attach.socketId ? socketById.get(hb.attach.socketId) : undefined;
      const boneName = hb.attach.boneName ?? sock?.boneName ?? 'hand_r';
      return {
        id: hb.id,
        socket: sock?.name ?? hb.attach.socketId ?? 'socket_weapon_tip',
        bone: boneName,
        boneExport: mapBoneNameForExport(boneName, boneNaming),
        shape: hb.shape === 'sphere' ? 'sphere' : 'capsule',
        offset: [...hb.offset],
        radius: hb.radius,
        length: hb.length,
        startTime: Number((hb.activeFrom / fps).toFixed(3)),
        endTime: Number((hb.activeTo / fps).toFixed(3)),
        damage: hb.damage,
        knockback: hb.knockback,
        hitStopMs: hb.hitStopMs,
      };
    });

    for (const vr of m.vfx) {
      vfxBindings.push({
        id: vr.id,
        presetId: vr.vfxId,
        moveId: m.id,
        trigger: vr.trigger,
        time: Number((vr.atFrame / fps).toFixed(3)),
        socket: vr.socketId ?? 'socket_weapon_tip',
        socketTip: vr.socketTip,
        offset: vr.offset ? [...vr.offset] : [0, 0, 0],
        rotation: vr.rotation ? [...vr.rotation] : [0, 0, 0],
      });
    }

    return {
      id: m.id,
      name: m.name,
      animationName: clip ? normalizeClipName(clip.name) : '',
      input: m.inputKind,
      startupEnd,
      activeEnd,
      cancelStart,
      nextComboMoveId: m.nextComboMoveId,
      mirrorOf: m.mirrorOf,
      lungeDistance: m.lungeDistance,
      hitboxes,
    };
  });

  return { combatMoves, vfxBindings };
}

export function createInitialProjectState(params?: {
  characterName?: string;
  boneNames?: string[];
  rigGroups?: RigGroup[];
  socketDefs?: SocketDef[];
  threeClips?: THREE.AnimationClip[];
  equippedProp?: PropWeaponId;
}): ProjectState {
  const charId = 'char_main';
  const charName = params?.characterName ?? 'Vanguard_Knight';
  const boneNames = params?.boneNames ?? [];
  const boneMapHash = boneNames.length > 0 ? computeBoneMapHash(boneNames) : '';
  const sockets = socketDefsToSockets(params?.socketDefs ?? []);
  const clips: AnimClip[] = (params?.threeClips ?? []).map((c) =>
    threeClipToAnimClip(c, charId, boneMapHash, 'imported')
  );

  const character: Character = {
    id: charId,
    name: charName,
    modelRef: `${charName}.glb`,
    normalize: { scale: 1, offset: [0, 0, 0] },
    rig:
      boneNames.length > 0
        ? { boneCount: boneNames.length, boneMapHash, template: 'humanoid', groups: params?.rigGroups ?? [] }
        : null,
    hitbox: { radius: 0.35, halfSegment: 0.55, center: [0, 0.9, 0] },
    sockets,
    status: boneNames.length > 0 ? 'ready' : 'raw',
  };

  const propId = params?.equippedProp ?? 'longsword';
  const propLabel = PROP_CATALOG.find((p) => p.id === propId)?.label ?? 'Trường kiếm';
  const handSocket = sockets.find((s) => s.name === 'socket_hand_r') ?? sockets[0];
  const defaultItem: Item | null =
    propId !== 'none' && handSocket
      ? {
          id: 'item_primary_weapon',
          name: propLabel,
          type: 'weapon',
          modelRef: propId,
          socketId: handSocket.id,
          stats: { damageMultiplier: 1 },
          hitboxIds: ['hb_light_1', 'hb_light_2', 'hb_heavy_1'],
        }
      : null;

  const animator = buildSampleAnimator(charId, clips);
  const defaultCombatMoves = createDefaultCombatMoves('default');
  const defaultPresets = createDefaultVfxPresets();
  const defaultBindings = createDefaultVfxBindings();
  const moves = combatMovesToProjectMoves(
    defaultCombatMoves,
    defaultBindings,
    clips,
    charId,
    animator,
    defaultItem?.id
  );

  const inputBindings: InputBinding[] = [
    { id: 'bind_wasd', key: 'WASD', paramId: 'param_speed', kind: 'axis' },
    { id: 'bind_j', key: 'J', paramId: 'param_attack', kind: 'press' },
    { id: 'bind_k', key: 'K', paramId: 'param_heavy', kind: 'press' },
    { id: 'bind_space', key: 'Space', paramId: 'param_dash', kind: 'press' },
  ];

  return {
    schemaVersion: 2,
    character,
    clips,
    aiDrafts: [],
    animator,
    items: defaultItem ? [defaultItem] : [],
    moves,
    inputBindings,
    vfxPresets: defaultPresets,
    vfxBindings: defaultBindings,
    animationSkills: [],
    boneNaming: 'default',
    selectedClipId: clips[0]?.id ?? null,
    selectedSocketId: sockets[0]?.id ?? null,
    selectedItemId: defaultItem?.id ?? null,
    selectedMoveId: moves[0]?.id ?? null,
  };
}

/**
 * Inspect where a clip is currently referenced (Animator states and Moves) before deletion.
 */
export function inspectClipUsage(state: ProjectState, clipId: string): ClipUsageSummary {
  const clip = state.clips.find((c) => c.id === clipId);
  const usingStates = state.animator.states.filter((s) => s.clipId === clipId);
  const usingMoves = state.moves.filter((m) => m.clipId === clipId);
  return {
    clipId,
    clipName: clip?.name ?? clipId,
    stateIds: usingStates.map((s) => s.id),
    stateNames: usingStates.map((s) => s.name),
    moveIds: usingMoves.map((m) => m.id),
    moveNames: usingMoves.map((m) => m.name),
    totalRefs: usingStates.length + usingMoves.length,
  };
}

/**
 * Safely delete a clip with explicit replacement or detachment across Animator and Moves (Section 3).
 */
export function deleteClipWithResolution(
  state: ProjectState,
  clipId: string,
  resolution: { mode: 'replace'; replacementClipId: string } | { mode: 'detach' }
): ProjectState {
  const nextClipId = resolution.mode === 'replace' ? resolution.replacementClipId : null;
  const nextClips = state.clips.filter((c) => c.id !== clipId);

  const nextStates = state.animator.states.map((s) =>
    s.clipId === clipId ? { ...s, clipId: nextClipId } : s
  );

  const nextMoves = state.moves.map((m) =>
    m.clipId === clipId ? { ...m, clipId: nextClipId ?? '' } : m
  );

  return {
    ...state,
    clips: nextClips,
    animator: {
      ...state.animator,
      states: nextStates,
    },
    moves: nextMoves,
    selectedClipId:
      state.selectedClipId === clipId ? nextClips[0]?.id ?? null : state.selectedClipId,
  };
}

/**
 * Inspect where a socket is referenced (Items, Move hitboxes, VFX) before deletion.
 */
export function inspectSocketUsage(state: ProjectState, socketId: string): SocketUsageSummary {
  const sock = state.character.sockets.find((s) => s.id === socketId || s.name === socketId);
  const sid = sock?.id ?? socketId;
  const sname = sock?.name ?? socketId;
  const usingItems = state.items.filter((i) => i.socketId === sid || i.socketId === sname);
  let moveHitboxCount = 0;
  let moveVfxCount = 0;
  for (const m of state.moves) {
    for (const hb of m.hitboxes) {
      if (hb.attach.socketId === sid || hb.attach.socketId === sname) moveHitboxCount++;
    }
    for (const vr of m.vfx) {
      if (vr.socketId === sid || vr.socketId === sname) moveVfxCount++;
    }
  }
  return {
    socketId: sid,
    socketName: sname,
    itemIds: usingItems.map((i) => i.id),
    itemNames: usingItems.map((i) => i.name),
    moveHitboxCount,
    moveVfxCount,
    totalRefs: usingItems.length + moveHitboxCount + moveVfxCount,
  };
}

/**
 * Safely delete a socket with explicit replacement or detachment (Section 3).
 */
export function deleteSocketWithResolution(
  state: ProjectState,
  socketId: string,
  resolution: { mode: 'replace'; replacementSocketId: string } | { mode: 'detach' }
): ProjectState {
  const replacement = resolution.mode === 'replace' ? resolution.replacementSocketId : '';
  const nextSockets = state.character.sockets.filter(
    (s) => s.id !== socketId && s.name !== socketId
  );
  const nextItems = state.items.map((it) =>
    it.socketId === socketId ? { ...it, socketId: replacement } : it
  );
  const nextMoves = state.moves.map((m) => ({
    ...m,
    hitboxes: m.hitboxes.map((hb) =>
      hb.attach.socketId === socketId
        ? { ...hb, attach: { ...hb.attach, socketId: replacement || undefined } }
        : hb
    ),
    vfx: m.vfx.map((vr) =>
      vr.socketId === socketId ? { ...vr, socketId: replacement || undefined } : vr
    ),
  }));

  return {
    ...state,
    character: {
      ...state.character,
      sockets: nextSockets,
    },
    items: nextItems,
    moves: nextMoves,
    selectedSocketId:
      state.selectedSocketId === socketId ? nextSockets[0]?.id ?? null : state.selectedSocketId,
  };
}

/**
 * Handle rig change (e.g., re-running Auto-Rig or changing skeleton):
 * marks existing clips, sockets, and moves as needing check instead of deleting them (Section 3).
 */
export function applyRigChangeToProject(
  state: ProjectState,
  params: {
    characterName: string;
    rig: { boneCount: number; boneMapHash: string; template: string; groups?: RigGroup[] };
    rigGrade?: Character['rigGrade'];
    sockets: Socket[];
    hitbox?: { radius: number; halfSegment: number; center: [number, number, number] };
    newClips?: AnimClip[];
  }
): ProjectState {
  const prevHash = state.character.rig?.boneMapHash ?? '';
  const rigChanged = prevHash !== '' && prevHash !== params.rig.boneMapHash;

  const existingClips = state.clips.map((c) =>
    rigChanged && c.boneMapHash !== params.rig.boneMapHash ? { ...c, needsCheck: true } : c
  );

  // Merge newly extracted clips from the rigged model without wiping user-authored clips
  const mergedClips = [...existingClips];
  for (const nc of params.newClips ?? []) {
    const idx = mergedClips.findIndex((c) => normalizeClipName(c.name) === normalizeClipName(nc.name));
    if (idx >= 0) {
      mergedClips[idx] = { ...nc, id: mergedClips[idx].id, needsCheck: false };
    } else {
      mergedClips.push(nc);
    }
  }

  const flaggedMoves = rigChanged
    ? state.moves.map((m) => ({ ...m, needsCheck: true }))
    : state.moves;

  const flaggedSockets = params.sockets.map((s) =>
    rigChanged ? { ...s, needsCheck: true } : s
  );

  const resolvedGroups = params.rig.groups ?? state.character.rig?.groups ?? [];

  return {
    ...state,
    character: {
      ...state.character,
      name: params.characterName,
      rig: { ...params.rig, groups: structuredClone(resolvedGroups) },
      rigGrade: params.rigGrade ?? state.character.rigGrade,
      hitbox: params.hitbox ?? state.character.hitbox,
      sockets: flaggedSockets,
      status: params.rigGrade === 'Fail' ? 'raw' : 'rigged',
      needsCheck: rigChanged,
    },
    clips: mergedClips,
    moves: flaggedMoves,
  };
}

export function migrateProjectRigGroups(state: ProjectState): ProjectState {
  if (!state.character.rig) return state;
  if (Array.isArray(state.character.rig.groups)) return state;
  return {
    ...state,
    character: {
      ...state.character,
      rig: {
        ...state.character.rig,
        groups: [],
      },
    },
  };
}

/**
 * Migrate or merge a legacy v1 CombatFile into the unified ProjectState.
 */
export function applyLegacyCombatFileV1(state: ProjectState, file: CombatFile): ProjectState {
  const sockets = socketDefsToSockets(file.sockets);
  const moves = combatMovesToProjectMoves(
    file.moves,
    file.vfxBindings,
    state.clips,
    state.character.id,
    state.animator,
    state.items[0]?.id
  );
  return {
    ...state,
    character: {
      ...state.character,
      name: file.meta.character || state.character.name,
      sockets: sockets.length > 0 ? sockets : state.character.sockets,
    },
    moves,
    vfxPresets: file.vfxPresets,
    vfxBindings: file.vfxBindings,
    animationSkills: file.animationSkills ?? state.animationSkills,
    boneNaming: file.meta.boneNaming ?? state.boneNaming,
    selectedMoveId: moves[0]?.id ?? null,
  };
}

export function buildProjectPackageV2(state: ProjectState): CombatProjectPackageV2 {
  return {
    schemaVersion: 2,
    exportedAt: new Date().toISOString(),
    character: structuredClone(state.character),
    clips: structuredClone(state.clips),
    animator: structuredClone(state.animator),
    items: structuredClone(state.items),
    moves: structuredClone(state.moves),
    inputBindings: structuredClone(state.inputBindings),
    vfxPresets: structuredClone(state.vfxPresets),
    vfxBindings: structuredClone(state.vfxBindings),
    animationSkills: structuredClone(state.animationSkills),
    boneNaming: state.boneNaming,
  };
}

export function validateAndImportProjectPackageV2(raw: unknown): {
  valid: boolean;
  pkg?: CombatProjectPackageV2;
  errors: string[];
  warnings: string[];
} {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!raw || typeof raw !== 'object') {
    return { valid: false, errors: ['Tệp JSON không hợp lệ.'], warnings };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.schemaVersion !== 2) {
    errors.push(
      `schemaVersion không hợp lệ (${String(obj.schemaVersion ?? 'thiếu')}). Chỉ hỗ trợ schemaVersion = 2.`
    );
    return { valid: false, errors, warnings };
  }
  if (!obj.character || !Array.isArray(obj.clips) || !obj.animator || !Array.isArray(obj.moves)) {
    errors.push('Thiếu dữ liệu bắt buộc (character, clips, animator hoặc moves).');
    return { valid: false, errors, warnings };
  }

  const pkg = structuredClone(obj) as unknown as CombatProjectPackageV2;
  if (pkg.character.rig && !Array.isArray(pkg.character.rig.groups)) {
    pkg.character.rig.groups = [];
  }
  const clipIds = new Set(pkg.clips.map((c) => c.id));
  const socketIds = new Set(pkg.character.sockets.map((s) => s.id));
  const paramIds = new Set(pkg.animator.params.map((p) => p.id));
  const itemIds = new Set((pkg.items ?? []).map((i) => i.id));

  for (const s of pkg.animator.states) {
    if (s.clipId && !clipIds.has(s.clipId)) {
      errors.push(`State "${s.name}" tham chiếu clipId "${s.clipId}" không tồn tại.`);
    }
  }
  for (const m of pkg.moves) {
    if (m.clipId && !clipIds.has(m.clipId)) {
      errors.push(`Move "${m.name}" tham chiếu clipId "${m.clipId}" không tồn tại.`);
    }
    if (m.triggerParamId && !paramIds.has(m.triggerParamId)) {
      errors.push(`Move "${m.name}" tham chiếu triggerParamId "${m.triggerParamId}" không tồn tại.`);
    }
    if (m.requiredItemId && !itemIds.has(m.requiredItemId)) {
      errors.push(`Move "${m.name}" tham chiếu requiredItemId "${m.requiredItemId}" không tồn tại.`);
    }
  }
  for (const it of pkg.items ?? []) {
    if (it.socketId && !socketIds.has(it.socketId)) {
      errors.push(`Item "${it.name}" tham chiếu socketId "${it.socketId}" không tồn tại.`);
    }
  }
  for (const b of pkg.inputBindings ?? []) {
    if (!paramIds.has(b.paramId)) {
      errors.push(`Input "${b.key}" tham chiếu paramId "${b.paramId}" không tồn tại.`);
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors, warnings };
  }
  return { valid: true, pkg, errors, warnings };
}
