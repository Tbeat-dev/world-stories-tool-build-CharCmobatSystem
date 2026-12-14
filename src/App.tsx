import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckSquare,
  FileDown,
  PanelRightClose,
  PanelRightOpen,
  Redo2,
  RotateCcw,
  Swords,
  Undo2,
} from 'lucide-react';
import { StudioEngine, type PlaybackSnapshot } from './combat/StudioEngine';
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
import type { AnimSkill } from './animation/skills/types';
import { SkillRegistry } from './animation/skills/SkillRegistry';
import { STARTER_SKILLS } from './animation/skills/starterSkills';
import type {
  CombatFile,
  CombatHitboxDef,
  CombatMoveDef,
  PropWeaponId,
  ValidationResult,
} from './combat/types';
import type { PlaytestHudSnapshot } from './combat/PlaytestController';
import { TimelineBar } from './combat-ui/TimelineBar';
import { AutoRigPanel } from './combat-ui/AutoRigPanel';
import { PoseAnimatorOverlay } from './combat-ui/PoseAnimatorOverlay';
import type {
  ModelAnalysisReport,
  RigProcessStep,
  RigQualitySummary,
  SkeletonType,
} from './rigging/AutoRigWorkflow';
import { DEFAULT_RIG_EXTRAS, type RigExtras, type RigTemplateId } from './rigging/RigTemplates';
import type { Phase1PipelineState } from './pipeline/Phase1PipelineSection';
import type { Phase2PipelineState } from './pipeline/Phase2RigSection';
import type { Phase3_5PipelineState } from './pipeline/Phase3_5StudioSection';
import {
  loadPipelineProfileCache,
  savePipelineProfileCache,
} from './pipeline/localProfileCache';
import type {
  CapsuleOverrides,
  LandmarkName,
  NormalizeOptions,
  SkinOptions,
  WeightPaintTool,
} from './pipeline/types';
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
import { isClipLooped } from './ai-anim/EditPlan';
import type { CombatAnnotationDraft } from './ai-anim/types';
import type {
  AnimClip,
  PipelineStepId,
  ProjectState,
  ValidationIssueItem,
} from './store/projectTypes';
import {
  applyLegacyCombatFileV1,
  applyRigChangeToProject,
  buildProjectPackageV2,
  buildSampleAnimator,
  combatMovesToProjectMoves,
  createInitialProjectState,
  deleteClipWithResolution,
  deleteSocketWithResolution,
  inspectClipUsage,
  inspectSocketUsage,
  projectMovesToCombatMoves,
  serializeThreeClipTracks,
  socketDefsToSockets,
  socketsToSocketDefs,
  threeClipToAnimClip,
  validateAndImportProjectPackageV2,
} from './store/projectStore';
import {
  computeBoneMapHash,
  getStepGates,
  validateMoveReferences,
  validateProjectAll,
} from './store/projectValidation';
import { PipelineStepperBar } from './components/studio/PipelineStepperBar';
import { ValidationDrawer } from './components/studio/ValidationDrawer';
import { ExportImportModal } from './components/studio/ExportImportModal';
import { AnimationStagePanel } from './components/studio/AnimationStagePanel';
import { AnimatorStagePanel } from './components/studio/AnimatorStagePanel';
import { ItemMoveStagePanel } from './components/studio/ItemMoveStagePanel';
import { GameplayStagePanel } from './components/studio/GameplayStagePanel';

function sanitizeProjectAnimationSkills(raw: unknown): AnimSkill[] {
  const registry = new SkillRegistry(STARTER_SKILLS);
  registry.loadProjectSkills(raw);
  return registry.getProjectSkills();
}

