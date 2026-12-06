import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  PanelRightClose,
  PanelRightOpen,
  Redo2,
  RotateCcw,
  Swords,
  Undo2,
} from 'lucide-react';
import { StudioEngine, type PlaybackSnapshot } from './combat/StudioEngine';
import { createDefaultCombatMoves } from './combat/RigBuilder';
import { createDefaultVfxBindings, createDefaultVfxPresets } from './vfx/VfxPresets';
import {
  buildCombatFileSnapshot,
  buildStandaloneVfxJsBundle,
  EMBED_SNIPPET,
  exportCharacterGlb,
  loadDraftFromStorage,
  saveDraftToStorage,
  triggerDownload,
  validateForExport,
} from './combat/CombatExport';
import { normalizeClipName, validateCombatFile } from './combat/combatMath';
import type {
  BoneNamingMode,
  CombatFile,
  CombatHitboxDef,
  CombatMoveDef,
  PropWeaponId,
  SocketDef,
  StudioTab,
  ValidationResult,
} from './combat/types';
import type { PlaytestHudSnapshot } from './combat/PlaytestController';
import type { VfxBinding, VfxPreset } from './vfx/VfxSystem';
import { TimelineBar } from './combat-ui/TimelineBar';
import { InspectorPanel } from './combat-ui/InspectorPanel';
import { AutoRigPanel } from './combat-ui/AutoRigPanel';
import { PoseAnimatorOverlay } from './combat-ui/PoseAnimatorOverlay';
import type {
  ModelAnalysisReport,
  RigProcessStep,
  RigQualitySummary,
  SkeletonType,
} from './rigging/AutoRigWorkflow';
import {
  AnimatorUndoStack,
  createAuthoredClipFromBindPose,
  deleteKeySelections,
  duplicateKeySelections,
  insertEaseInBetweens,
  isRootTranslatableBone,
  makeLoopMatch,
  moveKeySelections,
  sampleAuthoredClipAtFrame,
  setBonePosKey,
  setBoneRotKey,
  validateAndFilterAnimJson,
} from './animator/KeyframeStore';
import { buildThreeAnimationClip } from './animator/ClipBuilder';
import type {
  AuthoredAnimFile,
  AuthoredClip,
  IkLimbToggleState,
  KeyInterpolationMode,
  KeySelection,
  PoseSnapshotMap,
} from './animator/types';
import { AiAnimPanel } from './ai-anim/AiAnimPanel';
import type { CombatAnnotationDraft } from './ai-anim/types';

interface EditorSnapshot {
  sockets: SocketDef[];
  moves: CombatMoveDef[];
  vfxPresets: VfxPreset[];
  vfxBindings: VfxBinding[];
}