export function App() {
  const canvasMountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<StudioEngine | null>(null);

  // Single Source of Truth: Project Store
  const [project, setProject] = useState<ProjectState>(() => createInitialProjectState());
  const [activeStep, setActiveStep] = useState<PipelineStepId>('character');
  const [animManualComposerOpen, setAnimManualComposerOpen] = useState(false);
  const [step4SubTab, setStep4SubTab] = useState<'sockets' | 'moves' | 'vfx'>('sockets');
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [validationOpen, setValidationOpen] = useState(false);
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [inPlaytest, setInPlaytest] = useState(false);
  const [contextLost, setContextLost] = useState(false);
  const [viewportFps, setViewportFps] = useState(60);

  // Runtime/Engine view metadata
  const [boneNames, setBoneNames] = useState<string[]>([]);
  const [selectedExportClips, setSelectedExportClips] = useState<string[]>([]);
  const [equippedProp, setEquippedProp] = useState<PropWeaponId>('longsword');
  const [hasPropWarning, setHasPropWarning] = useState(false);
  const [socketWarning, setSocketWarning] = useState<string | null>(null);
  const [gizmoMode, setGizmoMode] = useState<'translate' | 'rotate'>('translate');
  const [showSkeleton, setShowSkeleton] = useState(false);
  const [showSocketGizmos, setShowSocketGizmos] = useState(true);

  // Playback State
  const [playback, setPlayback] = useState<PlaybackSnapshot>({
    clipName: 'Slash_Light_1',
    currentTime: 0,
    duration: 0.75,
    isPlaying: true,
  });
  const [playbackSpeed, setPlaybackSpeed] = useState(1);

  // Export & Import State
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

  // Undo / Redo Stacks (max 50) over ProjectState
  const undoStackRef = useRef<ProjectState[]>([]);
  const redoStackRef = useRef<ProjectState[]>([]);
  const [undoCount, setUndoCount] = useState(0);
  const [redoCount, setRedoCount] = useState(0);

  // === PHASE R: AUTO-RIG STATE ===
  const [rigAnalysis, setRigAnalysis] = useState<ModelAnalysisReport | null>(null);
  const [rigSkeletonType, setRigSkeletonType] = useState<SkeletonType>('human');
  const [rigTemplateId, setRigTemplateId] = useState<RigTemplateId>('humanoid');
  const [rigExtras, setRigExtras] = useState<RigExtras>(DEFAULT_RIG_EXTRAS);
  const [rigHeadStiffness, setRigHeadStiffness] = useState(0.92);
  const [rigStep, setRigStep] = useState<RigProcessStep | null>(null);
  const [guidedWizardMode, setGuidedWizardMode] = useState(false);
  const [wizardAwaitingConfirm, setWizardAwaitingConfirm] = useState(false);
  const [rigSummary, setRigSummary] = useState<RigQualitySummary | null>(null);
  const [rigError, setRigError] = useState<string | null>(null);
  const [selectedRigBone, setSelectedRigBone] = useState<string | null>(null);
  const [p1State, setP1State] = useState<Phase1PipelineState>({
    busy: false,
    progressText: null,
    progressRatio: 0,
    cleanResult: null,
    normalizeResult: null,
    capsuleResult: null,
    normalizeOptions: { targetHeightMeters: 1.8, extraRotateYDeg: 0, flipFacing180: false },
    capsuleOverrides: {},
    showFacingArrow: true,
    showCapsule: true,
    showOldBbox: false,
  });
  const [p2State, setP2State] = useState<Phase2PipelineState>({
    busy: false,
    analysisResult: null,
    landmarksResult: null,
    skeletonFitResult: null,
    landmarkOverrides: {},
    armsConfirmed: false,
    editLandmarksEnabled: false,
    mirrorLandmarks: true,
    showLandmarks: true,
    showSkeleton: true,
    selectedLandmark: null,
  });
  const [p35State, setP35State] = useState<Phase3_5PipelineState>({
    busy: false,
    progressText: null,
    wizardActive: false,
    wizardPausedReason: null,
    skinOptions: { hardness: 3, smoothIterations: 3 },
    skinResult: null,
    skinMs: 0,
    qualityReport: null,
    poseThumbnails: {},
    heatmapEnabled: false,
    heatmapBone: 'upper_arm_l',
    weightPaintEnabled: false,
    paintTool: 'add',
    paintBone: 'upper_arm_l',
    paintRadius: 0.14,
    paintStrength: 0.6,
    paintMirrorX: true,
    paintUndoCount: 0,
    paintRedoCount: 0,
    cacheLoadedNote: null,
  });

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

  // Refs for StudioEngine callbacks
  const activeStepRef = useRef<PipelineStepId>(activeStep);
  activeStepRef.current = activeStep;
  const poseFrameRef = useRef(poseFrame);
  poseFrameRef.current = poseFrame;
  const autoKeyRef = useRef(autoKey);
  autoKeyRef.current = autoKey;
  const projectRef = useRef(project);
  projectRef.current = project;

  // Derived Store Views (single source of truth)
  const modelRigValid =
    project.character.status !== 'raw' &&
    project.character.rig !== null &&
    project.character.rig.boneCount > 0 &&
    project.character.rigGrade !== 'Fail';
  const characterName = project.character.name;
  const boneNaming = project.boneNaming;
  const sockets = useMemo(
    () => socketsToSocketDefs(project.character.sockets, project.boneNaming),
    [project.character.sockets, project.boneNaming]
  );
  const characterClips = useMemo(
    () => project.clips.filter((c) => c.characterId === project.character.id),
    [project.clips, project.character.id]
  );
  const availableClips = useMemo(
    () =>
      characterClips.map((c) => ({ name: normalizeClipName(c.name), duration: c.duration })),
    [characterClips]
  );
  const { combatMoves: moves, vfxBindings } = useMemo(
    () =>
      projectMovesToCombatMoves(
        project.moves,
        project.clips,
        project.character.sockets,
        project.boneNaming
      ),
    [project.moves, project.clips, project.character.sockets, project.boneNaming]
  );
  const vfxPresets = project.vfxPresets;
  const animationSkills = project.animationSkills;
  const selectedMoveId = project.selectedMoveId ?? moves[0]?.id ?? '';
  const selectedSocketName = useMemo(() => {
    const found = project.character.sockets.find(
      (s) => s.id === project.selectedSocketId || s.name === project.selectedSocketId
    );
    return found?.name ?? null;
  }, [project.character.sockets, project.selectedSocketId]);
  const [selectedPresetId, setSelectedPresetId] = useState<string>('vfx_kiem_khi_do');
  const [selectedBindingId, setSelectedBindingId] = useState<string | null>('bind_light1_ribbon');

  // Gating & Global Validation
  const gates = useMemo(() => getStepGates(project), [project]);
  const validationIssues = useMemo(() => validateProjectAll(project), [project]);
  const errorCount = useMemo(
    () => validationIssues.filter((i) => i.severity === 'error').length,
    [validationIssues]
  );
  const warningCount = useMemo(
    () => validationIssues.filter((i) => i.severity === 'warning').length,
    [validationIssues]
  );

  const pushUndoSnapshot = useCallback((snap: ProjectState) => {
    undoStackRef.current.push(structuredClone(snap));
    if (undoStackRef.current.length > 50) undoStackRef.current.shift();
    redoStackRef.current = [];
    setUndoCount(undoStackRef.current.length);
    setRedoCount(0);
  }, []);

  const recordBeforeMutate = useCallback(() => {
    pushUndoSnapshot(projectRef.current);
  }, [pushUndoSnapshot]);

  const handleUndo = useCallback(() => {
    const prev = undoStackRef.current.pop();
    if (!prev) return;
    redoStackRef.current.push(structuredClone(projectRef.current));
    setProject(prev);
    engineRef.current?.applySocketDefs(socketsToSocketDefs(prev.character.sockets, prev.boneNaming));
    setUndoCount(undoStackRef.current.length);
    setRedoCount(redoStackRef.current.length);
  }, []);

  const handleRedo = useCallback(() => {
    const next = redoStackRef.current.pop();
    if (!next) return;
    undoStackRef.current.push(structuredClone(projectRef.current));
    setProject(next);
    engineRef.current?.applySocketDefs(socketsToSocketDefs(next.character.sockets, next.boneNaming));
    setUndoCount(undoStackRef.current.length);
    setRedoCount(redoStackRef.current.length);
  }, []);

  // Mount Three.js StudioEngine once
  useEffect(() => {
    const mount = canvasMountRef.current;
    if (!mount) return;

    const engine = new StudioEngine(mount, {
      onPlaybackTick: (snap) => {
        setPlayback(snap);
        if (engineRef.current) {
          setViewportFps(engineRef.current.getFps());
        }
        if (activeStepRef.current === 'animation') {
          setPoseFrame(Math.round(snap.currentTime * 30));
        }
      },
      onSocketDragged: (socketName, pos, rot) => {
        setProject((prev) => ({
          ...prev,
          character: {
            ...prev.character,
            sockets: prev.character.sockets.map((s) =>
              s.name === socketName ? { ...s, offset: pos, rotation: rot } : s
            ),
          },
        }));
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
      onRigBoneSelected: (boneName) => setSelectedRigBone(boneName),
      onRigStructureChanged: () => {
        const activeEngine = engineRef.current;
        if (!activeEngine) return;
        const nextBoneNames = activeEngine.getBoneNames();
        const nextGroups = activeEngine.getRigGroups();
        setBoneHierarchy(activeEngine.getBoneHierarchy());
        setBoneNames(nextBoneNames);
        setProject((prev) => ({
          ...prev,
          character: {
            ...prev.character,
            rig: prev.character.rig
              ? {
                  ...prev.character.rig,
                  boneCount: nextBoneNames.length,
                  boneMapHash: computeBoneMapHash(nextBoneNames),
                  groups: nextGroups,
                }
              : prev.character.rig,
          },
        }));
      },
      onLandmarkSelected: (lmName) => {
        setP2State((prev) => ({ ...prev, selectedLandmark: lmName }));
      },
      onLandmarkChanged: (lmName, pos, mirroredPair) => {
        setP2State((prev) => {
          const nextOverrides = {
            ...prev.landmarkOverrides,
            [lmName]: { pos, userEdited: true },
            ...(mirroredPair ? { [mirroredPair.name]: { pos: mirroredPair.pos, userEdited: true } } : {}),
          };
          const prevLm = prev.landmarksResult?.data;
          const nextLmResult =
            prevLm && prev.landmarksResult
              ? {
                  ...prev.landmarksResult,
                  data: {
                    ...prevLm,
                    points: {
                      ...prevLm.points,
                      [lmName]: { pos, confidence: 1, userEdited: true },
                      ...(mirroredPair
                        ? { [mirroredPair.name]: { pos: mirroredPair.pos, confidence: 1, userEdited: true } }
                        : {}),
                    },
                  },
                }
              : prev.landmarksResult;
          return {
            ...prev,
            landmarkOverrides: nextOverrides,
            landmarksResult: nextLmResult,
          };
        });
      },
      onQualityReportChanged: (report, uCount, rCount) => {
        setP35State((prev) => ({
          ...prev,
          qualityReport: report,
          paintUndoCount: uCount,
          paintRedoCount: rCount,
        }));
        if (report) {
          setProject((prev) => ({
            ...prev,
            character: {
              ...prev.character,
              rigGrade: report.grade,
              status: report.grade === 'Fail' ? 'raw' : 'ready',
            },
          }));
        }
      },
      onWeightPaintHistoryChanged: (uCount, rCount) => {
        setP35State((prev) => ({
          ...prev,
          paintUndoCount: uCount,
          paintRedoCount: rCount,
        }));
      },
    });

    engineRef.current = engine;
    const engineClips = engine.getClips();
    const initialBoneNames = engine.getBoneNames();
    const initialSockets = engine.sockets.exportSocketDefs();
    let initialState = createInitialProjectState({
      characterName: engine.getCharacterName(),
      boneNames: initialBoneNames,
      socketDefs: initialSockets,
      threeClips: engineClips,
      equippedProp: 'longsword',
      rigGroups: engine.getRigGroups(),
    });

    // Restore localStorage legacy v1 draft cleanly if available
    const draft = loadDraftFromStorage(engine.getCharacterName());
    if (draft) {
      initialState = applyLegacyCombatFileV1(initialState, {
        ...draft,
        animationSkills: sanitizeProjectAnimationSkills(draft.animationSkills),
      });
      engine.applySocketDefs(draft.sockets);
      setStatusNotice('Đã khôi phục bản nháp tự động từ lần làm việc trước.');
    }

    setProject(initialState);
    setSelectedExportClips(engineClips.map((c) => normalizeClipName(c.name)));
    setBoneNames(initialBoneNames);
    setBoneHierarchy(engine.getBoneHierarchy());
    setAuthoredClip(
      createAuthoredClipFromBindPose('Custom_Slash_1', 60, engine.poseController.getBindPose())
    );
    setHasPropWarning(engine.sockets.getHasPropWarning());
    setSocketWarning(engine.sockets.getWarningMessage());

    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  // Refresh viewport FPS readout periodically across all modes (including Playtest)
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (engineRef.current) {
        setViewportFps(engineRef.current.getFps());
      }
    }, 250);
    return () => window.clearInterval(timer);
  }, []);

  // Sync VFX & Combat Moves into StudioEngine whenever store changes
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
        animationSkills,
      });
      saveDraftToStorage(characterName, snap);
    }, 600);
    return () => clearTimeout(timer);
  }, [characterName, boneNaming, sockets, moves, vfxPresets, vfxBindings, selectedExportClips, animationSkills]);

  // Enter/Exit PoseAnimate mode cleanly when switching steps or toggling manual composer
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    if (activeStep === 'animation' && animManualComposerOpen && !inPlaytest) {
      engine.enterPoseAnimateMode();
      engine.poseController.applyPoseSnapshot(sampleAuthoredClipAtFrame(authoredClip, poseFrame));
    } else {
      setPosePlaying(false);
      setPreviewClipOverride(null);
      engine.exitPoseAnimateMode();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeStep, animManualComposerOpen, inPlaytest]);

  // Debounced AnimationClip rebuild when playing in PoseAnimate
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || activeStep !== 'animation' || !animManualComposerOpen || !posePlaying) return;
    const clipToPlay = previewClipOverride ?? authoredClip;
    const timer = window.setTimeout(() => {
      const threeClip = buildThreeAnimationClip(clipToPlay);
      engine.setAuthoredPreview(threeClip, true, poseFrameRef.current);
    }, 60);
    return () => clearTimeout(timer);
  }, [authoredClip, previewClipOverride, posePlaying, activeStep, animManualComposerOpen]);

  // Update Onion Skin ghost prev/next key poses
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || activeStep !== 'animation' || !animManualComposerOpen || !onionSkin) {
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
  }, [authoredClip, poseFrame, onionSkin, activeStep]);

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (inPlaytest) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
      ) {
        return;
      }

      if (activeStep === 'animation' && animManualComposerOpen) {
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
        if (activeStep === 'character' && p35State.weightPaintEnabled) {
          if (e.shiftKey) handleRedoWeightPaint();
          else handleUndoWeightPaint();
        } else {
          if (e.shiftKey) handleRedo();
          else handleUndo();
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        if (activeStep === 'character' && p35State.weightPaintEnabled) {
          handleRedoWeightPaint();
        } else {
          handleRedo();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  // Helper to replace project moves/vfxBindings from CombatMoveDef[] / VfxBinding[]
  const syncMovesAndBindingsToStore = useCallback(
    (nextCombatMoves: CombatMoveDef[], nextVfxBindings: typeof vfxBindings) => {
      setProject((prev) => ({
        ...prev,
        moves: combatMovesToProjectMoves(
          nextCombatMoves,
          nextVfxBindings,
          prev.clips,
          prev.character.id,
          prev.animator,
          prev.items[0]?.id
        ),
        vfxBindings: nextVfxBindings,
      }));
    },
    []
  );

  // Socket & Item Handlers
  const handleEquipProp = (propId: PropWeaponId) => {
    if (!modelRigValid) return;
    recordBeforeMutate();
    setEquippedProp(propId);
    const engine = engineRef.current;
    if (!engine) return;
    engine.setEquippedProp(propId);
    const nextSockets = socketDefsToSockets(engine.sockets.exportSocketDefs());
    setProject((prev) => ({
      ...prev,
      character: { ...prev.character, sockets: nextSockets },
    }));
    setHasPropWarning(engine.sockets.getHasPropWarning());
    setSocketWarning(engine.sockets.getWarningMessage());
  };

  const handleSelectSocket = (name: string | null) => {
    setProject((prev) => ({
      ...prev,
      selectedSocketId: name,
    }));
    engineRef.current?.selectSocketForGizmo(name, gizmoMode);
  };

  const handleSetGizmoMode = (mode: 'translate' | 'rotate') => {
    setGizmoMode(mode);
    engineRef.current?.selectSocketForGizmo(selectedSocketName, mode);
  };

  const handleRebindSocketBone = (socketName: string, boneName: string) => {
    if (!modelRigValid) return;
    recordBeforeMutate();
    const engine = engineRef.current;
    if (!engine) return;
    engine.sockets.rebindSocketToBone(socketName, boneName);
    const nextSockets = socketDefsToSockets(engine.sockets.exportSocketDefs());
    setProject((prev) => ({
      ...prev,
      character: { ...prev.character, sockets: nextSockets },
    }));
    setHasPropWarning(engine.sockets.getHasPropWarning());
    setSocketWarning(engine.sockets.getWarningMessage());
  };

  const handleUpdateSocketTransform = (
    socketName: string,
    pos: [number, number, number],
    rot: [number, number, number]
  ) => {
    engineRef.current?.sockets.updateSocketTransform(socketName, pos, rot);
    setProject((prev) => ({
      ...prev,
      character: {
        ...prev.character,
        sockets: prev.character.sockets.map((s) =>
          s.name === socketName ? { ...s, offset: pos, rotation: rot } : s
        ),
      },
    }));
  };

  // Move & Hitbox Handlers
  const handleSelectMove = (moveId: string) => {
    setProject((prev) => ({ ...prev, selectedMoveId: moveId }));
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
    const nextCombatMoves = [...moves, nextMove];
    syncMovesAndBindingsToStore(nextCombatMoves, vfxBindings);
    setProject((prev) => ({ ...prev, selectedMoveId: id }));
    engineRef.current?.selectClip(nextMove.animationName);
  };

  const handleDeleteMove = (moveId: string) => {
    recordBeforeMutate();
    const remaining = moves.filter((m) => m.id !== moveId);
    const nextBindings = vfxBindings.filter((b) => b.moveId !== moveId);
    syncMovesAndBindingsToStore(remaining, nextBindings);
    if (selectedMoveId === moveId && remaining[0]) {
      setProject((prev) => ({ ...prev, selectedMoveId: remaining[0].id }));
      engineRef.current?.selectClip(remaining[0].animationName);
    }
  };

  const handleUpdateMove = (updated: CombatMoveDef) => {
    const nextMoves = moves.map((m) => (m.id === updated.id ? updated : m));
    syncMovesAndBindingsToStore(nextMoves, vfxBindings);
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
    const nextMoves = moves.map((m) =>
      m.id === moveId ? { ...m, hitboxes: [...m.hitboxes, hb] } : m
    );
    syncMovesAndBindingsToStore(nextMoves, vfxBindings);
  };

  const handleUpdateHitbox = (moveId: string, hb: CombatHitboxDef) => {
    const nextMoves = moves.map((m) =>
      m.id === moveId
        ? { ...m, hitboxes: m.hitboxes.map((x) => (x.id === hb.id ? hb : x)) }
        : m
    );
    syncMovesAndBindingsToStore(nextMoves, vfxBindings);
  };

  const handleDeleteHitbox = (moveId: string, hbId: string) => {
    recordBeforeMutate();
    const nextMoves = moves.map((m) =>
      m.id === moveId ? { ...m, hitboxes: m.hitboxes.filter((x) => x.id !== hbId) } : m
    );
    syncMovesAndBindingsToStore(nextMoves, vfxBindings);
  };

  const handleQuickAttachVfx = () => {
    if (!activeMove) return;
    recordBeforeMutate();
    const preset = vfxPresets.find((p) => p.id === selectedPresetId) ?? vfxPresets[0];
    const id = `bind_${Date.now().toString(36)}`;
    const newBinding = {
      id,
      presetId: preset.id,
      moveId: activeMove.id,
      trigger: 'timeline' as const,
      time: Number(playback.currentTime.toFixed(3)),
      socket: preset.type === 'weapon_ribbon' ? 'socket_weapon_base' : 'socket_weapon_tip',
      socketTip: preset.type === 'weapon_ribbon' ? 'socket_weapon_tip' : undefined,
      offset: [0, 0, 0] as [number, number, number],
      rotation: [0, 0, 0] as [number, number, number],
    };
    syncMovesAndBindingsToStore(moves, [...vfxBindings, newBinding]);
    setSelectedBindingId(id);
    setActiveStep('items_moves');
    setStep4SubTab('vfx');
  };

  const handleDuplicateBinding = (id: string) => {
    const src = vfxBindings.find((b) => b.id === id);
    if (!src) return;
    recordBeforeMutate();
    const copyId = `bind_${Date.now().toString(36)}`;
    syncMovesAndBindingsToStore(moves, [
      ...vfxBindings,
      { ...src, id: copyId, time: Number((src.time + 0.08).toFixed(3)) },
    ]);
    setSelectedBindingId(copyId);
  };

  const handleTogglePlaytest = () => {
    const engine = engineRef.current;
    if (!engine || (!inPlaytest && !modelRigValid)) return;
    if (inPlaytest) {
      engine.exitPlaytest();
      setInPlaytest(false);
    } else {
      // Build keyboard -> CombatInputType mapping from project.inputBindings + moves
      const keyMap: Record<string, 'light' | 'heavy' | 'dash'> = {};
      for (const b of project.inputBindings) {
        const linkedMove = project.moves.find((m) => m.triggerParamId === b.paramId);
        if (!linkedMove) continue;
        const normalizedKey = b.key.trim().toUpperCase();
        const code =
          normalizedKey === 'SPACE'
            ? 'Space'
            : normalizedKey.length === 1
              ? `Key${normalizedKey}`
              : b.key;
        keyMap[code] = linkedMove.inputKind;
      }
      engine.setPlaytestKeyInputMap(keyMap);
      setProject((prev) => ({ ...prev, selectedSocketId: null }));
      engine.enterPlaytest();
      setInPlaytest(true);
    }
  };

  const handleExportProjectV2 = () => {
    const pkg = buildProjectPackageV2(project);
    const json = JSON.stringify(pkg, null, 2);
    triggerDownload(
      new Blob([json], { type: 'application/json' }),
      `${project.character.name || 'character'}.v2.combat.json`
    );
    setStatusNotice(`Đã xuất gói đầy đủ schemaVersion 2 (${project.character.name}.v2.combat.json).`);
  };

  const handleImportProjectV2 = async (file: File) => {
    try {
      const parsed = JSON.parse(await file.text());
      const res = validateAndImportProjectPackageV2(parsed);
      if (!res.valid || !res.pkg) {
        setImportReport({ errors: res.errors, warnings: res.warnings });
        setStatusNotice(`Từ chối file lỗi: ${res.errors[0]}`);
        return;
      }
      recordBeforeMutate();
      const pkg = res.pkg;
      setProject((prev) => ({
        ...prev,
        schemaVersion: pkg.schemaVersion,
        character: pkg.character,
        clips: pkg.clips,
        animator: pkg.animator,
        items: pkg.items ?? [],
        moves: pkg.moves,
        inputBindings: pkg.inputBindings ?? [],
        vfxPresets: pkg.vfxPresets ?? prev.vfxPresets,
        vfxBindings: pkg.vfxBindings ?? prev.vfxBindings,
        animationSkills: pkg.animationSkills ?? prev.animationSkills,
        boneNaming: pkg.boneNaming ?? prev.boneNaming,
        selectedClipId: pkg.clips[0]?.id ?? null,
        selectedMoveId: pkg.moves[0]?.id ?? null,
        selectedItemId: pkg.items?.[0]?.id ?? null,
      }));
      engineRef.current?.applySocketDefs(
        socketsToSocketDefs(pkg.character.sockets, pkg.boneNaming ?? 'default')
      );
      if (pkg.character.rig?.groups && engineRef.current) {
        try {
          engineRef.current.setRigGroups(pkg.character.rig.groups);
        } catch {
          // Loaded project groups may belong to a different skeleton mesh until GLB is loaded
        }
      }
      setImportReport({ errors: [], warnings: res.warnings });
      setStatusNotice(`Đã nhập thành công gói v2 (${file.name}).`);
    } catch (err) {
      setImportReport({
        errors: [`Không thể đọc JSON v2: ${(err as Error).message}`],
        warnings: [],
      });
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
      animationSkills,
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
      setProject((prev) =>
        applyLegacyCombatFileV1(prev, {
          ...imported,
          animationSkills: sanitizeProjectAnimationSkills(imported.animationSkills),
        })
      );
      engine.applySocketDefs(imported.sockets);
      if (imported.moves[0]) {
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
      const metrics = engine.getCharacterMetrics();
      const boneHash = info.boneNames.length > 0 ? computeBoneMapHash(info.boneNames) : '';
      const importedSockets = info.rigValid
        ? socketDefsToSockets(engine.sockets.exportSocketDefs())
        : [];
      const newClips: AnimClip[] = info.clips.map((c) =>
        threeClipToAnimClip(c, projectRef.current.character.id, boneHash, 'imported')
      );

      setBoneNames(info.boneNames);
      setBoneHierarchy(engine.getBoneHierarchy());
      setSelectedExportClips(newClips.map((c) => c.name));

      setProject((prev) => ({
        ...prev,
        character: {
          ...prev.character,
          name: info.characterName,
          modelRef: file.name,
          normalize: { scale: metrics.normalizeScale, offset: metrics.normalizeOffset },
          rig: info.rigValid
            ? {
                boneCount: info.boneNames.length,
                boneMapHash: boneHash,
                template: 'imported',
                groups: engine.getRigGroups(),
              }
            : null,
          hitbox: metrics.capsule,
          sockets: importedSockets,
          status: info.rigValid ? 'ready' : 'raw',
          needsCheck: false,
        },
        clips: info.rigValid ? newClips : [],
        animator: info.rigValid
          ? buildSampleAnimator(prev.character.id, newClips)
          : { ...prev.animator, states: [], transitions: [], defaultStateId: '' },
      }));

      setHasPropWarning(engine.sockets.getHasPropWarning());
      setSocketWarning(
        info.rigValid
          ? engine.sockets.getWarningMessage()
          : 'Model chưa có rig. Hãy chạy Auto-Rig hoặc Rig Editor.'
      );
      if (!info.rigValid) {
        setActiveStep('character');
        setInspectorOpen(true);
        setPlayback((prev) => ({ ...prev, isPlaying: false }));
      }
      setStatusNotice(
        info.warning
          ? info.warning
          : info.detectedSockets.length > 0
            ? `Đã nạp ${file.name} và phát hiện ${info.detectedSockets.length} socket_* có sẵn.`
            : `Đã nạp ${file.name} và tự động khởi tạo socket cho skeleton mới.`
      );
    } catch (err) {
      setImportReport({
        errors: [`Lỗi nạp mô hình GLB: ${(err as Error).message}`],
        warnings: [],
      });
    }
  };

  // === PHASE R + P1 HANDLERS ===
  const handleStageRawModel = async (file: File | 'sample' | 'mau_tho') => {
    const engine = engineRef.current;
    if (!engine) return;
    setRigError(null);
    setRigSummary(null);
    setWizardAwaitingConfirm(false);
    setP35State((prev) => ({
      ...prev,
      busy: false,
      progressText: null,
      wizardActive: false,
      wizardPausedReason: null,
      skinResult: null,
      skinMs: 0,
      qualityReport: null,
      poseThumbnails: {},
      heatmapEnabled: false,
      weightPaintEnabled: false,
      paintUndoCount: 0,
      paintRedoCount: 0,
      cacheLoadedNote: null,
    }));
    const nextNormOpts: NormalizeOptions = {
      targetHeightMeters: p1State.normalizeOptions.targetHeightMeters ?? 1.8,
      extraRotateYDeg: 0,
      flipFacing180: false,
      userConfirmedOrientation: false,
    };
    setP1State((prev) => ({
      ...prev,
      busy: true,
      progressText: 'Đang nạp và làm sạch mô hình (S0)...',
      progressRatio: 0.15,
      normalizeOptions: nextNormOpts,
      capsuleOverrides: {},
    }));
    try {
      const res = await engine.stageRawModelWithPipeline(file, nextNormOpts, (p) => {
        setP1State((prev) => ({
          ...prev,
          busy: true,
          progressText: p.message,
          progressRatio: p.progress,
        }));
      });

      if (!res.cleanResult.ok || !res.cleanResult.data || !res.report) {
        setP1State((prev) => ({
          ...prev,
          busy: false,
          progressText: null,
          progressRatio: 1,
          cleanResult: res.cleanResult,
          normalizeResult: res.normalizeResult ?? null,
          capsuleResult: res.capsuleResult ?? null,
        }));
        setRigError(res.cleanResult.errors.join(' ') || 'Không xử lý được mô hình.');
        return;
      }

      // Check JSON-only localStorage cache by inputHash
      const cached = loadPipelineProfileCache(res.cleanResult.data.inputHash);
      let activeNormResult = res.normalizeResult;
      let activeCapResult = res.capsuleResult;
      let appliedNormOpts = nextNormOpts;
      let appliedCapOv: CapsuleOverrides = {};
      if (cached) {
        appliedNormOpts = { ...nextNormOpts, ...cached.normalizeOptions };
        appliedCapOv = cached.capsuleOverrides ?? {};
        const re = await engine.reorientPipelineS1(appliedNormOpts, appliedCapOv);
        if (re.normalizeResult) activeNormResult = re.normalizeResult;
        if (re.capsuleResult) activeCapResult = re.capsuleResult;
        setP35State((prev) => ({
          ...prev,
          skinOptions: {
            hardness: cached.skinOptions.hardness ?? 3,
            smoothIterations: cached.skinOptions.smoothIterations ?? 3,
          },
          cacheLoadedNote: 'Đã nạp cấu hình từ bộ nhớ trình duyệt (JSON).',
        }));
        setStatusNotice('Đã nạp cấu hình từ bộ nhớ trình duyệt (JSON).');
      }

      setP1State((prev) => ({
        ...prev,
        busy: false,
        progressText: null,
        progressRatio: 1,
        cleanResult: res.cleanResult,
        normalizeResult: activeNormResult ?? null,
        capsuleResult: activeCapResult ?? null,
        normalizeOptions: appliedNormOpts,
        capsuleOverrides: appliedCapOv,
      }));

      const cap = activeCapResult?.data?.capsule;
      const analysis = activeCapResult?.data?.analysis;
      if (analysis?.proportion === 'chibi') {
        setRigTemplateId('chibi');
      } else {
        setRigTemplateId('humanoid');
      }

      const metrics = engine.getCharacterMetrics();
      const hitbox = cap
        ? { radius: cap.radius, halfSegment: cap.halfSegment, center: cap.center }
        : metrics.capsule;

      setProject((prev) => ({
        ...prev,
        character: {
          ...prev.character,
          name: res.report!.modelName,
          modelRef:
            file === 'sample'
              ? 'Unrigged_Knight_Mesh.glb'
              : file === 'mau_tho'
                ? 'mau_tho.glb'
                : file.name,
          normalize: { scale: metrics.normalizeScale, offset: metrics.normalizeOffset },
          rig: null,
          rigGrade: undefined,
          hitbox,
          sockets: [],
          status: 'raw',
        },
      }));
      setHasPropWarning(false);
      setSocketWarning('Model chưa có rig. Hãy chạy Auto-Rig hoặc Rig Editor.');
      setSelectedExportClips([]);
      setPlayback((prev) => ({ ...prev, isPlaying: false }));
      setActiveStep('character');
      setInspectorOpen(true);
      setRigAnalysis(res.report);
      setRigStep('LoadModel');

      // Run Phase 2 (S2 Full -> S4 Landmarks -> S5 SkeletonFit) automatically
      if (activeNormResult?.ok && activeCapResult?.ok) {
        const cachedOverrides = cached?.landmarkOverrides ?? {};
        const cachedArms = cached?.armsConfirmed ?? false;
        setP2State((prev) => ({
          ...prev,
          busy: true,
          landmarkOverrides: cachedOverrides,
          armsConfirmed: cachedArms,
          selectedLandmark: null,
        }));
        const p2Res = await engine.runPhase2Pipeline(
          cached
            ? { overrides: cachedOverrides, armsConfirmed: cachedArms, mirrorEnforce: true }
            : { resetEdits: true }
        );
        setP2State((prev) => ({
          ...prev,
          busy: false,
          analysisResult: p2Res.analysisResult,
          landmarksResult: p2Res.landmarksResult ?? null,
          skeletonFitResult: p2Res.skeletonFitResult ?? null,
        }));
        if (p2Res.analysisResult.data?.proportion === 'chibi') {
          setRigTemplateId('chibi');
        }
      }
    } catch (err) {
      engine.cancelStagedAutoRig();
      const hasRig = engine.hasValidRig();
      const restoredSockets = hasRig ? socketDefsToSockets(engine.sockets.exportSocketDefs()) : [];
      setP1State((prev) => ({ ...prev, busy: false, progressText: null, progressRatio: 0 }));
      setP2State((prev) => ({
        ...prev,
        busy: false,
        analysisResult: null,
        landmarksResult: null,
        skeletonFitResult: null,
      }));
      setProject((prev) => ({
        ...prev,
        character: {
          ...prev.character,
          sockets: restoredSockets,
          status: hasRig ? 'ready' : 'raw',
        },
      }));
      setHasPropWarning(engine.sockets.getHasPropWarning());
      setSocketWarning(engine.sockets.getWarningMessage());
      setRigError(`Không thể đọc mô hình: ${(err as Error).message}`);
    }
  };

  const handleUpdatePipelineNormalize = async (patch: Partial<NormalizeOptions>) => {
    const engine = engineRef.current;
    if (!engine) return;
    const nextOpts = { ...p1State.normalizeOptions, ...patch };
    setP1State((prev) => ({
      ...prev,
      busy: true,
      progressText: 'Đang chuẩn hoá lại kích thước & hướng (S1)...',
      progressRatio: 0.4,
      normalizeOptions: nextOpts,
    }));
    try {
      const res = await engine.reorientPipelineS1(nextOpts, p1State.capsuleOverrides);
      const cap = res.capsuleResult?.data?.capsule;
      setP1State((prev) => ({
        ...prev,
        busy: false,
        progressText: null,
        progressRatio: 1,
        normalizeResult: res.normalizeResult ?? prev.normalizeResult,
        capsuleResult: res.capsuleResult ?? prev.capsuleResult,
      }));
      if (cap) {
        setProject((prev) => ({
          ...prev,
          character: {
            ...prev.character,
            hitbox: { radius: cap.radius, halfSegment: cap.halfSegment, center: cap.center },
          },
        }));
      }
      if (res.normalizeResult?.ok && res.capsuleResult?.ok) {
        setP2State((prev) => ({ ...prev, busy: true, landmarkOverrides: {}, armsConfirmed: false }));
        const p2Res = await engine.runPhase2Pipeline({ resetEdits: true });
        setP2State((prev) => ({
          ...prev,
          busy: false,
          analysisResult: p2Res.analysisResult,
          landmarksResult: p2Res.landmarksResult ?? null,
          skeletonFitResult: p2Res.skeletonFitResult ?? null,
        }));
      }
    } catch (err) {
      setP1State((prev) => ({ ...prev, busy: false, progressText: null }));
      setP2State((prev) => ({ ...prev, busy: false }));
      setRigError(`Lỗi chuẩn hoá S1: ${(err as Error).message}`);
    }
  };

  const handleUpdatePipelineCapsule = async (overrides: CapsuleOverrides) => {
    const engine = engineRef.current;
    if (!engine) return;
    setP1State((prev) => ({ ...prev, capsuleOverrides: overrides }));
    try {
      const res = await engine.refitPipelineCapsule(overrides);
      if (res.ok && res.data) {
        const cap = res.data.capsule;
        setP1State((prev) => ({ ...prev, capsuleResult: res }));
        setProject((prev) => ({
          ...prev,
          character: {
            ...prev.character,
            hitbox: { radius: cap.radius, halfSegment: cap.halfSegment, center: cap.center },
          },
        }));
      }
    } catch (err) {
      setRigError(`Lỗi cập nhật capsule: ${(err as Error).message}`);
    }
  };

  const handleRunPhase2Pipeline = async (resetEdits = false) => {
    const engine = engineRef.current;
    if (!engine) return;
    setRigError(null);
    setP2State((prev) => ({
      ...prev,
      busy: true,
      ...(resetEdits ? { landmarkOverrides: {}, armsConfirmed: false, selectedLandmark: null } : {}),
    }));
    try {
      const p2Res = await engine.runPhase2Pipeline(
        resetEdits
          ? { resetEdits: true, mirrorEnforce: p2State.mirrorLandmarks }
          : {
              overrides: p2State.landmarkOverrides,
              armsConfirmed: p2State.armsConfirmed,
              mirrorEnforce: p2State.mirrorLandmarks,
            }
      );
      setP2State((prev) => ({
        ...prev,
        busy: false,
        analysisResult: p2Res.analysisResult,
        landmarksResult: p2Res.landmarksResult ?? null,
        skeletonFitResult: p2Res.skeletonFitResult ?? null,
      }));
    } catch (err) {
      setP2State((prev) => ({ ...prev, busy: false }));
      setRigError(`Lỗi Phase 2: ${(err as Error).message}`);
    }
  };

  const handleRebuildFromLandmarks = async () => {
    const engine = engineRef.current;
    if (!engine) return;
    setRigError(null);
    setP2State((prev) => ({ ...prev, busy: true }));
    try {
      const res = await engine.rebuildSkeletonFromLandmarks(p2State.landmarkOverrides, {
        armsConfirmed: p2State.armsConfirmed,
        mirrorEnforce: p2State.mirrorLandmarks,
      });
      setP2State((prev) => ({
        ...prev,
        busy: false,
        landmarksResult: res.landmarksResult,
        skeletonFitResult: res.skeletonFitResult,
      }));
    } catch (err) {
      setP2State((prev) => ({ ...prev, busy: false }));
      setRigError(`Lỗi dựng lại từ landmark: ${(err as Error).message}`);
    }
  };

  const handleConfirmArmsDown = async () => {
    const engine = engineRef.current;
    if (!engine) return;
    setP2State((prev) => ({ ...prev, busy: true, armsConfirmed: true }));
    try {
      const res = await engine.rebuildSkeletonFromLandmarks(p2State.landmarkOverrides, {
        armsConfirmed: true,
        mirrorEnforce: p2State.mirrorLandmarks,
      });
      setP2State((prev) => ({
        ...prev,
        busy: false,
        armsConfirmed: true,
        landmarksResult: res.landmarksResult,
        skeletonFitResult: res.skeletonFitResult,
      }));
      setStatusNotice('Đã xác nhận các mốc tay (shoulder/elbow/wrist).');
    } catch (err) {
      setP2State((prev) => ({ ...prev, busy: false }));
      setRigError(`Lỗi xác nhận tay: ${(err as Error).message}`);
    }
  };

  const handleEditLandmarkCoord = (name: LandmarkName, pos: [number, number, number]) => {
    const engine = engineRef.current;
    const symX = p2State.landmarksResult?.data?.symmetryPlaneX ?? 0;
    const pairName: LandmarkName | null = name.endsWith('_l')
      ? (`${name.slice(0, -2)}_r` as LandmarkName)
      : name.endsWith('_r')
        ? (`${name.slice(0, -2)}_l` as LandmarkName)
        : null;
    const mirrorPos: [number, number, number] = [Number((2 * symX - pos[0]).toFixed(4)), pos[1], pos[2]];

    const nextOverrides = {
      ...p2State.landmarkOverrides,
      [name]: { pos, userEdited: true },
      ...(p2State.mirrorLandmarks && pairName
        ? { [pairName]: { pos: mirrorPos, userEdited: true } }
        : {}),
    };

    setP2State((prev) => {
      const lmData = prev.landmarksResult?.data;
      return {
        ...prev,
        landmarkOverrides: nextOverrides,
        landmarksResult:
          lmData && prev.landmarksResult
            ? {
                ...prev.landmarksResult,
                data: {
                  ...lmData,
                  points: {
                    ...lmData.points,
                    [name]: { pos, confidence: 1, userEdited: true },
                    ...(p2State.mirrorLandmarks && pairName
                      ? { [pairName]: { pos: mirrorPos, confidence: 1, userEdited: true } }
                      : {}),
                  },
                },
              }
            : prev.landmarksResult,
      };
    });

    if (engine) {
      void engine.rebuildSkeletonFromLandmarks(nextOverrides, {
        armsConfirmed: p2State.armsConfirmed,
        mirrorEnforce: p2State.mirrorLandmarks,
      }).then((res) => {
        setP2State((prev) => ({
          ...prev,
          landmarksResult: res.landmarksResult,
          skeletonFitResult: res.skeletonFitResult,
        }));
      });
    }
  };

  const handleTogglePhase2Options = (patch: {
    editLandmarksEnabled?: boolean;
    mirrorLandmarks?: boolean;
    showLandmarks?: boolean;
    showSkeleton?: boolean;
    selectedLandmark?: LandmarkName | null;
  }) => {
    setP2State((prev) => ({ ...prev, ...patch }));
    engineRef.current?.setPhase2OverlayOptions(patch);
  };

  const handleOpenRigEditorFromPipeline = () => {
    const engine = engineRef.current;
    if (!engine) return;
    try {
      const { boneCount } = engine.openRigEditorFromPipelineSkeleton();
      setRigStep('EditSkeleton');
      setP2State((prev) => ({
        ...prev,
        editLandmarksEnabled: false,
        showSkeleton: false,
      }));
      setStatusNotice(`Đã mở Rig Editor với ${boneCount} xương từ S5 Skeleton Fit.`);
    } catch (err) {
      setRigError(`Không mở được Rig Editor: ${(err as Error).message}`);
    }
  };

  // === PHASE P3-P5 HANDLERS: SKINNING, DOCTOR, WEIGHT PAINT, WIZARD, S8 ===
  const handleRunPhase3Skinning = async (optsOverride?: SkinOptions) => {
    const engine = engineRef.current;
    if (!engine) return;
    const opts: SkinOptions = {
      hardness: optsOverride?.hardness ?? p35State.skinOptions.hardness,
      smoothIterations: optsOverride?.smoothIterations ?? p35State.skinOptions.smoothIterations,
      voxelResolution: optsOverride?.voxelResolution ?? 44,
    };
    setRigError(null);
    setP35State((prev) => ({
      ...prev,
      busy: true,
      progressText: 'Đang chạy Auto Skin (S6) & Quality Doctor (S7)...',
      skinOptions: {
        hardness: opts.hardness ?? 3,
        smoothIterations: opts.smoothIterations ?? 3,
      },
    }));
    try {
      const t0 = performance.now();
      const res = await engine.runPhase3Skinning(opts, (p) => {
        setP35State((prev) => ({
          ...prev,
          busy: true,
          progressText: p.message,
        }));
      });
      const skinMs = performance.now() - t0;

      let thumbs = p35State.poseThumbnails;
      try {
        thumbs = engine.renderPoseThumbnails();
      } catch {
        // Keep empty thumbnails if software WebGL readback is unavailable
      }

      const metrics = engine.getCharacterMetrics();
      const boneHash = computeBoneMapHash(res.boneNames);
      const nextSockets = socketDefsToSockets(engine.sockets.exportSocketDefs());
      const newClips = res.clips.map((c) =>
        threeClipToAnimClip(c, projectRef.current.character.id, boneHash, 'imported')
      );

      setBoneNames(res.boneNames);
      setBoneHierarchy(engine.getBoneHierarchy());
      setSelectedExportClips(newClips.map((c) => c.name));
      setHasPropWarning(engine.sockets.getHasPropWarning());
      setSocketWarning(engine.sockets.getWarningMessage());
      setRigStep('BindPose');
      setRigSummary({
        boneCount: res.boneNames.length,
        skinnedMeshCount: 1,
        softSkinnedMeshCount: 1,
        rigidMeshCount: res.skinResult.rigidPartBindings.length,
        unskinnedMeshNames: [],
        skeletonType: 'human',
        valid: res.qualityReport.grade !== 'Fail',
        dominantVertexCounts: {},
        blockingIssues: res.qualityReport.grade === 'Fail' ? [res.qualityReport.summaryMessage] : [],
        warnings:
          res.qualityReport.grade === 'B' || res.qualityReport.grade === 'C'
            ? [res.qualityReport.summaryMessage]
            : [],
      });

      setProject((prev) => {
        const applied = applyRigChangeToProject(prev, {
          characterName: res.characterName,
          rig: {
            boneCount: res.boneNames.length,
            boneMapHash: boneHash,
            template: p2State.landmarksResult?.data?.proportion ?? 'humanoid',
            groups: engine.getRigGroups(),
          },
          rigGrade: res.qualityReport.grade,
          sockets: nextSockets,
          hitbox: metrics.capsule,
          newClips,
        });
        return {
          ...applied,
          character: {
            ...applied.character,
            rigGrade: res.qualityReport.grade,
            status: res.qualityReport.grade === 'Fail' ? 'raw' : 'ready',
          },
          animator: buildSampleAnimator(applied.character.id, applied.clips),
        };
      });

      setAuthoredClip(
        createAuthoredClipFromBindPose('Custom_Slash_1', 60, engine.poseController.getBindPose())
      );
      animUndoRef.current.clear();

      setP35State((prev) => ({
        ...prev,
        busy: false,
        progressText: null,
        wizardActive: false,
        wizardPausedReason: null,
        skinResult: res.skinResult,
        skinMs,
        qualityReport: res.qualityReport,
        poseThumbnails: thumbs,
        paintUndoCount: 0,
        paintRedoCount: 0,
      }));
      setP1State((prev) => ({
        ...prev,
        showCapsule: false,
        showFacingArrow: false,
      }));
      setP2State((prev) => ({
        ...prev,
        editLandmarksEnabled: false,
        showSkeleton: false,
        showLandmarks: false,
      }));

      const arts = engine.getPipelineArtifacts();
      if (arts.normalizedMesh?.inputHash && arts.capsuleFit) {
        savePipelineProfileCache({
          inputHash: arts.normalizedMesh.inputHash,
          modelName: res.characterName,
          normalizeOptions: p1State.normalizeOptions,
          capsuleOverrides: p1State.capsuleOverrides,
          landmarkOverrides: p2State.landmarkOverrides,
          armsConfirmed: p2State.armsConfirmed,
          skinOptions: {
            hardness: opts.hardness ?? 3,
            smoothIterations: opts.smoothIterations ?? 3,
          },
          grade: res.qualityReport.grade,
          profileSummary: {
            characterName: res.characterName,
            heightMeters: arts.normalizedMesh.heightMeters,
            capsule: {
              radius: arts.capsuleFit.radius,
              height: arts.capsuleFit.height,
              offsetY: arts.capsuleFit.offsetY,
              halfSegment: arts.capsuleFit.halfSegment,
              center: [...arts.capsuleFit.center],
              containedRatio: arts.capsuleFit.containedRatio,
              oversizeRatio: arts.capsuleFit.oversizeRatio,
            },
            skin: {
              hardness: res.skinResult.hardnessUsed,
              smoothIterations: res.skinResult.smoothIterationsUsed,
              voxelResolution: Math.max(...res.skinResult.voxelDims),
              vertexCount: res.skinResult.vertexCount,
            },
            grade: res.qualityReport.grade,
          },
        });
      }

      setStatusNotice(
        `S6 Skinning + S7 Quality Doctor hoàn tất: Hạng ${res.qualityReport.grade} (${Math.round(skinMs)}ms).`
      );
    } catch (err) {
      setP35State((prev) => ({ ...prev, busy: false, progressText: null, wizardActive: false }));
      setRigError(`Lỗi S6/S7 Skinning: ${(err as Error).message}`);
    }
  };

  const handleStartOneClickWizard = async () => {
    const engine = engineRef.current;
    if (!engine) return;
    setRigError(null);
    setP35State((prev) => ({ ...prev, wizardActive: true, wizardPausedReason: null }));

    const arts = engine.getPipelineArtifacts();
    if (!arts.normalizedMesh) {
      setRigError('Cần nạp mô hình trước khi chạy Dựng nhân vật.');
      setP35State((prev) => ({ ...prev, wizardActive: false }));
      return;
    }

    if (arts.normalizedMesh.needsOrientationConfirm && !arts.normalizedMesh.orientationConfirmed) {
      setP35State((prev) => ({ ...prev, wizardPausedReason: 'orientation' }));
      setStatusNotice('Wizard tạm dừng tại S1: kiểm tra hướng mặt (+Z) rồi nhấn Xác nhận.');
      return;
    }

    let lm = arts.landmarks;
    let fit = arts.skeletonFit;
    if (!lm || !fit) {
      setP2State((prev) => ({ ...prev, busy: true }));
      const p2Res = await engine.runPhase2Pipeline({
        overrides: p2State.landmarkOverrides,
        armsConfirmed: p2State.armsConfirmed,
        mirrorEnforce: p2State.mirrorLandmarks,
      });
      setP2State((prev) => ({
        ...prev,
        busy: false,
        analysisResult: p2Res.analysisResult,
        landmarksResult: p2Res.landmarksResult ?? null,
        skeletonFitResult: p2Res.skeletonFitResult ?? null,
      }));
      lm = p2Res.landmarksResult?.data ?? null;
      fit = p2Res.skeletonFitResult?.data ?? null;
    }

    if (!lm || !fit) {
      setRigError('Không thể tự động đặt khớp xương (S4/S5).');
      setP35State((prev) => ({ ...prev, wizardActive: false }));
      return;
    }

    if (lm.needsArmsConfirmation && !lm.armsConfirmed) {
      setP35State((prev) => ({ ...prev, wizardPausedReason: 'arms_down' }));
      setStatusNotice('Wizard tạm dừng tại S4: phát hiện arms_down — xác nhận các mốc tay để tiếp tục.');
      return;
    }

    const hasLowConf = Object.values(lm.points).some((pt) => pt.confidence < 0.7 && !pt.userEdited);
    if (hasLowConf && !p2State.armsConfirmed) {
      setP35State((prev) => ({ ...prev, wizardPausedReason: 'low_confidence' }));
      setStatusNotice('Wizard tạm dừng tại S4: có mốc khớp độ tin cậy < 70%.');
      return;
    }

    await handleRunPhase3Skinning(p35State.skinOptions);
  };

  const handleResumeWizardAfterConfirm = async () => {
    const engine = engineRef.current;
    if (!engine) return;
    const reason = p35State.wizardPausedReason;
    if (reason === 'orientation') {
      await handleUpdatePipelineNormalize({ userConfirmedOrientation: true });
      const arts = engine.getPipelineArtifacts();
      if (arts.landmarks?.needsArmsConfirmation && !arts.landmarks.armsConfirmed) {
        setP35State((prev) => ({ ...prev, wizardPausedReason: 'arms_down' }));
        return;
      }
    } else if (reason === 'arms_down' || reason === 'low_confidence') {
      setP2State((prev) => ({ ...prev, busy: true, armsConfirmed: true }));
      const res = await engine.rebuildSkeletonFromLandmarks(p2State.landmarkOverrides, {
        armsConfirmed: true,
        mirrorEnforce: p2State.mirrorLandmarks,
      });
      setP2State((prev) => ({
        ...prev,
        busy: false,
        armsConfirmed: true,
        landmarksResult: res.landmarksResult,
        skeletonFitResult: res.skeletonFitResult,
      }));
    }
    setP35State((prev) => ({ ...prev, wizardPausedReason: null }));
    await handleRunPhase3Skinning(p35State.skinOptions);
  };

  const handleToggleSkinHeatmap = (enabled: boolean, boneName?: string) => {
    const targetBone = boneName ?? p35State.heatmapBone ?? 'upper_arm_l';
    engineRef.current?.applySkinHeatmap(enabled ? targetBone : null);
    setP35State((prev) => ({
      ...prev,
      heatmapEnabled: enabled,
      heatmapBone: targetBone,
    }));
  };

  const handleUpdateWeightPaint = (
    patch: Partial<{
      enabled: boolean;
      tool: WeightPaintTool;
      boneName: string;
      radius: number;
      strength: number;
      mirrorX: boolean;
    }>
  ) => {
    const engine = engineRef.current;
    const nextBone = patch.boneName ?? p35State.paintBone;
    if (patch.enabled === true) {
      handleTogglePhase2Options({ editLandmarksEnabled: false });
      engine?.applySkinHeatmap(nextBone);
    }
    engine?.setWeightPaintOptions(patch);
    setP35State((prev) => ({
      ...prev,
      ...(patch.enabled !== undefined ? { weightPaintEnabled: patch.enabled } : {}),
      ...(patch.tool !== undefined ? { paintTool: patch.tool } : {}),
      ...(patch.boneName !== undefined ? { paintBone: patch.boneName, heatmapBone: patch.boneName } : {}),
      ...(patch.radius !== undefined ? { paintRadius: patch.radius } : {}),
      ...(patch.strength !== undefined ? { paintStrength: patch.strength } : {}),
      ...(patch.mirrorX !== undefined ? { paintMirrorX: patch.mirrorX } : {}),
      ...(patch.enabled === true ? { heatmapEnabled: true, heatmapBone: nextBone } : {}),
    }));
  };

  const handleUndoWeightPaint = () => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.undoWeightPaint();
  };

  const handleRedoWeightPaint = () => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.redoWeightPaint();
  };

  const handleAutoFixDoctor = async () => {
    const doc = p35State.qualityReport;
    if (!doc) return;
    const hasOrientIssue = doc.checks.some((c) => c.id === 'orientation' && c.status !== 'PASS');
    if (hasOrientIssue) {
      await handleUpdatePipelineNormalize({ userConfirmedOrientation: true });
    }
    const nextHardness = Math.min(5, (p35State.skinOptions.hardness ?? 3) + 1);
    const nextSmooth = Math.max(1, (p35State.skinOptions.smoothIterations ?? 3) - 1);
    setP35State((prev) => ({
      ...prev,
      skinOptions: { hardness: nextHardness, smoothIterations: nextSmooth },
    }));
    await handleRunPhase3Skinning({ hardness: nextHardness, smoothIterations: nextSmooth });
  };

  const handleManualFixAction = (
    action: 'auto_reskin' | 'edit_landmarks' | 'confirm_orientation' | 'edit_weights'
  ) => {
    if (action === 'auto_reskin') {
      void handleAutoFixDoctor();
    } else if (action === 'confirm_orientation') {
      void handleUpdatePipelineNormalize({ userConfirmedOrientation: true });
    } else if (action === 'edit_landmarks') {
      handleUpdateWeightPaint({ enabled: false });
      handleTogglePhase2Options({ editLandmarksEnabled: true, showLandmarks: true });
      setStatusNotice('Đã bật chế độ kéo khớp Landmark trên cảnh 3D.');
    } else if (action === 'edit_weights') {
      handleUpdateWeightPaint({ enabled: true });
      setStatusNotice('Đã bật cọ Weight Paint. Kéo chuột trái lên mesh 3D để sửa trọng số.');
    }
  };

  const handleExportS8Package = async (allowFailOverride: boolean) => {
    const engine = engineRef.current;
    if (!engine) return;
    if (p35State.qualityReport?.grade === 'Fail' && !allowFailOverride) {
      setStatusNotice('Rig đang ở Hạng Fail — đánh dấu xác nhận ghi đè để xuất.');
      return;
    }
    try {
      const pkg = await engine.exportS8Package();
      const baseName = (pkg.profile.characterName || 'character').replace(/[^a-zA-Z0-9_-]+/g, '_');
      triggerDownload(new Blob([pkg.glbBuffer], { type: 'model/gltf-binary' }), `${baseName}.glb`);
      triggerDownload(new Blob([pkg.profileJson], { type: 'application/json' }), `${baseName}.profile.json`);
      setStatusNotice(`Đã xuất gói S8: ${baseName}.glb + ${baseName}.profile.json (Hạng ${pkg.profile.grade}).`);
    } catch (err) {
      setRigError(`Lỗi xuất gói S8: ${(err as Error).message}`);
    }
  };

  const handleImportS8Package = async (glbFile: File, profileFile?: File | null) => {
    const engine = engineRef.current;
    if (!engine) return;
    setRigError(null);
    try {
      const res = await engine.importS8Package(glbFile, profileFile);
      const metrics = engine.getCharacterMetrics();
      const boneHash = computeBoneMapHash(res.boneNames);
      const nextSockets = socketDefsToSockets(engine.sockets.exportSocketDefs());
      const newClips = res.clips.map((c) =>
        threeClipToAnimClip(c, projectRef.current.character.id, boneHash, 'imported')
      );
      setBoneNames(res.boneNames);
      setBoneHierarchy(engine.getBoneHierarchy());
      setSelectedExportClips(newClips.map((c) => c.name));
      setHasPropWarning(engine.sockets.getHasPropWarning());
      setSocketWarning(engine.sockets.getWarningMessage());

      setProject((prev) => {
        const applied = applyRigChangeToProject(prev, {
          characterName: res.profile.characterName,
          rig: {
            boneCount: res.boneNames.length,
            boneMapHash: boneHash,
            template: 's8_imported',
            groups: engine.getRigGroups(),
          },
          rigGrade: res.profile.grade,
          sockets: nextSockets,
          hitbox: metrics.capsule,
          newClips,
        });
        return {
          ...applied,
          character: {
            ...applied.character,
            rigGrade: res.profile.grade,
            status: res.profile.grade === 'Fail' ? 'raw' : 'ready',
          },
          animator: buildSampleAnimator(applied.character.id, applied.clips),
        };
      });

      setStatusNotice(
        `Đã nhập gói S8 "${res.profile.characterName}" (${res.boneNames.length} xương, ${res.socketNames.length} sockets, Hạng ${res.profile.grade}).`
      );
    } catch (err) {
      setRigError(`Không thể nhập gói S8: ${(err as Error).message}`);
    }
  };

  const handleRerunPipelineStage = (stage: 'S1' | 'S2' | 'S6') => {
    if (stage === 'S1') void handleUpdatePipelineNormalize({});
    else if (stage === 'S2') void handleRunPhase2Pipeline(false);
    else void handleRunPhase3Skinning(p35State.skinOptions);
  };

  const finalizeAutoRig = (useExistingSkeleton = false) => {
    const engine = engineRef.current;
    if (!engine) return;
    try {
      setRigStep('WeightSkin');
      const res =
        useExistingSkeleton && p1State.cleanResult?.data?.existingSkeletonRoot
          ? engine.useExistingSkeletonFromPipeline()
          : engine.executeAutoRig(rigSkeletonType, useExistingSkeleton, {
              templateId: rigTemplateId,
              extras: rigExtras,
              headStiffness: rigHeadStiffness,
            });
      if (!res.summary.valid) {
        throw new Error(res.summary.blockingIssues?.join(' ') || 'Kiểm tra chất lượng rig thất bại.');
      }
      const metrics = engine.getCharacterMetrics();
      const boneHash = computeBoneMapHash(res.boneNames);
      const nextSockets = socketDefsToSockets(engine.sockets.exportSocketDefs());
      const newClips = res.clips.map((c) =>
        threeClipToAnimClip(c, projectRef.current.character.id, boneHash, 'imported')
      );

      setRigStep('BindPose');
      setWizardAwaitingConfirm(false);
      setRigSummary(res.summary);
      setBoneNames(res.boneNames);
      setBoneHierarchy(engine.getBoneHierarchy());
      setSelectedExportClips(newClips.map((c) => c.name));
      setHasPropWarning(engine.sockets.getHasPropWarning());
      setSocketWarning(engine.sockets.getWarningMessage());

      setProject((prev) =>
        applyRigChangeToProject(prev, {
          characterName: res.characterName,
          rig: {
            boneCount: res.summary.boneCount,
            boneMapHash: boneHash,
            template: useExistingSkeleton ? 'existing' : rigTemplateId,
            groups: engine.getRigGroups(),
          },
          sockets: nextSockets,
          hitbox: metrics.capsule,
          newClips,
        })
      );

      setAuthoredClip(
        createAuthoredClipFromBindPose('Custom_Slash_1', 60, engine.poseController.getBindPose())
      );
      animUndoRef.current.clear();
      setStatusNotice(
        `${useExistingSkeleton ? 'Đã dùng skeleton có sẵn' : 'Auto-Rig hoàn tất'} (${res.summary.boneCount} xương, ${res.summary.skinnedMeshCount} mesh đã skin).`
      );
    } catch (err) {
      engine.cancelStagedAutoRig();
      const hasRig = engine.hasValidRig();
      setRigStep(null);
      setProject((prev) => ({
        ...prev,
        character: {
          ...prev.character,
          status: hasRig ? 'rigged' : 'raw',
        },
      }));
      setHasPropWarning(engine.sockets.getHasPropWarning());
      setSocketWarning(engine.sockets.getWarningMessage());
      setRigError(`Auto-Rig thất bại (đã khôi phục bước trước): ${(err as Error).message}`);
    }
  };

  const handleStartAutoRig = () => {
    if (rigAnalysis && rigAnalysis.blockingIssues.length > 0) return;
    if (rigSkeletonType === 'none') {
      setRigError('Chưa chọn template. Hãy chọn template hoặc dùng skeleton có sẵn.');
      return;
    }
    setRigError(null);
    try {
      engineRef.current?.previewAutoRigSkeleton(rigSkeletonType, {
        templateId: rigSkeletonType === 'human' ? rigTemplateId : undefined,
        extras: rigExtras,
        headStiffness: rigHeadStiffness,
      });
    } catch (error) {
      setRigError(error instanceof Error ? error.message : 'Không dựng được skeleton mẫu.');
      return;
    }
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

  const registerSavedClipInStore = (
    threeClip: import('three').AnimationClip,
    source: 'ai' | 'imported' | 'manual',
    aiMeta?: AnimClip['aiMeta']
  ) => {
    const boneHash = projectRef.current.character.rig?.boneMapHash ?? '';
    const storeClip = threeClipToAnimClip(
      threeClip,
      projectRef.current.character.id,
      boneHash,
      source,
      { aiMeta }
    );
    setProject((prev) => {
      const idx = prev.clips.findIndex(
        (c) => normalizeClipName(c.name) === normalizeClipName(storeClip.name)
      );
      const nextClips =
        idx >= 0
          ? prev.clips.map((c, i) => (i === idx ? { ...storeClip, id: c.id } : c))
          : [...prev.clips, storeClip];
      return { ...prev, clips: nextClips, selectedClipId: storeClip.id };
    });
    setSelectedExportClips((prev) =>
      prev.includes(threeClip.name) ? prev : [...prev, threeClip.name]
    );
  };

  const handleSaveAuthoredClipToLibrary = () => {
    const engine = engineRef.current;
    if (!engine) return;
    const threeClip = buildThreeAnimationClip(authoredClip);
    engine.saveAuthoredClipToLibrary(threeClip);
    registerSavedClipInStore(threeClip, 'manual');
    setStatusNotice(`Đã lưu "${threeClip.name}" vào thư viện Clip!`);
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
    if (engine && activeStep === 'animation') {
      engine.setAuthoredPreview(buildThreeAnimationClip(clip), true, 0);
    }
  };

  const handleAcceptAiClip = (clip: AuthoredClip, saveToLibrary = false, keepAiPanel = false) => {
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
        engine.saveAuthoredClipToLibrary(threeClip);
        registerSavedClipInStore(threeClip, 'ai', {
          prompt: clip.name,
          createdAt: new Date().toISOString(),
          state: 'accepted',
        });
      }
    }
    if (!keepAiPanel) setPoseRightTab('manual');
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

    if (engine) {
      const targetNorm = normalizeClipName(draft.moveDraft.animationName);
      const existsInLib = engine.getClips().some((c) => normalizeClipName(c.name) === targetNorm);
      if (!existsInLib && normalizeClipName(authoredClip.name) === targetNorm) {
        const threeClip = buildThreeAnimationClip(authoredClip);
        engine.saveAuthoredClipToLibrary(threeClip);
        registerSavedClipInStore(threeClip, 'ai');
      }
    }

    const appliedMove = draft.moveDraft;
    let nextCombatMoves = moves;
    let nextBindings = vfxBindings;
    if (mode === 'all' || mode === 'move_only') {
      nextCombatMoves = [...moves, appliedMove];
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
      nextBindings = [...vfxBindings, ...stampedBindings];
    }
    syncMovesAndBindingsToStore(nextCombatMoves, nextBindings);
    if (mode === 'all' || mode === 'move_only') {
      setProject((prev) => ({ ...prev, selectedMoveId: appliedMove.id }));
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

  // === STAGE 2: ANIMATION LIBRARY & AI DRAFTS ===
  const handlePreviewStoreClip = (clip: AnimClip) => {
    const engine = engineRef.current;
    if (!engine) return;
    if (
      clip.aiMeta?.state === 'draft' &&
      clip.tracks &&
      typeof clip.tracks === 'object' &&
      'bones' in (clip.tracks as object)
    ) {
      const threeClip = buildThreeAnimationClip(clip.tracks as AuthoredClip);
      threeClip.name = clip.name;
      engine.saveAuthoredClipToLibrary(threeClip);
      engine.selectClipWithOptions(threeClip.name, { loop: clip.loop, speed: clip.speed });
      engine.setPlaying(true);
      return;
    }
    engine.selectClipWithOptions(clip.name, { loop: clip.loop, speed: clip.speed });
    engine.setPlaying(true);
  };

  const handleRenameStoreClip = (clipId: string, nextNameRaw: string) => {
    const nextName = normalizeClipName(nextNameRaw);
    if (!nextName) return;
    const target = project.clips.find((c) => c.id === clipId);
    if (!target) return;
    if (project.clips.some((c) => c.id !== clipId && normalizeClipName(c.name) === nextName)) {
      setStatusNotice(`Tên clip "${nextName}" đã tồn tại.`);
      return;
    }
    recordBeforeMutate();
    engineRef.current?.renameClipInLibrary(target.name, nextName);
    setProject((prev) => ({
      ...prev,
      clips: prev.clips.map((c) => (c.id === clipId ? { ...c, name: nextName } : c)),
    }));
    setSelectedExportClips((prev) => prev.map((n) => (n === target.name ? nextName : n)));
    setStatusNotice(`Đã đổi tên clip "${target.name}" → "${nextName}".`);
  };

  const handleDuplicateStoreClip = (clipId: string) => {
    const src = project.clips.find((c) => c.id === clipId);
    if (!src) return;
    let suffix = 2;
    let candidate = `${src.name}_copy`;
    while (project.clips.some((c) => normalizeClipName(c.name) === candidate)) {
      candidate = `${src.name}_copy_${suffix++}`;
    }
    recordBeforeMutate();
    engineRef.current?.duplicateClipInLibrary(src.name, candidate);
    const cloned: AnimClip = {
      ...structuredClone(src),
      id: `clip_${candidate}_${Date.now().toString(36)}`,
      name: candidate,
    };
    setProject((prev) => ({
      ...prev,
      clips: [...prev.clips, cloned],
      selectedClipId: cloned.id,
    }));
    setSelectedExportClips((prev) => [...prev, candidate]);
    setStatusNotice(`Đã nhân đôi thành "${candidate}".`);
  };

  const handleTrimStoreClip = (clipId: string, startSec: number, endSec: number) => {
    const target = project.clips.find((c) => c.id === clipId);
    const engine = engineRef.current;
    if (!target || !engine) return;
    const trimmedThree = engine.trimClipInLibrary(target.name, startSec, endSec);
    if (!trimmedThree) return;
    recordBeforeMutate();
    setProject((prev) => ({
      ...prev,
      clips: prev.clips.map((c) =>
        c.id === clipId
          ? {
              ...c,
              duration: Number(trimmedThree.duration.toFixed(4)),
              tracks: serializeThreeClipTracks(trimmedThree),
            }
          : c
      ),
    }));
    engine.selectClipWithOptions(trimmedThree.name, { loop: target.loop, speed: target.speed });
    setStatusNotice(`Đã cắt "${target.name}" còn ${trimmedThree.duration.toFixed(2)}s.`);
  };

  const handleDeleteStoreClipImmediate = (clipId: string) => {
    const target = project.clips.find((c) => c.id === clipId);
    if (!target) return;
    recordBeforeMutate();
    engineRef.current?.deleteClipFromLibrary(target.name);
    setProject((prev) => ({
      ...prev,
      clips: prev.clips.filter((c) => c.id !== clipId),
      selectedClipId:
        prev.selectedClipId === clipId
          ? prev.clips.find((c) => c.id !== clipId)?.id ?? null
          : prev.selectedClipId,
    }));
    setSelectedExportClips((prev) => prev.filter((n) => n !== target.name));
    setStatusNotice(`Đã xóa clip "${target.name}".`);
  };

  const handleDeleteStoreClipSafe = (
    clipId: string,
    resolution: { mode: 'replace'; replacementClipId: string } | { mode: 'detach' }
  ) => {
    const target = project.clips.find((c) => c.id === clipId);
    if (!target) return;
    recordBeforeMutate();
    engineRef.current?.deleteClipFromLibrary(target.name);
    setProject((prev) => deleteClipWithResolution(prev, clipId, resolution));
    setSelectedExportClips((prev) => prev.filter((n) => n !== target.name));
    setStatusNotice(
      resolution.mode === 'replace'
        ? `Đã thay thế và xóa clip "${target.name}".`
        : `Đã xóa "${target.name}" và gỡ khỏi các State/Move liên quan.`
    );
  };

  const handleImportExternalClipFile = async (file: File) => {
    const engine = engineRef.current;
    if (!engine) throw new Error('Engine chưa sẵn sàng.');
    const res = await engine.importExternalClipFile(file);
    const boneHash = projectRef.current.character.rig?.boneMapHash ?? '';
    const charId = projectRef.current.character.id;
    const importedClips: AnimClip[] = res.clips.map((c) =>
      threeClipToAnimClip(c, charId, boneHash, 'imported')
    );

    recordBeforeMutate();
    setProject((prev) => {
      const merged = [...prev.clips];
      for (const ic of importedClips) {
        const idx = merged.findIndex(
          (c) => normalizeClipName(c.name) === normalizeClipName(ic.name)
        );
        if (idx >= 0) merged[idx] = { ...ic, id: merged[idx].id };
        else merged.push(ic);
      }
      return {
        ...prev,
        clips: merged,
        selectedClipId: importedClips[0]?.id ?? prev.selectedClipId,
      };
    });
    setSelectedExportClips((prev) => {
      const next = new Set(prev);
      importedClips.forEach((c) => next.add(c.name));
      return Array.from(next);
    });
    if (importedClips[0]) {
      engine.selectClipWithOptions(importedClips[0].name, {
        loop: importedClips[0].loop,
        speed: importedClips[0].speed,
      });
    }
    setStatusNotice(
      `Đã nhập ${importedClips.length} clip (${res.matchedTracks}/${res.totalTracks} track khớp).`
    );
    return {
      matchedTracks: res.matchedTracks,
      totalTracks: res.totalTracks,
      clipNames: importedClips.map((c) => c.name),
      warnings: res.warnings,
    };
  };

  const handleCreateAiDraft = (authored: AuthoredClip, prompt: string) => {
    const norm = normalizeClipName(authored.name) || `AI_Clip_${Date.now().toString(36)}`;
    const draftId = `draft_${Date.now().toString(36)}`;
    const draftClip: AnimClip = {
      id: draftId,
      name: norm,
      characterId: projectRef.current.character.id,
      boneMapHash: projectRef.current.character.rig?.boneMapHash ?? '',
      source: 'ai',
      aiMeta: {
        prompt,
        createdAt: new Date().toISOString(),
        state: 'draft',
      },
      duration: Number((authored.lengthFrames / 30).toFixed(4)),
      fps: 30,
      loop: isClipLooped(authored),
      speed: 1,
      tags: ['ai', isClipLooped(authored) ? 'loop' : 'action'],
      events: [],
      tracks: authored,
    };
    setProject((prev) => ({
      ...prev,
      aiDrafts: [draftClip, ...prev.aiDrafts],
    }));
  };

  const handleAcceptAiDraft = (draftId: string) => {
    const draft = project.aiDrafts.find((d) => d.id === draftId);
    const engine = engineRef.current;
    if (!draft || !engine) return;
    recordBeforeMutate();
    const authored = draft.tracks as AuthoredClip;
    const threeClip = buildThreeAnimationClip({ ...authored, name: draft.name });
    engine.saveAuthoredClipToLibrary(threeClip);

    const acceptedClip: AnimClip = {
      ...draft,
      id: `clip_${draft.name}_${Date.now().toString(36)}`,
      aiMeta: draft.aiMeta ? { ...draft.aiMeta, state: 'accepted' } : undefined,
      tracks: serializeThreeClipTracks(threeClip),
    };
    setProject((prev) => ({
      ...prev,
      aiDrafts: prev.aiDrafts.filter((d) => d.id !== draftId),
      clips: [...prev.clips.filter((c) => normalizeClipName(c.name) !== acceptedClip.name), acceptedClip],
      selectedClipId: acceptedClip.id,
    }));
    setSelectedExportClips((prev) =>
      prev.includes(acceptedClip.name) ? prev : [...prev, acceptedClip.name]
    );
    engine.selectClipWithOptions(acceptedClip.name, {
      loop: acceptedClip.loop,
      speed: acceptedClip.speed,
    });
    setStatusNotice(`Đã chấp nhận "${acceptedClip.name}" vào Animation Library.`);
  };

  const handleDiscardAiDraft = (draftId: string) => {
    setProject((prev) => ({
      ...prev,
      aiDrafts: prev.aiDrafts.filter((d) => d.id !== draftId),
    }));
    setStatusNotice('Đã bỏ bản nháp AI.');
  };

  // Validation drawer navigation handler
  const handleJumpToIssue = (issue: ValidationIssueItem) => {
    const gate = gates[issue.targetStep];
    if (!gate.unlocked) {
      setStatusNotice(gate.reason ?? 'Cần hoàn thành bước trước đó.');
      return;
    }
    setActiveStep(issue.targetStep);
    setInspectorOpen(true);
    setValidationOpen(false);
    if (issue.targetStep === 'animation' && issue.targetEntityId) {
      setAnimManualComposerOpen(false);
      setProject((prev) => ({ ...prev, selectedClipId: issue.targetEntityId! }));
    }
    if (issue.targetStep === 'items_moves' && issue.targetEntityId) {
      if (issue.targetEntityId.startsWith('move_')) {
        setStep4SubTab('moves');
        setProject((prev) => ({ ...prev, selectedMoveId: issue.targetEntityId! }));
      } else {
        setStep4SubTab('sockets');
      }
    }
  };

  const canUndoCurrent =
    activeStep === 'animation' && animManualComposerOpen
      ? animUndoRef.current.canUndo()
      : undoCount > 0;
  const canRedoCurrent =
    activeStep === 'animation' && animManualComposerOpen
      ? animUndoRef.current.canRedo()
      : redoCount > 0;

  return (
    <div className="flex flex-col w-screen h-screen bg-[#0d0f13] text-slate-100 overflow-hidden">
      {/* Top Bar: Brand — Global Actions (Kiểm tra, Xuất/Nhập, Undo/Redo, Playtest) */}
      <header className="h-11 shrink-0 flex items-center justify-between gap-4 px-4 bg-[#12151c] border-b border-slate-800/90">
        <div className="font-display text-base font-bold tracking-tight text-slate-100 whitespace-nowrap shrink-0">
          BladeForge Combat Studio
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={!canUndoCurrent || inPlaytest}
            data-undo-version={animUndoVersion}
            onClick={() => {
              if (activeStep === 'animation' && animManualComposerOpen) {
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
              if (activeStep === 'animation' && animManualComposerOpen) {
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
            disabled={inPlaytest}
            onClick={() => setValidationOpen((v) => !v)}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded border text-xs font-medium transition-colors ${
              errorCount > 0
                ? 'bg-red-500/15 border-red-500/50 text-red-200 hover:bg-red-500/20'
                : warningCount > 0
                  ? 'bg-amber-500/10 border-amber-500/40 text-amber-200 hover:bg-amber-500/20'
                  : 'bg-[#181c26] border-slate-700 text-emerald-300 hover:bg-slate-800'
            }`}
          >
            <CheckSquare className="w-3.5 h-3.5" />
            <span>Kiểm tra toàn bộ</span>
            {(errorCount > 0 || warningCount > 0) && (
              <span className="font-mono-tabular text-[10px] px-1 rounded bg-black/30">
                {errorCount}L/{warningCount}C
              </span>
            )}
          </button>

          <button
            type="button"
            disabled={inPlaytest}
            onClick={() => setExportModalOpen(true)}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-700 text-xs text-slate-200 font-medium disabled:opacity-40"
          >
            <FileDown className="w-3.5 h-3.5" />
            <span>Xuất / Nhập</span>
          </button>

          <button
            type="button"
            disabled={!modelRigValid && !inPlaytest}
            onClick={handleTogglePlaytest}
            className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded font-semibold text-xs whitespace-nowrap shrink-0 transition-colors ${
              inPlaytest
                ? 'bg-red-500 hover:bg-red-400 text-white'
                : 'bg-amber-500 hover:bg-amber-400 text-slate-950 disabled:opacity-40'
            }`}
          >
            <Swords className="w-3.5 h-3.5" />
            {inPlaytest ? 'Thoát Đánh thử' : 'Đánh thử (Playtest)'}
          </button>
        </div>
      </header>

      {/* 5-Stage Pipeline Bar */}
      {!inPlaytest && (
        <PipelineStepperBar
          activeStep={activeStep}
          gates={gates}
          inPlaytest={inPlaytest}
          onSelectStep={(step) => {
            setActiveStep(step);
            setInspectorOpen(true);
          }}
          onBlockedStepClick={(reason) => setStatusNotice(reason)}
        />
      )}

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

          {/* Subtle Viewport FPS badge */}
          <div className="pointer-events-none absolute bottom-2 right-2 z-10 px-2 py-0.5 rounded bg-black/50 border border-slate-800/80 text-[10px] font-mono-tabular text-slate-400">
            {viewportFps} FPS
          </div>

          {contextLost && (
            <div className="absolute inset-0 bg-[#0d0f13] flex items-center justify-center z-30">
              <div className="text-sm text-amber-300">
                Ngữ cảnh WebGL tạm ngưng — đang khôi phục trình kết xuất 3D...
              </div>
            </div>
          )}

          {statusNotice && !inPlaytest && (
            <div
              className={`absolute ${
                activeStep === 'animation' && animManualComposerOpen
                  ? 'top-12 left-64 z-20'
                  : 'top-3 left-3 z-10'
              } flex items-center gap-3 px-3 py-1.5 rounded bg-[#12151c]/95 border border-slate-700/80 text-xs text-slate-200 max-w-[460px]`}
            >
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

          {(!modelRigValid || (activeStep !== 'character' && !gates[activeStep].unlocked)) && !inPlaytest && (
            <div className="absolute top-14 left-3 z-10 max-w-[420px] flex items-center gap-3 px-3 py-2 rounded bg-amber-950/90 border border-amber-700/70 text-xs text-amber-100">
              <span>
                Chưa có rig hợp lệ — hoàn tất Auto-Rig trước khi mở tab này.
                {project.character.rigGrade === 'Fail' ? ' (Rig hiện đang ở Hạng Fail)' : ''}
              </span>
              <button
                type="button"
                onClick={() => {
                  setActiveStep('character');
                  setInspectorOpen(true);
                }}
                className="shrink-0 px-2 py-1 rounded bg-amber-500 text-slate-950 font-semibold"
              >
                Về Bước 1
              </button>
            </div>
          )}

          {/* Collapse/Expand Inspector Button */}
          {!inPlaytest && !(activeStep === 'animation' && animManualComposerOpen) && (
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

          {/* Step 2: Manual Pose & Keyframe Composer Overlay */}
          {!inPlaytest && activeStep === 'animation' && animManualComposerOpen && (
            <>
              <button
                type="button"
                onClick={() => setAnimManualComposerOpen(false)}
                className="absolute top-3 left-64 z-20 px-3 py-1.5 rounded bg-[#12151c] hover:bg-slate-800 border border-emerald-500/50 text-xs font-semibold text-emerald-200 shadow-lg"
              >
                ← Quay lại Thư viện Animation
              </button>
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
                  rigGroups={project.character.rig?.groups ?? engineRef.current?.getRigGroups() ?? []}
                  bindPose={engineRef.current?.poseController.getBindPose() ?? {}}
                  libraryClips={engineRef.current?.getClips() ?? []}
                  animationSkills={animationSkills}
                  onUpdateAnimationSkills={(skills) =>
                    setProject((prev) => ({ ...prev, animationSkills: skills }))
                  }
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
            </>
          )}

          {/* Playtest HUD Overlay */}
          {inPlaytest && (
            <>
              <div className="absolute top-4 left-4 z-10 bg-[#12151c]/95 border border-slate-800 rounded p-3 space-y-2 min-w-[260px] max-w-[330px]">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-400">State hiện tại</span>
                  <span className="font-mono-tabular font-semibold text-amber-300">
                    {playtestHud.state}
                    {playtestHud.activeMoveName ? ` · ${playtestHud.activeMoveName}` : ''}
                  </span>
                </div>
                <div className="flex items-center justify-between text-[11px] font-mono-tabular">
                  <span className="text-slate-400">Frame: {playtestHud.currentFrame ?? 0}</span>
                  <span className="text-red-300">
                    Hitbox:{' '}
                    {playtestHud.activeHitboxIds && playtestHud.activeHitboxIds.length > 0
                      ? playtestHud.activeHitboxIds.join(', ')
                      : 'Tắt'}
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
                {playtestHud.recentTraceLogs && playtestHud.recentTraceLogs.length > 0 && (
                  <div className="max-h-24 overflow-y-auto bg-[#0b0d12] border border-slate-800 rounded p-1.5 space-y-0.5">
                    {playtestHud.recentTraceLogs.slice(0, 5).map((log, i) => (
                      <div key={i} className="text-[10px] font-mono-tabular text-slate-300 leading-tight">
                        {log}
                      </div>
                    ))}
                  </div>
                )}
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

          {/* Bottom Timeline Scrubber */}
          {!inPlaytest && !(activeStep === 'animation' && animManualComposerOpen) && (
            <TimelineBar
              clipName={playback.clipName}
              availableClips={availableClips}
              currentTime={playback.currentTime}
              duration={playback.duration}
              isPlaying={playback.isPlaying}
              canPlay={modelRigValid}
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
                setActiveStep('items_moves');
                setStep4SubTab('vfx');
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

        {/* Step 1: Character & Auto-Rig Drawer */}
        {!inPlaytest && inspectorOpen && activeStep === 'character' && (
          <AutoRigPanel
            engine={engineRef.current}
            boneHierarchy={boneHierarchy}
            selectedRigBone={selectedRigBone}
            onSelectRigBone={setSelectedRigBone}
            onRigStructureChanged={() => {
              const engine = engineRef.current;
              if (!engine) return;
              const nextBoneNames = engine.getBoneNames();
              const nextGroups = engine.getRigGroups();
              setBoneHierarchy(engine.getBoneHierarchy());
              setBoneNames(nextBoneNames);
              setProject((prev) => ({
                ...prev,
                character: {
                  ...prev.character,
                  rig: prev.character.rig
                    ? {
                        ...prev.character.rig,
                        boneCount: nextBoneNames.length,
                        boneMapHash: computeBoneMapHash(nextBoneNames),
                        groups: nextGroups,
                      }
                    : prev.character.rig,
                },
              }));
            }}
            characterStatus={project.character.status}
            characterHitbox={project.character.hitbox}
            characterNeedsCheck={project.character.needsCheck}
            analysis={rigAnalysis}
            skeletonType={rigSkeletonType}
            rigTemplateId={rigTemplateId}
            rigExtras={rigExtras}
            rigHeadStiffness={rigHeadStiffness}
            currentStep={rigStep}
            wizardAwaitingConfirm={wizardAwaitingConfirm}
            guidedWizardMode={guidedWizardMode}
            rigSummary={rigSummary}
            errorMessage={rigError}
            onSelectSkeletonType={setRigSkeletonType}
            onSelectRigTemplate={setRigTemplateId}
            onSetRigHeadStiffness={setRigHeadStiffness}
            onToggleRigExtra={(group, enabled) =>
              setRigExtras((prev) => ({ ...prev, [group]: enabled }))
            }
            onToggleGuidedWizard={setGuidedWizardMode}
            onImportRawModel={(f) => handleStageRawModel(f)}
            onLoadSampleUnrigged={() => handleStageRawModel('sample')}
            onLoadMauThoRaw={() => handleStageRawModel('mau_tho')}
            p1State={p1State}
            onCancelPipelineWork={() => {
              engineRef.current?.cancelPipelineWork();
              setP1State((prev) => ({ ...prev, busy: false, progressText: 'Đã huỷ.' }));
            }}
            onUpdatePipelineNormalize={(patch) => void handleUpdatePipelineNormalize(patch)}
            onConfirmPipelineOrientation={() =>
              void handleUpdatePipelineNormalize({ userConfirmedOrientation: true })
            }
            onUpdatePipelineCapsule={(ov) => void handleUpdatePipelineCapsule(ov)}
            onRefitPipelineCapsule={() => void handleUpdatePipelineCapsule({})}
            onTogglePipelineOverlay={(patch) => {
              setP1State((prev) => ({ ...prev, ...patch }));
              engineRef.current?.setPipelineOverlayOptions(patch);
            }}
            onRebuildRigInstead={() => {
              setStatusNotice('Đã chọn dựng lại skeleton mới từ mẫu sạch (không dùng rig cũ).');
              handleStartAutoRig();
            }}
            p2State={p2State}
            onRunPhase2={() => void handleRunPhase2Pipeline(false)}
            onRebuildFromLandmarks={() => void handleRebuildFromLandmarks()}
            onResetLandmarks={() => void handleRunPhase2Pipeline(true)}
            onConfirmArmsDown={() => void handleConfirmArmsDown()}
            onSelectLandmark={(name) => handleTogglePhase2Options({ selectedLandmark: name })}
            onEditLandmarkCoord={handleEditLandmarkCoord}
            onTogglePhase2Options={handleTogglePhase2Options}
            onOpenRigEditorFromPipeline={handleOpenRigEditorFromPipeline}
            p35State={p35State}
            onStartOneClickWizard={() => void handleStartOneClickWizard()}
            onResumeWizardAfterConfirm={() => void handleResumeWizardAfterConfirm()}
            onRunPhase3Skinning={(opts) => void handleRunPhase3Skinning(opts)}
            onUpdateSkinOptions={(patch) =>
              setP35State((prev) => ({
                ...prev,
                skinOptions: { ...prev.skinOptions, ...patch },
              }))
            }
            onToggleSkinHeatmap={handleToggleSkinHeatmap}
            onAutoFixDoctor={() => void handleAutoFixDoctor()}
            onManualFixAction={handleManualFixAction}
            onPlayProof3s={() => engineRef.current?.playProofAnimation()}
            onUpdateWeightPaint={handleUpdateWeightPaint}
            onUndoWeightPaint={handleUndoWeightPaint}
            onRedoWeightPaint={handleRedoWeightPaint}
            onExportS8Package={(allow) => void handleExportS8Package(allow)}
            onImportS8Package={(glb, prof) => void handleImportS8Package(glb, prof)}
            onRerunPipelineStage={handleRerunPipelineStage}
            onNotify={(msg) => setStatusNotice(msg)}
            onStartAutoRig={handleStartAutoRig}
            onUseExistingSkeleton={() => finalizeAutoRig(true)}
            onContinueWizard={finalizeAutoRig}
            onCancelStaging={() => {
              const engine = engineRef.current;
              engine?.cancelStagedAutoRig();
              setP1State((prev) => ({
                ...prev,
                busy: false,
                progressText: null,
                cleanResult: null,
                normalizeResult: null,
                capsuleResult: null,
              }));
              setP2State((prev) => ({
                ...prev,
                busy: false,
                analysisResult: null,
                landmarksResult: null,
                skeletonFitResult: null,
                landmarkOverrides: {},
                armsConfirmed: false,
                editLandmarksEnabled: false,
                selectedLandmark: null,
              }));
              setP35State((prev) => ({
                ...prev,
                busy: false,
                progressText: null,
                wizardActive: false,
                wizardPausedReason: null,
                skinResult: null,
                skinMs: 0,
                qualityReport: null,
                poseThumbnails: {},
                heatmapEnabled: false,
                weightPaintEnabled: false,
                paintUndoCount: 0,
                paintRedoCount: 0,
                cacheLoadedNote: null,
              }));
              const hasRig = engine?.hasValidRig() ?? false;
              const restoredSockets = hasRig
                ? socketDefsToSockets(engine!.sockets.exportSocketDefs())
                : [];
              setProject((prev) => ({
                ...prev,
                character: {
                  ...prev.character,
                  sockets: restoredSockets,
                  status: hasRig ? 'ready' : 'raw',
                },
              }));
              setHasPropWarning(engine?.sockets.getHasPropWarning() ?? false);
              setSocketWarning(engine?.sockets.getWarningMessage() ?? null);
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
            onGoToPoseAnimator={() => {
              if (!gates.animation.unlocked) return;
              setActiveStep('animation');
            }}
          />
        )}

        {/* Step 2: Animation Library & 3 Creation Flows */}
        {!inPlaytest && inspectorOpen && activeStep === 'animation' && !animManualComposerOpen && (
          <AnimationStagePanel
            characterId={project.character.id}
            skeleton={engineRef.current?.getSkeleton() ?? null}
            skeletonType={engineRef.current?.getSkeletonType() ?? 'human'}
            bindPose={engineRef.current?.poseController.getBindPose() ?? {}}
            clips={characterClips}
            aiDrafts={project.aiDrafts}
            selectedClipId={project.selectedClipId}
            inspectUsage={(clipId) => inspectClipUsage(project, clipId)}
            onSelectClip={(clipId) => {
              const clip = project.clips.find((c) => c.id === clipId);
              setProject((prev) => ({ ...prev, selectedClipId: clipId }));
              if (clip) handlePreviewStoreClip(clip);
            }}
            onPreviewClip={handlePreviewStoreClip}
            onRenameClip={handleRenameStoreClip}
            onDuplicateClip={handleDuplicateStoreClip}
            onUpdateClipMeta={(clipId, patch) =>
              setProject((prev) => ({
                ...prev,
                clips: prev.clips.map((c) => (c.id === clipId ? { ...c, ...patch } : c)),
              }))
            }
            onTrimClip={handleTrimStoreClip}
            onDeleteClipWithResolution={handleDeleteStoreClipSafe}
            onDeleteClipImmediate={handleDeleteStoreClipImmediate}
            onImportClipFile={handleImportExternalClipFile}
            onCreateAiDraft={handleCreateAiDraft}
            onAcceptAiDraft={handleAcceptAiDraft}
            onDiscardAiDraft={handleDiscardAiDraft}
            onPreviewAuthoredClip={(authored) => {
              const engine = engineRef.current;
              if (!engine) return;
              const threeClip = buildThreeAnimationClip(authored);
              engine.saveAuthoredClipToLibrary(threeClip);
              engine.selectClipWithOptions(threeClip.name, {
                loop: isClipLooped(authored),
                speed: 1,
              });
              engine.setPlaying(true);
            }}
            onOpenManualComposer={() => setAnimManualComposerOpen(true)}
            onNotify={(msg) => setStatusNotice(msg)}
          />
        )}

        {/* Step 3: Unity-Style Animator State Machine */}
        {!inPlaytest && inspectorOpen && activeStep === 'animator' && (
          <AnimatorStagePanel
            engine={engineRef.current}
            character={project.character}
            clips={characterClips}
            animator={project.animator}
            onChangeAnimator={(next) => {
              recordBeforeMutate();
              setProject((prev) => ({ ...prev, animator: next }));
            }}
            onNotify={(msg) => setStatusNotice(msg)}
          />
        )}

        {/* Step 4: Items, Sockets, Moves & Advanced VFX */}
        {!inPlaytest && inspectorOpen && activeStep === 'items_moves' && (
          <ItemMoveStagePanel
            project={project}
            subTab={step4SubTab}
            onChangeSubTab={setStep4SubTab}
            modelRigValid={modelRigValid}
            equippedProp={equippedProp}
            hasPropWarning={hasPropWarning}
            socketWarning={socketWarning}
            socketsDef={sockets}
            selectedSocketName={selectedSocketName}
            gizmoMode={gizmoMode}
            boneNames={boneNames}
            showSkeleton={showSkeleton}
            showSocketGizmos={showSocketGizmos}
            onEquipProp={(propId) => handleEquipProp(propId)}
            onEquipCustomItemGlb={async (file, socketName) => {
              const engine = engineRef.current;
              if (!engine) throw new Error('Engine chưa sẵn sàng.');
              const modelName = await engine.equipCustomItemGlb(file, socketName);
              const nextSockets = socketDefsToSockets(engine.sockets.exportSocketDefs());
              setProject((prev) => ({
                ...prev,
                character: { ...prev.character, sockets: nextSockets },
              }));
              setHasPropWarning(engine.sockets.getHasPropWarning());
              setSocketWarning(engine.sockets.getWarningMessage());
              return modelName;
            }}
            onSelectSocket={handleSelectSocket}
            onSetGizmoMode={handleSetGizmoMode}
            onRebindSocketBone={handleRebindSocketBone}
            onUpdateSocketTransform={handleUpdateSocketTransform}
            onCreateSocket={(name, boneName) => {
              const engine = engineRef.current;
              if (!engine) return;
              if (!engine.sockets.addCustomSocket(name, boneName)) {
                setStatusNotice('Không thể tạo socket (kiểm tra tên hoặc xương).');
                return;
              }
              recordBeforeMutate();
              const nextSockets = socketDefsToSockets(engine.sockets.exportSocketDefs());
              setProject((prev) => ({
                ...prev,
                character: { ...prev.character, sockets: nextSockets },
              }));
            }}
            inspectSocketUsage={(socketId) => inspectSocketUsage(project, socketId)}
            onDeleteSocketImmediate={(socketId) => {
              recordBeforeMutate();
              engineRef.current?.sockets.removeSocket(socketId);
              setProject((prev) => ({
                ...prev,
                character: {
                  ...prev.character,
                  sockets: prev.character.sockets.filter(
                    (s) => s.id !== socketId && s.name !== socketId
                  ),
                },
              }));
            }}
            onDeleteSocketWithResolution={(socketId, resolution) => {
              recordBeforeMutate();
              engineRef.current?.sockets.removeSocket(socketId);
              setProject((prev) => deleteSocketWithResolution(prev, socketId, resolution));
            }}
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
            onUpsertItem={(item) => {
              recordBeforeMutate();
              setProject((prev) => {
                const exists = prev.items.some((i) => i.id === item.id);
                return {
                  ...prev,
                  items: exists
                    ? prev.items.map((i) => (i.id === item.id ? item : i))
                    : [...prev.items, item],
                };
              });
            }}
            onDeleteItem={(itemId) => {
              recordBeforeMutate();
              setProject((prev) => ({
                ...prev,
                items: prev.items.filter((i) => i.id !== itemId),
                selectedItemId: prev.selectedItemId === itemId ? null : prev.selectedItemId,
              }));
            }}
            onSelectItem={(itemId) =>
              setProject((prev) => ({ ...prev, selectedItemId: itemId }))
            }
            onSelectMove={handleSelectMove}
            onSaveMove={(move) => {
              const issues = validateMoveReferences(move, project);
              if (issues.length > 0) {
                return { ok: false, errors: issues.map((i) => i.message) };
              }
              recordBeforeMutate();
              const cleanMove = { ...move, needsCheck: false };
              setProject((prev) => {
                const exists = prev.moves.some((m) => m.id === cleanMove.id);
                return {
                  ...prev,
                  moves: exists
                    ? prev.moves.map((m) => (m.id === cleanMove.id ? cleanMove : m))
                    : [...prev.moves, cleanMove],
                  selectedMoveId: cleanMove.id,
                };
              });
              const clip = project.clips.find((c) => c.id === cleanMove.clipId);
              if (clip) engineRef.current?.selectClip(clip.name);
              return { ok: true, errors: [] };
            }}
            onDeleteMove={handleDeleteMove}
            combatMoves={moves}
            vfxPresets={vfxPresets}
            vfxBindings={vfxBindings}
            selectedPresetId={selectedPresetId}
            selectedBindingId={selectedBindingId}
            currentTime={playback.currentTime}
            onSelectPreset={setSelectedPresetId}
            onUpdatePreset={(p) =>
              setProject((prev) => ({
                ...prev,
                vfxPresets: prev.vfxPresets.map((x) => (x.id === p.id ? p : x)),
              }))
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
              syncMovesAndBindingsToStore(
                moves,
                vfxBindings.map((x) => (x.id === b.id ? b : x))
              )
            }
            onDuplicateBinding={handleDuplicateBinding}
            onDeleteBinding={(id) => {
              recordBeforeMutate();
              syncMovesAndBindingsToStore(
                moves,
                vfxBindings.filter((b) => b.id !== id)
              );
              if (selectedBindingId === id) setSelectedBindingId(null);
            }}
            onNotify={(msg) => setStatusNotice(msg)}
          />
        )}

        {/* Step 5: Gameplay & Playtest Trace */}
        {!inPlaytest && inspectorOpen && activeStep === 'gameplay' && (
          <GameplayStagePanel
            params={project.animator.params}
            moves={project.moves}
            inputBindings={project.inputBindings}
            lastPlaytestHud={playtestHud}
            onUpdateBindings={(nextBindings) => {
              recordBeforeMutate();
              setProject((prev) => ({ ...prev, inputBindings: nextBindings }));
            }}
            onStartPlaytest={handleTogglePlaytest}
            onOpenExportModal={() => setExportModalOpen(true)}
          />
        )}
      </div>

      {/* Global Validation Drawer */}
      <ValidationDrawer
        open={validationOpen && !inPlaytest}
        issues={validationIssues}
        onClose={() => setValidationOpen(false)}
        onJumpToIssue={handleJumpToIssue}
      />

      {/* Top-bar Export / Import Modal */}
      <ExportImportModal
        open={exportModalOpen && !inPlaytest}
        onClose={() => setExportModalOpen(false)}
        modelRigValid={modelRigValid}
        rigGrade={project.character.rigGrade}
        equippedProp={equippedProp}
        hasPropWarning={hasPropWarning}
        socketWarning={socketWarning}
        sockets={sockets}
        boneNames={boneNames}
        availableClips={availableClips}
        characterName={characterName}
        boneNaming={boneNaming}
        skeletonOnly={skeletonOnly}
        includeMirroredMoves={includeMirroredMoves}
        selectedExportClips={selectedExportClips}
        exportFormat={exportFormat}
        exportValidation={exportValidation}
        importReport={importReport}
        embedSnippet={EMBED_SNIPPET.replace(/Vanguard_Knight/g, characterName || 'character')}
        onSetCharacterName={(name) =>
          setProject((prev) => ({ ...prev, character: { ...prev.character, name } }))
        }
        onSetBoneNaming={(mode) => setProject((prev) => ({ ...prev, boneNaming: mode }))}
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
        onExportProjectV2={handleExportProjectV2}
        onImportProjectV2={handleImportProjectV2}
      />
    </div>
  );
}

export default App;