export function App() {
  const canvasMountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<StudioEngine | null>(null);

  const [activeTab, setActiveTab] = useState<StudioTab>('moves');
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [inPlaytest, setInPlaytest] = useState(false);
  const [contextLost, setContextLost] = useState(false);

  // Character & Clip Metadata
  const [characterName, setCharacterName] = useState('Vanguard_Knight');
  const [boneNames, setBoneNames] = useState<string[]>([]);
  const [availableClips, setAvailableClips] = useState<{ name: string; duration: number }[]>([]);
  const [selectedExportClips, setSelectedExportClips] = useState<string[]>([]);

  // Combat & VFX State
  const [equippedProp, setEquippedProp] = useState<PropWeaponId>('longsword');
  const [hasPropWarning, setHasPropWarning] = useState(false);
  const [sockets, setSockets] = useState<SocketDef[]>([]);
  const [selectedSocketName, setSelectedSocketName] = useState<string | null>(null);
  const [gizmoMode, setGizmoMode] = useState<'translate' | 'rotate'>('translate');
  const [showSkeleton, setShowSkeleton] = useState(false);
  const [showSocketGizmos, setShowSocketGizmos] = useState(true);

  const [moves, setMoves] = useState<CombatMoveDef[]>(() => createDefaultCombatMoves('default'));
  const [selectedMoveId, setSelectedMoveId] = useState<string>('move_light_1');

  const [vfxPresets, setVfxPresets] = useState<VfxPreset[]>(() => createDefaultVfxPresets());
  const [vfxBindings, setVfxBindings] = useState<VfxBinding[]>(() => createDefaultVfxBindings());
  const [selectedPresetId, setSelectedPresetId] = useState<string>('vfx_kiem_khi_do');
  const [selectedBindingId, setSelectedBindingId] = useState<string | null>('bind_light1_ribbon');

  // Playback State
  const [playback, setPlayback] = useState<PlaybackSnapshot>({
    clipName: 'Slash_Light_1',
    currentTime: 0,
    duration: 0.75,
    isPlaying: true,
  });
  const [playbackSpeed, setPlaybackSpeed] = useState(1);

  // Export & Import State
  const [boneNaming, setBoneNaming] = useState<BoneNamingMode>('default');
  const [skeletonOnly, setSkeletonOnly] = useState(false);
  const [includeMirroredMoves, setIncludeMirroredMoves] = useState(false);
  const [exportFormat, setExportFormat] = useState<'glb' | 'fbx'>('glb');
  const [exportValidation, setExportValidation] = useState<ValidationResult | null>(null);
  const [importReport, setImportReport] = useState<{ errors: string[]; warnings: string[] } | null>(
    null
  );
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  // Playtest HUD
  const [playtestHud, setPlaytestHud] = useState<PlaytestHudSnapshot>({
    state: 'Idle',
    activeMoveName: null,
    dummyHp: 500,
    dummyMaxHp: 500,
    lastDamage: 0,
    comboCount: 0,
    hitStopRemainingMs: 0,
  });

  // Undo / Redo Stacks (max 50)
  const undoStackRef = useRef<EditorSnapshot[]>([]);
  const redoStackRef = useRef<EditorSnapshot[]>([]);
  const [undoCount, setUndoCount] = useState(0);
  const [redoCount, setRedoCount] = useState(0);

  // === PHASE R: AUTO-RIG STATE ===
  const [rigAnalysis, setRigAnalysis] = useState<ModelAnalysisReport | null>(null);
  const [rigSkeletonType, setRigSkeletonType] = useState<SkeletonType>('human');
  const [rigStep, setRigStep] = useState<RigProcessStep | null>(null);
  const [guidedWizardMode, setGuidedWizardMode] = useState(false);
  const [wizardAwaitingConfirm, setWizardAwaitingConfirm] = useState(false);
  const [rigSummary, setRigSummary] = useState<RigQualitySummary | null>(null);
  const [rigError, setRigError] = useState<string | null>(null);

  // === PHASE K & K+: POSE & KEYFRAME ANIMATOR STATE ===
  const [boneHierarchy, setBoneHierarchy] = useState<
    { name: string; parentName: string | null; depth: number }[]
  >([]);
  const [authoredClip, setAuthoredClip] = useState<AuthoredClip>(() =>
    createAuthoredClipFromBindPose('Custom_Slash_1', 60, {})
  );
  const [poseFrame, setPoseFrame] = useState(0);
  const [posePlaying, setPosePlaying] = useState(false);
  const [selectedPoseBone, setSelectedPoseBone] = useState<string | null>(null);
  const [poseTransformMode, setPoseTransformMode] = useState<'rotate' | 'translate'>('rotate');
  const [autoKey, setAutoKey] = useState(true);
  const [symmetry, setSymmetry] = useState(false);
  const [onionSkin, setOnionSkin] = useState(false);
  const [ikToggles, setIkToggles] = useState<IkLimbToggleState>({
    arm_l: false,
    arm_r: false,
    leg_l: false,
    leg_r: false,
    pinFeet: false,
  });
  const [selectedKeys, setSelectedKeys] = useState<KeySelection[]>([]);
  const [copiedPose, setCopiedPose] = useState<PoseSnapshotMap | null>(null);
  const [copiedKeys, setCopiedKeys] = useState<
    { boneName: string; relFrame: number; q: [number, number, number, number]; v?: [number, number, number] }[]
  >([]);
  const [animReport, setAnimReport] = useState<{ errors: string[]; warnings: string[] } | null>(null);
  const animUndoRef = useRef(new AnimatorUndoStack());
  const [animUndoVersion, setAnimUndoVersion] = useState(0);

  // === AI ANIMATION STUDIO STATE ===
  const [poseRightTab, setPoseRightTab] = useState<'manual' | 'ai'>('manual');
  const [previewClipOverride, setPreviewClipOverride] = useState<AuthoredClip | null>(null);
  const [combatDraft, setCombatDraft] = useState<CombatAnnotationDraft | null>(null);

  // Refs for StudioEngine callbacks so closures never go stale
  const activeTabRef = useRef<StudioTab>(activeTab);
  activeTabRef.current = activeTab;
  const poseFrameRef = useRef(poseFrame);
  poseFrameRef.current = poseFrame;
  const autoKeyRef = useRef(autoKey);
  autoKeyRef.current = autoKey;

  const pushUndoSnapshot = useCallback(
    (snap: EditorSnapshot) => {
      undoStackRef.current.push(structuredClone(snap));
      if (undoStackRef.current.length > 50) undoStackRef.current.shift();
      redoStackRef.current = [];
      setUndoCount(undoStackRef.current.length);
      setRedoCount(0);
    },
    []
  );

  const recordBeforeMutate = useCallback(() => {
    pushUndoSnapshot({ sockets, moves, vfxPresets, vfxBindings });
  }, [sockets, moves, vfxPresets, vfxBindings, pushUndoSnapshot]);

  const handleUndo = useCallback(() => {
    const prev = undoStackRef.current.pop();
    if (!prev) return;
    redoStackRef.current.push(structuredClone({ sockets, moves, vfxPresets, vfxBindings }));
    setSockets(prev.sockets);
    setMoves(prev.moves);
    setVfxPresets(prev.vfxPresets);
    setVfxBindings(prev.vfxBindings);
    engineRef.current?.applySocketDefs(prev.sockets);
    setUndoCount(undoStackRef.current.length);
    setRedoCount(redoStackRef.current.length);
  }, [sockets, moves, vfxPresets, vfxBindings]);

  const handleRedo = useCallback(() => {
    const next = redoStackRef.current.pop();
    if (!next) return;
    undoStackRef.current.push(structuredClone({ sockets, moves, vfxPresets, vfxBindings }));
    setSockets(next.sockets);
    setMoves(next.moves);
    setVfxPresets(next.vfxPresets);
    setVfxBindings(next.vfxBindings);
    engineRef.current?.applySocketDefs(next.sockets);
    setUndoCount(undoStackRef.current.length);
    setRedoCount(redoStackRef.current.length);
  }, [sockets, moves, vfxPresets, vfxBindings]);

  // Mount Three.js StudioEngine once
  useEffect(() => {
    const mount = canvasMountRef.current;
    if (!mount) return;

    const engine = new StudioEngine(mount, {
      onPlaybackTick: (snap) => {
        setPlayback(snap);
        if (activeTabRef.current === 'animate') {
          setPoseFrame(Math.round(snap.currentTime * 30));
        }
      },
      onSocketDragged: (socketName, pos, rot) => {
        setSockets((prev) =>
          prev.map((s) => (s.name === socketName ? { ...s, position: pos, rotation: rot } : s))
        );
      },
      onPlaytestHud: (snap) => setPlaytestHud(snap),
      onContextLost: (lost) => setContextLost(lost),
      onPoseBoneSelected: (boneName) => {
        setSelectedPoseBone(boneName);
        setPoseTransformMode('rotate');
      },
      onPoseBoneTransformed: (boneName, bakedBones) => {
        if (!autoKeyRef.current || !engineRef.current) return;
        const pose = engineRef.current.poseController.getCurrentPoseSnapshot();
        const targets = bakedBones && bakedBones.length > 0 ? bakedBones : [boneName];
        const f = poseFrameRef.current;
        setAuthoredClip((prev) => {
          animUndoRef.current.push(prev);
          setAnimUndoVersion((v) => v + 1);
          let next = prev;
          for (const bn of targets) {
            const entry = pose[bn];
            if (!entry) continue;
            next = setBoneRotKey(next, bn, f, entry.q);
            if (entry.p && isRootTranslatableBone(bn)) {
              next = setBonePosKey(next, bn, f, entry.p);
            }
          }
          return next;
        });
      },
    });

    engineRef.current = engine;
    const clips = engine.getClips().map((c) => ({ name: normalizeClipName(c.name), duration: c.duration }));
    setAvailableClips(clips);
    setSelectedExportClips(clips.map((c) => c.name));
    setBoneNames(engine.getBoneNames());
    setBoneHierarchy(engine.getBoneHierarchy());
    setAuthoredClip(
      createAuthoredClipFromBindPose('Custom_Slash_1', 60, engine.poseController.getBindPose())
    );
    setSockets(engine.sockets.exportSocketDefs());
    setHasPropWarning(engine.sockets.getHasPropWarning());

    // Restore localStorage draft if available
    const draft = loadDraftFromStorage(engine.getCharacterName());
    if (draft) {
      setSockets(draft.sockets);
      setMoves(draft.moves);
      setVfxPresets(draft.vfxPresets);
      setVfxBindings(draft.vfxBindings);
      engine.applySocketDefs(draft.sockets);
      setStatusNotice('Đã khôi phục bản nháp tự động từ lần làm việc trước.');
    }

    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  // Sync VFX & Combat Moves into StudioEngine whenever state changes
  const activeMove = useMemo(
    () => moves.find((m) => m.id === selectedMoveId) ?? null,
    [moves, selectedMoveId]
  );

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.setVfxData(vfxPresets, vfxBindings);
    engine.setCombatMoves(moves, activeMove);
  }, [vfxPresets, vfxBindings, moves, activeMove]);

  // Autosave JSON draft to localStorage
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || sockets.length === 0) return;
    const timer = window.setTimeout(() => {
      const snap = buildCombatFileSnapshot({
        characterName,
        boneNaming,
        sockets: engine.sockets,
        moves,
        vfxPresets,
        vfxBindings,
        includeMirroredMoves: false,
        selectedClipNames: selectedExportClips,
      });
      saveDraftToStorage(characterName, snap);
    }, 600);
    return () => clearTimeout(timer);
  }, [characterName, boneNaming, sockets, moves, vfxPresets, vfxBindings, selectedExportClips]);

  // Enter/Exit PoseAnimate mode cleanly when switching tabs
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    if (activeTab === 'animate' && !inPlaytest) {
      engine.enterPoseAnimateMode();
      engine.poseController.applyPoseSnapshot(sampleAuthoredClipAtFrame(authoredClip, poseFrame));
    } else {
      setPosePlaying(false);
      setPreviewClipOverride(null);
      engine.exitPoseAnimateMode();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, inPlaytest]);

  // Debounced AnimationClip rebuild when playing in PoseAnimate (avoid resetting on frame tick)
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || activeTab !== 'animate' || !posePlaying) return;
    const clipToPlay = previewClipOverride ?? authoredClip;
    const timer = window.setTimeout(() => {
      const threeClip = buildThreeAnimationClip(clipToPlay);
      engine.setAuthoredPreview(threeClip, true, poseFrameRef.current);
    }, 60);
    return () => clearTimeout(timer);
  }, [authoredClip, previewClipOverride, posePlaying, activeTab]);

  // Update Onion Skin ghost prev/next key poses
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || activeTab !== 'animate' || !onionSkin) {
      engine?.poseController.updateOnionSkinPoses(null, null);
      return;
    }
    const allFrames = new Set<number>();
    for (const ch of Object.values(authoredClip.bones)) {
      ch.rot.forEach((k) => allFrames.add(k.frame));
    }
    const sorted = Array.from(allFrames).sort((a, b) => a - b);
    const prevF = [...sorted].reverse().find((f) => f < poseFrame);
    const nextF = sorted.find((f) => f > poseFrame);
    engine.poseController.updateOnionSkinPoses(
      prevF !== undefined ? sampleAuthoredClipAtFrame(authoredClip, prevF) : null,
      nextF !== undefined ? sampleAuthoredClipAtFrame(authoredClip, nextF) : null
    );
  }, [authoredClip, poseFrame, onionSkin, activeTab]);

  // Global keyboard shortcuts (Ctrl+Z/Y, R/G/Esc, I, Delete, Ctrl+C/V)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (inPlaytest) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
        return;
      }

      if (activeTab === 'animate') {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
          e.preventDefault();
          if (e.shiftKey) {
            const next = animUndoRef.current.redo(authoredClip);
            if (next) {
              setAuthoredClip(next);
              setAnimUndoVersion((v) => v + 1);
              engineRef.current?.poseController.applyPoseSnapshot(
                sampleAuthoredClipAtFrame(next, poseFrame)
              );
            }
          } else {
            const prev = animUndoRef.current.undo(authoredClip);
            if (prev) {
              setAuthoredClip(prev);
              setAnimUndoVersion((v) => v + 1);
              engineRef.current?.poseController.applyPoseSnapshot(
                sampleAuthoredClipAtFrame(prev, poseFrame)
              );
            }
          }
          return;
        }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
          e.preventDefault();
          const next = animUndoRef.current.redo(authoredClip);
          if (next) {
            setAuthoredClip(next);
            setAnimUndoVersion((v) => v + 1);
            engineRef.current?.poseController.applyPoseSnapshot(
              sampleAuthoredClipAtFrame(next, poseFrame)
            );
          }
          return;
        }
        if (e.key.toLowerCase() === 'r') {
          setPoseTransformMode('rotate');
          engineRef.current?.poseController.setTransformMode('rotate');
        } else if (e.key.toLowerCase() === 'g') {
          if (selectedPoseBone && isRootTranslatableBone(selectedPoseBone)) {
            setPoseTransformMode('translate');
            engineRef.current?.poseController.setTransformMode('translate');
          }
        } else if (e.key === 'Escape') {
          setSelectedPoseBone(null);
          engineRef.current?.poseController.selectBone(null);
        } else if (e.key.toLowerCase() === 'i') {
          e.preventDefault();
          handleSetPoseKey();
        } else if (e.key === 'Delete' || e.key === 'Backspace') {
          if (selectedKeys.length > 0) {
            e.preventDefault();
            handleDeleteSelectedAnimKeys();
          }
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && selectedKeys.length > 0) {
          e.preventDefault();
          handleCopyAnimKeys();
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v' && copiedKeys.length > 0) {
          e.preventDefault();
          handlePasteAnimKeys();
        }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  // Handlers
  const handleEquipProp = (propId: PropWeaponId) => {
    recordBeforeMutate();
    setEquippedProp(propId);
    const engine = engineRef.current;
    if (!engine) return;
    engine.setEquippedProp(propId);
    setSockets(engine.sockets.exportSocketDefs());
    setHasPropWarning(engine.sockets.getHasPropWarning());
    setSelectedSocketName(null);
  };

  const handleSelectSocket = (name: string | null) => {
    setSelectedSocketName(name);
    engineRef.current?.selectSocketForGizmo(name, gizmoMode);
  };

  const handleSetGizmoMode = (mode: 'translate' | 'rotate') => {
    setGizmoMode(mode);
    engineRef.current?.selectSocketForGizmo(selectedSocketName, mode);
  };

  const handleRebindSocketBone = (socketName: string, boneName: string) => {
    recordBeforeMutate();
    const engine = engineRef.current;
    if (!engine) return;
    engine.sockets.rebindSocketToBone(socketName, boneName);
    setSockets(engine.sockets.exportSocketDefs());
  };

  const handleUpdateSocketTransform = (
    socketName: string,
    pos: [number, number, number],
    rot: [number, number, number]
  ) => {
    engineRef.current?.sockets.updateSocketTransform(socketName, pos, rot);
    setSockets((prev) =>
      prev.map((s) => (s.name === socketName ? { ...s, position: pos, rotation: rot } : s))
    );
  };

  const handleSelectMove = (moveId: string) => {
    setSelectedMoveId(moveId);
    const move = moves.find((m) => m.id === moveId);
    if (move) {
      engineRef.current?.selectClip(move.animationName);
    }
  };

  const handleAddMove = () => {
    recordBeforeMutate();
    const firstClip = availableClips[0] ?? { name: 'Slash_Light_1', duration: 0.75 };
    const id = `move_${Date.now().toString(36)}`;
    const nextMove: CombatMoveDef = {
      id,
      name: `Đòn mới ${moves.length + 1}`,
      animationName: firstClip.name,
      input: 'light',
      startupEnd: Number((firstClip.duration * 0.2).toFixed(2)),
      activeEnd: Number((firstClip.duration * 0.6).toFixed(2)),
      cancelStart: Number((firstClip.duration * 0.5).toFixed(2)),
      nextComboMoveId: null,
      mirrorOf: null,
      lungeDistance: 0.4,
      hitboxes: [],
    };
    setMoves((prev) => [...prev, nextMove]);
    setSelectedMoveId(id);
    engineRef.current?.selectClip(nextMove.animationName);
  };

  const handleDeleteMove = (moveId: string) => {
    recordBeforeMutate();
    const remaining = moves.filter((m) => m.id !== moveId);
    setMoves(remaining);
    setVfxBindings((prev) => prev.filter((b) => b.moveId !== moveId));
    if (selectedMoveId === moveId && remaining[0]) {
      setSelectedMoveId(remaining[0].id);
      engineRef.current?.selectClip(remaining[0].animationName);
    }
  };

  const handleUpdateMove = (updated: CombatMoveDef) => {
    setMoves((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
    if (updated.id === selectedMoveId && updated.animationName !== playback.clipName) {
      engineRef.current?.selectClip(updated.animationName);
    }
  };

  const handleAddHitbox = (moveId: string) => {
    recordBeforeMutate();
    const move = moves.find((m) => m.id === moveId);
    if (!move) return;
    const hb: CombatHitboxDef = {
      id: `hb_${Date.now().toString(36)}`,
      socket: 'socket_weapon_tip',
      bone: 'hand_r',
      boneExport: boneNaming === 'mixamo' ? 'mixamorigRightHand' : 'hand_r',
      shape: 'capsule',
      offset: [0, 0, -0.2],
      radius: 0.25,
      length: 0.8,
      startTime: move.startupEnd,
      endTime: move.activeEnd,
      damage: 25,
      knockback: 2,
      hitStopMs: 60,
    };
    setMoves((prev) =>
      prev.map((m) => (m.id === moveId ? { ...m, hitboxes: [...m.hitboxes, hb] } : m))
    );
  };

  const handleUpdateHitbox = (moveId: string, hb: CombatHitboxDef) => {
    setMoves((prev) =>
      prev.map((m) =>
        m.id === moveId
          ? { ...m, hitboxes: m.hitboxes.map((x) => (x.id === hb.id ? hb : x)) }
          : m
      )
    );
  };

  const handleDeleteHitbox = (moveId: string, hbId: string) => {
    recordBeforeMutate();
    setMoves((prev) =>
      prev.map((m) =>
        m.id === moveId ? { ...m, hitboxes: m.hitboxes.filter((x) => x.id !== hbId) } : m
      )
    );
  };

  const handleQuickAttachVfx = () => {
    if (!activeMove) return;
    recordBeforeMutate();
    const preset = vfxPresets.find((p) => p.id === selectedPresetId) ?? vfxPresets[0];
    const id = `bind_${Date.now().toString(36)}`;
    const newBinding: VfxBinding = {
      id,
      presetId: preset.id,
      moveId: activeMove.id,
      trigger: 'timeline',
      time: Number(playback.currentTime.toFixed(3)),
      socket: preset.type === 'weapon_ribbon' ? 'socket_weapon_base' : 'socket_weapon_tip',
      socketTip: preset.type === 'weapon_ribbon' ? 'socket_weapon_tip' : undefined,
      offset: [0, 0, 0],
      rotation: [0, 0, 0],
    };
    setVfxBindings((prev) => [...prev, newBinding]);
    setSelectedBindingId(id);
    setActiveTab('vfx');
  };

  const handleDuplicateBinding = (id: string) => {
    const src = vfxBindings.find((b) => b.id === id);
    if (!src) return;
    recordBeforeMutate();
    const copyId = `bind_${Date.now().toString(36)}`;
    setVfxBindings((prev) => [
      ...prev,
      { ...src, id: copyId, time: Number((src.time + 0.08).toFixed(3)) },
    ]);
    setSelectedBindingId(copyId);
  };

  const handleTogglePlaytest = () => {
    const engine = engineRef.current;
    if (!engine) return;
    if (inPlaytest) {
      engine.exitPlaytest();
      setInPlaytest(false);
    } else {
      setSelectedSocketName(null);
      engine.enterPlaytest();
      setInPlaytest(true);
    }
  };

  const buildAndValidateCurrent = (): { file: CombatFile; validation: ValidationResult } | null => {
    const engine = engineRef.current;
    if (!engine) return null;
    const file = buildCombatFileSnapshot({
      characterName,
      boneNaming,
      sockets: engine.sockets,
      moves,
      vfxPresets,
      vfxBindings,
      includeMirroredMoves,
      selectedClipNames: selectedExportClips,
    });
    const validation = validateForExport(
      file,
      engine.getClips(),
      selectedExportClips,
      includeMirroredMoves
    );
    setExportValidation(validation);
    return { file, validation };
  };

  const handleExportGlb = async () => {
    const engine = engineRef.current;
    if (!engine || exportFormat === 'fbx') return;
    const res = buildAndValidateCurrent();
    if (!res || !res.validation.valid) return;

    try {
      const blob = await exportCharacterGlb(engine.getCharacterRoot(), engine.getClips(), {
        characterName,
        skeletonOnly,
        boneNaming,
        includeMirroredMoves,
        selectedClipNames: selectedExportClips,
      });
      triggerDownload(blob, `${characterName || 'character'}.glb`);
      setStatusNotice(`Đã xuất ${characterName || 'character'}.glb kèm đầy đủ socket_*.`);
    } catch (err) {
      setExportValidation({
        valid: false,
        errors: [
          {
            severity: 'error',
            code: 'GLB_EXPORT_FAILED',
            message: `Lỗi xuất GLB: ${(err as Error).message}`,
          },
        ],
        warnings: [],
      });
    }
  };

  const handleExportCombatJson = () => {
    if (exportFormat === 'fbx') return;
    const res = buildAndValidateCurrent();
    if (!res || !res.validation.valid) return;
    const json = JSON.stringify(res.file, null, 2);
    triggerDownload(
      new Blob([json], { type: 'application/json' }),
      `${characterName || 'character'}.combat.json`
    );
    setStatusNotice(`Đã xuất ${characterName || 'character'}.combat.json (v1).`);
  };

  const handleExportStandaloneVfxJs = () => {
    const code = buildStandaloneVfxJsBundle();
    triggerDownload(new Blob([code], { type: 'application/javascript' }), 'VfxSystem.js');
    setStatusNotice('Đã tải xuống VfxSystem.js độc lập.');
  };

  const handleImportCombatJson = async (file: File) => {
    const engine = engineRef.current;
    if (!engine) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const durations: Record<string, number> = {};
      for (const c of engine.getClips()) {
        durations[normalizeClipName(c.name)] = c.duration;
      }
      const res = validateCombatFile(
        parsed,
        durations,
        engine.sockets.exportSocketDefs().map((s) => s.name)
      );
      if (!res.valid) {
        setImportReport({
          errors: res.errors.map((e) => e.message),
          warnings: res.warnings.map((w) => w.message),
        });
        return;
      }

      const imported = parsed as CombatFile;
      recordBeforeMutate();
      setSockets(imported.sockets);
      setMoves(imported.moves);
      setVfxPresets(imported.vfxPresets);
      setVfxBindings(imported.vfxBindings);
      engine.applySocketDefs(imported.sockets);
      if (imported.moves[0]) {
        setSelectedMoveId(imported.moves[0].id);
        engine.selectClip(imported.moves[0].animationName);
      }
      setImportReport({
        errors: [],
        warnings: res.warnings.map((w) => w.message),
      });
      setStatusNotice(`Đã nhập thành công ${file.name}.`);
    } catch (err) {
      setImportReport({
        errors: [`Không thể đọc JSON: ${(err as Error).message}`],
        warnings: [],
      });
    }
  };

  const handleImportGlb = async (file: File) => {
    const engine = engineRef.current;
    if (!engine) return;
    try {
      const info = await engine.importGlbFile(file);
      const clips = info.clips.map((c) => ({
        name: normalizeClipName(c.name),
        duration: c.duration,
      }));
      setCharacterName(info.characterName);
      setAvailableClips(clips);
      setSelectedExportClips(clips.map((c) => c.name));
      setBoneNames(info.boneNames);
      setSockets(engine.sockets.exportSocketDefs());
      setStatusNotice(
        info.detectedSockets.length > 0
          ? `Đã nạp ${file.name} và phát hiện ${info.detectedSockets.length} socket_* có sẵn. Bạn có thể nạp thêm .combat.json tương ứng.`
          : `Đã nạp ${file.name} và tự động khởi tạo socket cho skeleton mới.`
      );
    } catch (err) {
      setImportReport({
        errors: [`Lỗi nạp mô hình GLB: ${(err as Error).message}`],
        warnings: [],
      });
    }
  };

  // === PHASE R HANDLERS ===
  const handleStageRawModel = async (file: File | 'sample') => {
    const engine = engineRef.current;
    if (!engine) return;
    setRigError(null);
    setRigSummary(null);
    setWizardAwaitingConfirm(false);
    try {
      const report = await engine.stageModelForAutoRig(file);
      setRigAnalysis(report);
      setRigStep('LoadModel');
    } catch (err) {
      engine.cancelStagedAutoRig();
      setRigError(`Không thể đọc mô hình: ${(err as Error).message}`);
    }
  };

  const finalizeAutoRig = () => {
    const engine = engineRef.current;
    if (!engine) return;
    try {
      setRigStep('WeightSkin');
      const res = engine.executeAutoRig(rigSkeletonType);
      setRigStep('BindPose');
      setWizardAwaitingConfirm(false);
      setRigSummary(res.summary);
      setCharacterName(res.characterName);
      setBoneNames(res.boneNames);
      setBoneHierarchy(engine.getBoneHierarchy());
      const clipInfos = res.clips.map((c) => ({
        name: normalizeClipName(c.name),
        duration: c.duration,
      }));
      setAvailableClips(clipInfos);
      setSelectedExportClips(clipInfos.map((c) => c.name));
      setSockets(engine.sockets.exportSocketDefs());
      setAuthoredClip(
        createAuthoredClipFromBindPose('Custom_Slash_1', 60, engine.poseController.getBindPose())
      );
      animUndoRef.current.clear();
      setStatusNotice(
        `Auto-Rig hoàn tất (${res.summary.boneCount} xương, ${res.summary.skinnedMeshCount} mesh đã skin).`
      );
    } catch (err) {
      engine.cancelStagedAutoRig();
      setRigStep(null);
      setRigError(`Auto-Rig thất bại (đã khôi phục bước trước): ${(err as Error).message}`);
    }
  };

  const handleStartAutoRig = () => {
    if (rigAnalysis && rigAnalysis.blockingIssues.length > 0) return;
    setRigError(null);
    setRigStep('LoadSkeleton');
    if (guidedWizardMode) {
      setRigStep('EditSkeleton');
      setWizardAwaitingConfirm(true);
      return;
    }
    finalizeAutoRig();
  };

  // === PHASE K & K+ HANDLERS ===
  const mutateAuthoredClip = (updater: (prev: AuthoredClip) => AuthoredClip) => {
    setAuthoredClip((prev) => {
      animUndoRef.current.push(prev);
      setAnimUndoVersion((v) => v + 1);
      return updater(prev);
    });
  };

  const handleSetPoseFrame = (frame: number) => {
    const clamped = Math.max(0, Math.min(authoredClip.lengthFrames, frame));
    setPosePlaying(false);
    setPoseFrame(clamped);
    engineRef.current?.setAuthoredPreview(buildThreeAnimationClip(authoredClip), false, clamped);
    engineRef.current?.poseController.applyPoseSnapshot(
      sampleAuthoredClipAtFrame(authoredClip, clamped)
    );
  };

  const handleSetPoseKey = () => {
    const engine = engineRef.current;
    if (!engine) return;
    const pose = engine.poseController.getCurrentPoseSnapshot();
    const targets = selectedPoseBone ? [selectedPoseBone] : Object.keys(pose);
    mutateAuthoredClip((prev) => {
      let next = prev;
      for (const bn of targets) {
        const entry = pose[bn];
        if (!entry) continue;
        next = setBoneRotKey(next, bn, poseFrame, entry.q);
        if (entry.p && isRootTranslatableBone(bn)) {
          next = setBonePosKey(next, bn, poseFrame, entry.p);
        }
      }
      return next;
    });
    setStatusNotice(`Đã đặt keyframe tại Frame ${poseFrame}.`);
  };

  const handleDeleteSelectedAnimKeys = () => {
    if (selectedKeys.length === 0) return;
    mutateAuthoredClip((prev) => deleteKeySelections(prev, selectedKeys));
    setSelectedKeys([]);
  };

  const handleCopyAnimKeys = () => {
    if (selectedKeys.length === 0) return;
    const minF = Math.min(...selectedKeys.map((k) => k.frame));
    const items: typeof copiedKeys = [];
    for (const sel of selectedKeys) {
      const ch = authoredClip.bones[sel.boneName];
      const r = ch?.rot.find((k) => k.frame === sel.frame);
      const p = ch?.pos?.find((k) => k.frame === sel.frame);
      if (r) {
        items.push({
          boneName: sel.boneName,
          relFrame: sel.frame - minF,
          q: [...r.q],
          ...(p ? { v: [...p.v] } : {}),
        });
      }
    }
    setCopiedKeys(items);
  };

  const handlePasteAnimKeys = () => {
    if (copiedKeys.length === 0) return;
    mutateAuthoredClip((prev) => {
      let next = prev;
      for (const item of copiedKeys) {
        const targetF = poseFrame + item.relFrame;
        next = setBoneRotKey(next, item.boneName, targetF, item.q);
        if (item.v) next = setBonePosKey(next, item.boneName, targetF, item.v);
      }
      return next;
    });
  };

  const handleSaveAuthoredClipToLibrary = () => {
    const engine = engineRef.current;
    if (!engine) return;
    const threeClip = buildThreeAnimationClip(authoredClip);
    const updatedList = engine.saveAuthoredClipToLibrary(threeClip);
    setAvailableClips(updatedList);
    setSelectedExportClips((prev) =>
      prev.includes(threeClip.name) ? prev : [...prev, threeClip.name]
    );
    setStatusNotice(
      `Đã lưu "${threeClip.name}" vào thư viện Clip! Có thể chọn trong Moves & Hitboxes hoặc Export GLB.`
    );
  };

  const handleExportAnimJson = () => {
    const engine = engineRef.current;
    const file: AuthoredAnimFile = {
      version: 1,
      skeletonType: engine?.getSkeletonType() ?? 'human',
      clip: authoredClip,
    };
    const norm = normalizeClipName(authoredClip.name) || 'authored_anim';
    triggerDownload(
      new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' }),
      `${norm}.m2m-anim.json`
    );
    setStatusNotice(`Đã xuất ${norm}.m2m-anim.json.`);
  };

  const handleImportAnimJson = async (file: File) => {
    const engine = engineRef.current;
    if (!engine) return;
    try {
      const parsed = JSON.parse(await file.text());
      const res = validateAndFilterAnimJson(parsed, engine.getBoneNames());
      if (!res.valid || !res.file) {
        setAnimReport({ errors: res.errors, warnings: res.warnings });
        return;
      }
      mutateAuthoredClip(() => res.file!.clip);
      setPoseFrame(0);
      engine.poseController.applyPoseSnapshot(sampleAuthoredClipAtFrame(res.file.clip, 0));
      setAnimReport({ errors: [], warnings: res.warnings });
      setStatusNotice(`Đã nhập animation "${res.file.clip.name}".`);
    } catch (err) {
      setAnimReport({
        errors: [`Lỗi đọc JSON: ${(err as Error).message}`],
        warnings: [],
      });
    }
  };

  // === AI ANIMATION STUDIO HANDLERS ===
  const tipSocket = useMemo(
    () => sockets.find((s) => s.name === 'socket_weapon_tip'),
    [sockets]
  );

  const handlePreviewAiClip = (clip: AuthoredClip) => {
    setPreviewClipOverride(clip);
    setPoseFrame(0);
    setPosePlaying(true);
    const engine = engineRef.current;
    if (engine && activeTab === 'animate') {
      engine.setAuthoredPreview(buildThreeAnimationClip(clip), true, 0);
    }
  };

  const handleAcceptAiClip = (clip: AuthoredClip, saveToLibrary = false) => {
    const engine = engineRef.current;
    setPreviewClipOverride(null);
    setPosePlaying(false);
    mutateAuthoredClip(() => clip);
    setPoseFrame(0);
    if (engine) {
      const threeClip = buildThreeAnimationClip(clip);
      engine.setAuthoredPreview(threeClip, false, 0);
      engine.poseController.applyPoseSnapshot(sampleAuthoredClipAtFrame(clip, 0));
      if (saveToLibrary) {
        const updatedList = engine.saveAuthoredClipToLibrary(threeClip);
        setAvailableClips(updatedList);
        setSelectedExportClips((prev) =>
          prev.includes(threeClip.name) ? prev : [...prev, threeClip.name]
        );
      }
    }
    setPoseRightTab('manual');
    setStatusNotice(
      saveToLibrary
        ? `Đã chấp nhận và lưu "${clip.name}" vào thư viện Clip.`
        : `Đã nạp "${clip.name}" vào trình chỉnh sửa keyframe.`
    );
  };

  const handleApplyEditPlanUndoable = (nextClip: AuthoredClip, summary: string) => {
    const engine = engineRef.current;
    setPreviewClipOverride(null);
    setPosePlaying(false);
    mutateAuthoredClip(() => nextClip);
    setPoseFrame(0);
    if (engine) {
      engine.setAuthoredPreview(buildThreeAnimationClip(nextClip), false, 0);
      engine.poseController.applyPoseSnapshot(sampleAuthoredClipAtFrame(nextClip, 0));
    }
    setStatusNotice(summary);
  };

  const handleApplyCombatDraft = (
    draft: CombatAnnotationDraft,
    mode: 'all' | 'move_only' | 'vfx_only'
  ) => {
    if (!draft.found || !draft.moveDraft) return;
    const engine = engineRef.current;
    recordBeforeMutate();

    // Ensure clip exists in library if analyzed from currentAuthoredClip
    if (engine) {
      const targetNorm = normalizeClipName(draft.moveDraft.animationName);
      const existsInLib = engine.getClips().some((c) => normalizeClipName(c.name) === targetNorm);
      if (!existsInLib && normalizeClipName(authoredClip.name) === targetNorm) {
        const threeClip = buildThreeAnimationClip(authoredClip);
        const updatedList = engine.saveAuthoredClipToLibrary(threeClip);
        setAvailableClips(updatedList);
        setSelectedExportClips((prev) =>
          prev.includes(threeClip.name) ? prev : [...prev, threeClip.name]
        );
      }
    }

    const appliedMove = draft.moveDraft;
    if (mode === 'all' || mode === 'move_only') {
      setMoves((prev) => [...prev, appliedMove]);
      setSelectedMoveId(appliedMove.id);
      engine?.selectClip(appliedMove.animationName);
    }
    if (mode === 'all' || mode === 'vfx_only') {
      const targetMoveId =
        mode === 'all' ? appliedMove.id : (activeMove?.id ?? appliedMove.id);
      const stampedBindings = draft.vfxBindingsDraft.map((b, idx) => ({
        ...b,
        id: `${b.id}_${Date.now().toString(36)}_${idx}`,
        moveId: targetMoveId,
      }));
      setVfxBindings((prev) => [...prev, ...stampedBindings]);
    }
    setCombatDraft(null);
    setStatusNotice(
      mode === 'all'
        ? `Đã áp dụng Move "${appliedMove.name}" + ${draft.vfxBindingsDraft.length} VFX.`
        : mode === 'move_only'
          ? `Đã áp dụng Move "${appliedMove.name}".`
          : `Đã áp dụng ${draft.vfxBindingsDraft.length} VFX vào Move hiện tại.`
    );
  };

  const canUndoCurrent =
    activeTab === 'animate' ? animUndoRef.current.canUndo() : undoCount > 0;
  const canRedoCurrent =
    activeTab === 'animate' ? animUndoRef.current.canRedo() : redoCount > 0;

  return (
    <div className="flex flex-col w-screen h-screen bg-[#0d0f13] text-slate-100 overflow-hidden">
      {/* Top Bar Contract: Brand wordmark — Nav Tabs — Primary CTA */}
      <header className="h-12 shrink-0 flex items-center justify-between gap-6 px-4 bg-[#12151c] border-b border-slate-800/90">
        <div className="font-display text-base font-bold tracking-tight text-slate-100 whitespace-nowrap shrink-0">
          BladeForge Combat Studio
        </div>

        <nav className="flex items-center gap-5 text-xs font-medium overflow-x-auto">
          {(
            [
              ['rig', 'Auto-Rig nhanh'],
              ['animate', 'Tạo Animation'],
              ['sockets', 'Sockets & Vũ khí'],
              ['moves', 'Moves & Hitboxes'],
              ['vfx', 'VFX Studio'],
              ['export', 'Xuất / Nhập'],
            ] as const
          ).map(([tabId, label]) => (
            <button
              key={tabId}
              type="button"
              disabled={inPlaytest}
              onClick={() => {
                setActiveTab(tabId);
                setInspectorOpen(true);
              }}
              className={`py-1 whitespace-nowrap shrink-0 border-b-2 transition-colors disabled:opacity-40 ${
                activeTab === tabId
                  ? 'border-amber-500 text-amber-300'
                  : 'border-transparent text-slate-400 hover:text-slate-100'
              }`}
            >
              {label}
            </button>
          ))}
        </nav>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            disabled={!canUndoCurrent || inPlaytest}
            data-undo-version={animUndoVersion}
            onClick={() => {
              if (activeTab === 'animate') {
                const prev = animUndoRef.current.undo(authoredClip);
                if (prev) {
                  setAuthoredClip(prev);
                  setAnimUndoVersion((v) => v + 1);
                  engineRef.current?.poseController.applyPoseSnapshot(
                    sampleAuthoredClipAtFrame(prev, poseFrame)
                  );
                }
              } else {
                handleUndo();
              }
            }}
            title="Hoàn tác (Ctrl+Z)"
            className="p-1.5 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-800 text-slate-300 disabled:opacity-35"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={!canRedoCurrent || inPlaytest}
            onClick={() => {
              if (activeTab === 'animate') {
                const next = animUndoRef.current.redo(authoredClip);
                if (next) {
                  setAuthoredClip(next);
                  setAnimUndoVersion((v) => v + 1);
                  engineRef.current?.poseController.applyPoseSnapshot(
                    sampleAuthoredClipAtFrame(next, poseFrame)
                  );
                }
              } else {
                handleRedo();
              }
            }}
            title="Làm lại (Ctrl+Y)"
            className="p-1.5 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-800 text-slate-300 disabled:opacity-35"
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={handleTogglePlaytest}
            className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded font-semibold text-xs whitespace-nowrap shrink-0 transition-colors ${
              inPlaytest
                ? 'bg-red-500 hover:bg-red-400 text-white'
                : 'bg-amber-500 hover:bg-amber-400 text-slate-950'
            }`}
          >
            <Swords className="w-3.5 h-3.5" />
            {inPlaytest ? 'Thoát Đánh thử' : 'Đánh thử (Playtest)'}
          </button>
        </div>
      </header>

      {/* Main Studio Area */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Center Viewport + Bottom Timeline */}
        <div className="flex-1 flex flex-col min-w-0 min-h-0 relative">
          {/* 3D WebGL Canvas Mount */}
          <div
            ref={canvasMountRef}
            onMouseDown={(e) => {
              if (!inPlaytest) return;
              if (e.button === 0) engineRef.current?.triggerPlaytestInput('light');
              else if (e.button === 2) engineRef.current?.triggerPlaytestInput('heavy');
            }}
            onContextMenu={(e) => {
              if (inPlaytest) e.preventDefault();
            }}
            className="flex-1 w-full h-full relative overflow-hidden"
          />

          {/* WebGL Context Lost Fallback */}
          {contextLost && (
            <div className="absolute inset-0 bg-[#0d0f13] flex items-center justify-center z-30">
              <div className="text-sm text-amber-300">
                Ngữ cảnh WebGL tạm ngưng — đang khôi phục trình kết xuất 3D...
              </div>
            </div>
          )}

          {/* Subtle Top-Left Notice */}
          {statusNotice && !inPlaytest && (
            <div className="absolute top-3 left-3 z-10 flex items-center gap-3 px-3 py-1.5 rounded bg-[#12151c]/95 border border-slate-700/80 text-xs text-slate-200">
              <span>{statusNotice}</span>
              <button
                type="button"
                onClick={() => setStatusNotice(null)}
                className="text-slate-400 hover:text-white"
              >
                ×
              </button>
            </div>
          )}

          {/* Collapse/Expand Inspector Button */}
          {!inPlaytest && activeTab !== 'animate' && (
            <button
              type="button"
              onClick={() => setInspectorOpen((v) => !v)}
              title={inspectorOpen ? 'Thu gọn bảng thuộc tính' : 'Mở bảng thuộc tính'}
              className="absolute top-3 right-3 z-10 p-2 rounded bg-[#12151c] border border-slate-800 text-slate-300 hover:text-white"
            >
              {inspectorOpen ? (
                <PanelRightClose className="w-4 h-4" />
              ) : (
                <PanelRightOpen className="w-4 h-4" />
              )}
            </button>
          )}

          {/* Phase K & K+: Pose & Keyframe Animator Overlay */}
          {!inPlaytest && activeTab === 'animate' && (
            <PoseAnimatorOverlay
              boneHierarchy={boneHierarchy}
              selectedBoneName={selectedPoseBone}
              skeletonType={engineRef.current?.getSkeletonType() ?? 'human'}
              clip={authoredClip}
              currentFrame={poseFrame}
              isPlaying={posePlaying}
              autoKey={autoKey}
              symmetry={symmetry}
              onionSkin={onionSkin}
              transformMode={poseTransformMode}
              ikToggles={ikToggles}
              selectedKeys={selectedKeys}
              hasCopiedPose={copiedPose !== null}
              hasCopiedKeys={copiedKeys.length > 0}
              animReport={animReport}
              onSelectBone={(bn) => {
                setSelectedPoseBone(bn);
                setPoseTransformMode('rotate');
                engineRef.current?.poseController.selectBone(bn, 'rotate');
              }}
              onSetTransformMode={(mode) => {
                setPoseTransformMode(mode);
                engineRef.current?.poseController.setTransformMode(mode);
              }}
              onSetFrame={handleSetPoseFrame}
              onTogglePlay={() => {
                const next = !posePlaying;
                setPosePlaying(next);
                if (!next) {
                  engineRef.current?.setAuthoredPreview(
                    buildThreeAnimationClip(previewClipOverride ?? authoredClip),
                    false,
                    poseFrame
                  );
                }
              }}
              onToggleAutoKey={setAutoKey}
              onToggleSymmetry={(v) => {
                setSymmetry(v);
                engineRef.current?.poseController.setSymmetry(v);
              }}
              onToggleOnionSkin={(v) => {
                setOnionSkin(v);
                engineRef.current?.poseController.setOnionSkin(v);
              }}
              onSetIkToggles={(next) => {
                setIkToggles(next);
                engineRef.current?.poseController.setIkToggles(next);
              }}
              onSetClipName={(name) => mutateAuthoredClip((prev) => ({ ...prev, name }))}
              onSetClipLength={(lengthFrames) =>
                mutateAuthoredClip((prev) => ({ ...prev, lengthFrames }))
              }
              onSetInterpolation={(interpolation: KeyInterpolationMode) =>
                mutateAuthoredClip((prev) => ({ ...prev, interpolation }))
              }
              onInsertEase={() => {
                mutateAuthoredClip((prev) => insertEaseInBetweens(prev, poseFrame));
                setStatusNotice('Đã chèn thêm keyframe trung gian làm mượt (Ease).');
              }}
              onSetKey={handleSetPoseKey}
              onDeleteSelectedKeys={handleDeleteSelectedAnimKeys}
              onCopyKeys={handleCopyAnimKeys}
              onPasteKeys={handlePasteAnimKeys}
              onLoopMatch={() => {
                mutateAuthoredClip((prev) => makeLoopMatch(prev));
                setStatusNotice('Đã sao chép Frame 0 sang Frame cuối để khớp vòng lặp.');
              }}
              onSelectKeys={setSelectedKeys}
              onMoveKeys={(sels, delta) => {
                mutateAuthoredClip((prev) => moveKeySelections(prev, sels, delta));
                setSelectedKeys([]);
              }}
              onDuplicateKeys={(sels, delta) => {
                mutateAuthoredClip((prev) => duplicateKeySelections(prev, sels, delta));
              }}
              onResetBone={() => {
                if (!selectedPoseBone || !engineRef.current) return;
                engineRef.current.poseController.resetSelectedBone(selectedPoseBone);
              }}
              onResetWholePose={() => {
                engineRef.current?.poseController.resetWholePose();
              }}
              onCopyPose={() => {
                if (!engineRef.current) return;
                setCopiedPose(engineRef.current.poseController.getCurrentPoseSnapshot());
                setStatusNotice('Đã sao chép toàn bộ Pose hiện tại.');
              }}
              onPastePose={() => {
                if (!copiedPose || !engineRef.current) return;
                engineRef.current.poseController.applyPoseSnapshot(copiedPose);
              }}
              onMirrorPose={() => {
                engineRef.current?.poseController.mirrorCurrentPose();
              }}
              onSaveToLibrary={handleSaveAuthoredClipToLibrary}
              onExportAnimJson={handleExportAnimJson}
              onImportAnimJson={handleImportAnimJson}
              rightTab={poseRightTab}
              onRightTabChange={(tab) => {
                setPoseRightTab(tab);
                if (tab === 'manual' && previewClipOverride) {
                  setPreviewClipOverride(null);
                  setPosePlaying(false);
                  engineRef.current?.poseController.applyPoseSnapshot(
                    sampleAuthoredClipAtFrame(authoredClip, poseFrame)
                  );
                }
              }}
              aiPanel={
                <AiAnimPanel
                  skeleton={engineRef.current?.getSkeleton() ?? null}
                  skeletonType={engineRef.current?.getSkeletonType() ?? 'human'}
                  bindPose={engineRef.current?.poseController.getBindPose() ?? {}}
                  libraryClips={engineRef.current?.getClips() ?? []}
                  currentAuthoredClip={authoredClip}
                  boneNaming={boneNaming}
                  tipParentBoneName={tipSocket?.bone ?? 'hand_r'}
                  tipLocalOffset={tipSocket?.position ?? [0, 0.85, 0]}
                  onPreviewAuthoredClip={handlePreviewAiClip}
                  onAcceptAuthoredClip={handleAcceptAiClip}
                  onApplyEditPlanUndoable={handleApplyEditPlanUndoable}
                  onUpdateCombatDraft={setCombatDraft}
                  onApplyCombatDraft={handleApplyCombatDraft}
                  onNotify={(msg) => setStatusNotice(msg)}
                />
              }
            />
          )}

          {/* Playtest HUD Overlay (No backdrop-blur over WebGL) */}
          {inPlaytest && (
            <>
              <div className="absolute top-4 left-4 z-10 bg-[#12151c]/95 border border-slate-800 rounded p-3 space-y-2 min-w-[230px]">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-400">Trạng thái</span>
                  <span className="font-mono-tabular font-semibold text-amber-300">
                    {playtestHud.state}
                    {playtestHud.activeMoveName ? ` · ${playtestHud.activeMoveName}` : ''}
                  </span>
                </div>
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-400">Hình nhân (Dummy)</span>
                    <span className="font-mono-tabular text-slate-100">
                      {playtestHud.dummyHp} / {playtestHud.dummyMaxHp}
                    </span>
                  </div>
                  <div className="h-2 rounded bg-slate-800 overflow-hidden">
                    <div
                      style={{
                        width: `${(playtestHud.dummyHp / playtestHud.dummyMaxHp) * 100}%`,
                      }}
                      className="h-full bg-red-500 transition-all duration-150"
                    />
                  </div>
                </div>
                <div className="flex items-center justify-between text-[11px] text-slate-400 font-mono-tabular">
                  <span>Combo: {playtestHud.comboCount} hit</span>
                  <span>Sát thương: {playtestHud.lastDamage}</span>
                </div>
                <button
                  type="button"
                  onClick={() => engineRef.current?.resetPlaytestDummy()}
                  className="w-full flex items-center justify-center gap-1.5 py-1 px-2 rounded bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 border border-slate-700"
                >
                  <RotateCcw className="w-3 h-3" />
                  Đặt lại Dummy
                </button>
              </div>

              <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-10 flex items-center gap-4 px-4 py-2 rounded bg-[#12151c]/95 border border-slate-800 text-xs text-slate-300 whitespace-nowrap">
                <span>WASD: Di chuyển</span>
                <span aria-hidden="true">·</span>
                <span>Chuột trái / J: Đòn nhẹ</span>
                <span aria-hidden="true">·</span>
                <span>Chuột phải / K: Trọng kích</span>
                <span aria-hidden="true">·</span>
                <span>Space: Lướt (Dash)</span>
              </div>
            </>
          )}

          {/* Bottom Timeline Scrubber (Hidden during Playtest & PoseAnimate) */}
          {!inPlaytest && activeTab !== 'animate' && (
            <TimelineBar
              clipName={playback.clipName}
              availableClips={availableClips}
              currentTime={playback.currentTime}
              duration={playback.duration}
              isPlaying={playback.isPlaying}
              playbackSpeed={playbackSpeed}
              activeMove={activeMove}
              vfxBindings={vfxBindings}
              vfxPresets={vfxPresets}
              selectedBindingId={selectedBindingId}
              onSelectClip={(name) => engineRef.current?.selectClip(name)}
              onTogglePlay={() => engineRef.current?.setPlaying(!playback.isPlaying)}
              onSeek={(t) => engineRef.current?.seekTime(t)}
              onSpeedChange={(spd) => {
                setPlaybackSpeed(spd);
                engineRef.current?.setPlaybackSpeed(spd);
              }}
              onSelectBinding={(id) => {
                setSelectedBindingId(id);
                setActiveTab('vfx');
                setInspectorOpen(true);
              }}
              onQuickAttachVfx={handleQuickAttachVfx}
              combatDraft={combatDraft}
              onApplyCombatDraft={(mode) => {
                if (combatDraft) handleApplyCombatDraft(combatDraft, mode);
              }}
              onDismissCombatDraft={() => setCombatDraft(null)}
            />
          )}
        </div>

        {/* Right Inspector Drawer: Phase R Auto-Rig or Combat/VFX/Export */}
        {!inPlaytest && inspectorOpen && activeTab === 'rig' && (
          <AutoRigPanel
            analysis={rigAnalysis}
            skeletonType={rigSkeletonType}
            currentStep={rigStep}
            wizardAwaitingConfirm={wizardAwaitingConfirm}
            guidedWizardMode={guidedWizardMode}
            rigSummary={rigSummary}
            errorMessage={rigError}
            onSelectSkeletonType={setRigSkeletonType}
            onToggleGuidedWizard={setGuidedWizardMode}
            onImportRawModel={(f) => handleStageRawModel(f)}
            onLoadSampleUnrigged={() => handleStageRawModel('sample')}
            onStartAutoRig={handleStartAutoRig}
            onContinueWizard={finalizeAutoRig}
            onCancelStaging={() => {
              engineRef.current?.cancelStagedAutoRig();
              setRigAnalysis(null);
              setRigStep(null);
              setWizardAwaitingConfirm(false);
            }}
            onTestSampleIdle={() => {
              const idle = availableClips.find((c) => /idle/i.test(c.name)) ?? availableClips[0];
              if (idle) {
                engineRef.current?.selectClip(idle.name);
                engineRef.current?.setPlaying(true);
              }
            }}
            onGoToPoseAnimator={() => setActiveTab('animate')}
          />
        )}

        {!inPlaytest && inspectorOpen && activeTab !== 'rig' && activeTab !== 'animate' && (
          <InspectorPanel
            activeTab={activeTab}
            equippedProp={equippedProp}
            hasPropWarning={hasPropWarning}
            sockets={sockets}
            selectedSocketName={selectedSocketName}
            gizmoMode={gizmoMode}
            boneNames={boneNames}
            showSkeleton={showSkeleton}
            showSocketGizmos={showSocketGizmos}
            onEquipProp={handleEquipProp}
            onSelectSocket={handleSelectSocket}
            onSetGizmoMode={handleSetGizmoMode}
            onRebindSocketBone={handleRebindSocketBone}
            onUpdateSocketTransform={handleUpdateSocketTransform}
            onToggleSkeleton={() => {
              const next = !showSkeleton;
              setShowSkeleton(next);
              engineRef.current?.setSkeletonVisible(next);
            }}
            onToggleSocketGizmos={() => {
              const next = !showSocketGizmos;
              setShowSocketGizmos(next);
              engineRef.current?.setSocketGizmosVisible(next);
            }}
            moves={moves}
            selectedMoveId={selectedMoveId}
            availableClips={availableClips}
            onSelectMove={handleSelectMove}
            onAddMove={handleAddMove}
            onDeleteMove={handleDeleteMove}
            onUpdateMove={handleUpdateMove}
            onAddHitbox={handleAddHitbox}
            onUpdateHitbox={handleUpdateHitbox}
            onDeleteHitbox={handleDeleteHitbox}
            vfxPresets={vfxPresets}
            vfxBindings={vfxBindings}
            selectedPresetId={selectedPresetId}
            selectedBindingId={selectedBindingId}
            currentTime={playback.currentTime}
            onSelectPreset={setSelectedPresetId}
            onUpdatePreset={(p) =>
              setVfxPresets((prev) => prev.map((x) => (x.id === p.id ? p : x)))
            }
            onTestFirePreset={(p) => {
              const sock =
                p.type === 'weapon_ribbon'
                  ? 'socket_weapon_base'
                  : p.type === 'aura'
                    ? 'socket_chest'
                    : p.type === 'shockwave_ring'
                      ? 'socket_root'
                      : 'socket_weapon_tip';
              engineRef.current?.vfx.testFire(p, sock, 'socket_weapon_tip');
            }}
            onSelectBinding={setSelectedBindingId}
            onAddBinding={handleQuickAttachVfx}
            onUpdateBinding={(b) =>
              setVfxBindings((prev) => prev.map((x) => (x.id === b.id ? b : x)))
            }
            onDuplicateBinding={handleDuplicateBinding}
            onDeleteBinding={(id) => {
              recordBeforeMutate();
              setVfxBindings((prev) => prev.filter((b) => b.id !== id));
              if (selectedBindingId === id) setSelectedBindingId(null);
            }}
            characterName={characterName}
            boneNaming={boneNaming}
            skeletonOnly={skeletonOnly}
            includeMirroredMoves={includeMirroredMoves}
            selectedExportClips={selectedExportClips}
            exportFormat={exportFormat}
            exportValidation={exportValidation}
            importReport={importReport}
            embedSnippet={EMBED_SNIPPET}
            onSetCharacterName={setCharacterName}
            onSetBoneNaming={setBoneNaming}
            onSetSkeletonOnly={setSkeletonOnly}
            onSetIncludeMirroredMoves={setIncludeMirroredMoves}
            onToggleExportClip={(name) =>
              setSelectedExportClips((prev) =>
                prev.includes(name) ? prev.filter((x) => x !== name) : [...prev, name]
              )
            }
            onSetExportFormat={setExportFormat}
            onExportGlb={handleExportGlb}
            onExportCombatJson={handleExportCombatJson}
            onExportStandaloneVfxJs={handleExportStandaloneVfxJs}
            onImportCombatJson={handleImportCombatJson}
            onImportGlb={handleImportGlb}
          />
        )}
      </div>
    </div>
  );
}

export default App;
