import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  Eye,
  KeyRound,
  Play,
  RefreshCw,
  Settings,
  ShieldAlert,
  Sparkles,
  Square,
  Trash2,
  Wand2,
} from 'lucide-react';
import type { AuthoredClip, PoseSnapshotMap } from '../animator/types';
import type { AnimSkill, AnimSkillBodyMask, AnimSkillCategory } from '../animation/skills/types';
import { normalizeSkillText, SkillRegistry, validateAnimSkill } from '../animation/skills/SkillRegistry';
import { STARTER_SKILLS } from '../animation/skills/starterSkills';
import {
  authoredClipToPoseScript,
  buildPoseAnimSkill,
  filterPoseScriptByBodyMask,
  inferSkillMetadata,
} from '../animation/skills/SkillDraft';
import {
  buildOfflineAnimSkillPlan,
  getMissingSkillLabel,
  validateAnimSkillPlan,
  ANIM_SKILL_PLAN_JSON_SCHEMA,
  type AnimSkillPlan,
} from '../animation/skills/SkillPlan';
import { bakeAnimSkillPlan } from '../animation/skills/SkillPlanBaker';
import { mergeSkillLibrary, parseSkillLibrary, serializeSkillLibrary } from '../animation/skills/SkillLibraryIO';
import { buildThreeAnimationClip } from '../animator/ClipBuilder';
import type { BoneNamingMode } from '../combat/types';
import { normalizeClipName } from '../combat/combatMath';
import { buildPreviewPayload, runValidatedLlmPipeline } from './AiRequestPipeline';
import { resolveHumanBoneRoleMap } from './BoneRoleMap';
import type { SequencedSegmentSpan } from './ClipSequencer';
import { analyzeClipForCombat, DEFAULT_COMBAT_ANALYSIS_OPTIONS } from './CombatAnalyzer';
import {
  applyEditPlan,
  describeEditOp,
  EDIT_PLAN_JSON_SCHEMA,
  threeClipToAuthoredClip,
  validateEditPlan,
} from './EditPlan';
import {
  checkGeminiModel,
  clearStoredAiKeys,
  createLlmProvider,
  DEFAULT_MODELS,
  loadAiSettings,
  redactSensitiveText,
  saveAiSettings,
  testGeminiConnection,
} from './LlmProvider';
import {
  buildCompactPoseScriptSystemPrompt,
  buildPoseScriptSegmentUserPrompt,
  buildPoseScriptSystemPrompt,
  getPoseScriptEndPose,
  planPoseScriptSegments,
  POSE_SCRIPT_JSON_SCHEMA,
  SAMPLE_POSE_SCRIPTS,
  stitchPoseScriptSegments,
  validatePoseScript,
} from './PoseScript';
import { solvePoseScriptToAuthoredClip } from './PoseSolver';
import { buildRigManifest } from './RigManifest';
import { resolveRigPromptTargets } from './RigResolver';
import { captureSolverBoneRests } from './SecondaryMotionSolver';
import { secondaryMotionWorker } from './SecondaryMotionWorkerClient';
import type { RigGroup } from '../rigging/RigGroups';
import {
  AI_HARD_LIMITS,
  type AiPreviewPayload,
  type AiSettings,
  type CombatAnalysisOptions,
  type CombatAnnotationDraft,
  type EditOp,
  type EditPlan,
  type GeminiErrorDetails,
  type LlmProviderId,
  type PoseScript,
} from './types';

export type AiModeId = 'A' | 'B' | 'C' | 'D';

interface PendingSkillGeneration {
  requested: string;
  missingItem: string;
  category: AnimSkillCategory;
  bodyMask: AnimSkillBodyMask;
}

interface AiAnimPanelProps {
  skeleton: THREE.Skeleton | null;
  skeletonType: string;
  rigGroups?: RigGroup[];
  bindPose: PoseSnapshotMap;
  libraryClips: THREE.AnimationClip[];
  animationSkills?: AnimSkill[];
  onUpdateAnimationSkills: (skills: AnimSkill[]) => void;
  currentAuthoredClip: AuthoredClip;
  boneNaming: BoneNamingMode;
  tipParentBoneName?: string;
  tipLocalOffset?: [number, number, number];
  onPreviewAuthoredClip: (clip: AuthoredClip) => void;
  onAcceptAuthoredClip: (clip: AuthoredClip, saveToLibrary?: boolean, keepAiPanel?: boolean) => void;
  onApplyEditPlanUndoable: (nextClip: AuthoredClip, summary: string) => void;
  onUpdateCombatDraft: (draft: CombatAnnotationDraft | null) => void;
  onApplyCombatDraft: (
    draft: CombatAnnotationDraft,
    mode: 'all' | 'move_only' | 'vfx_only'
  ) => void;
  onNotify: (msg: string) => void;
}

const MODE_B_CHIPS = [
  { label: 'Vẫy tay chào', prompt: 'Vẫy tay phải chào thân thiện và gật nhẹ đầu' },
  { label: 'Đứng canh gác thở', prompt: 'Đứng canh gác thở nhẹ, tay giữ tư thế sẵn sàng' },
  { label: 'Vung kiếm ngang', prompt: 'Vung kiếm ngang bằng tay phải từ phải sang trái' },
  { label: 'Đấm thẳng', prompt: 'Đấm thẳng tay phải về phía trước kèm xoay vai' },
  { label: 'Cúi chào', prompt: 'Cúi chào lễ phép về phía trước rồi đứng thẳng lại' },
];

const SEGMENT_COLORS = ['#10b981', '#0ea5e9', '#f59e0b', '#a855f7', '#ec4899'];

export const AiAnimPanel: React.FC<AiAnimPanelProps> = (props) => {
  const [settings, setSettings] = useState<AiSettings>(() => loadAiSettings());
  const [geminiKeyDraft, setGeminiKeyDraft] = useState('');
  const [geminiConfigured, setGeminiConfigured] = useState(false);
  const [savingGeminiKey, setSavingGeminiKey] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showSkillLibrary, setShowSkillLibrary] = useState(false);
  const [skillLibrarySearch, setSkillLibrarySearch] = useState('');
  const [skillLibraryCategory, setSkillLibraryCategory] = useState<AnimSkillCategory | 'all'>('all');
  const [editingSkillAliasesId, setEditingSkillAliasesId] = useState<string | null>(null);
  const [skillAliasesDraft, setSkillAliasesDraft] = useState('');
  const [mode, setMode] = useState<AiModeId>('A');
  const [showPayloadPreview, setShowPayloadPreview] = useState(false);
  const [previewPayload, setPreviewPayload] = useState<AiPreviewPayload | null>(null);

  const [isRunning, setIsRunning] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiErrorDetails, setAiErrorDetails] = useState<GeminiErrorDetails | null>(null);
  const [aiWarnings, setAiWarnings] = useState<string[]>([]);
  const [checkingModel, setCheckingModel] = useState(false);
  const [modelCheckStatus, setModelCheckStatus] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [testingConnection, setTestingConnection] = useState(false);
  const [connectionStatus, setConnectionStatus] = useState<{
    ok: boolean;
    message: string;
    details?: GeminiErrorDetails;
  } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const skillImportInputRef = useRef<HTMLInputElement | null>(null);

  // Mode A state
  const [promptA, setPromptA] = useState('đi bộ rồi dừng lại vẫy tay');
  const [sameSkeletonOnly, setSameSkeletonOnly] = useState(true);
  const [skillPlanA, setSkillPlanA] = useState<AnimSkillPlan | null>(null);
  const [skillPlanWarningsA, setSkillPlanWarningsA] = useState<string[]>([]);
  const [pendingSkillGeneration, setPendingSkillGeneration] = useState<PendingSkillGeneration | null>(null);
  const [resultA, setResultA] = useState<{
    clip: AuthoredClip;
    spans: SequencedSegmentSpan[];
  } | null>(null);
  const [editingOrderA, setEditingOrderA] = useState(false);

  // Mode B state
  const [promptB, setPromptB] = useState('Vẫy tay phải chào thân thiện');
  const [lengthFramesB, setLengthFramesB] = useState(60);
  const [loopB, setLoopB] = useState(true);
  const [intensityB, setIntensityB] = useState(1.0);
  const [feedbackB, setFeedbackB] = useState('');
  const [lastScriptB, setLastScriptB] = useState<PoseScript | null>(null);
  const [resultClipB, setResultClipB] = useState<AuthoredClip | null>(null);
  const [skillDraftB, setSkillDraftB] = useState<AnimSkill | null>(null);
  const [skillDraftSavedB, setSkillDraftSavedB] = useState(false);
  const [skillDraftTimelineAcceptedB, setSkillDraftTimelineAcceptedB] = useState(false);
  const [savedSkillTimelineFingerprintB, setSavedSkillTimelineFingerprintB] = useState<string | null>(null);

  // Mode C state
  const [sourceC, setSourceC] = useState<string>('__current__');
  const [promptC, setPromptC] = useState('làm đòn chém nhanh hơn và có đà trước khi chém');
  const [opsC, setOpsC] = useState<{ op: EditOp; checked: boolean }[]>([]);
  const [beforeClipC, setBeforeClipC] = useState<AuthoredClip | null>(null);
  const [afterClipC, setAfterClipC] = useState<AuthoredClip | null>(null);
  const [showingAfterC, setShowingAfterC] = useState(true);

  // Mode D state
  const [targetClipD, setTargetClipD] = useState<string>('__current__');
  const [optsD, setOptsD] = useState<CombatAnalysisOptions>(DEFAULT_COMBAT_ANALYSIS_OPTIONS);
  const [draftD, setDraftD] = useState<CombatAnnotationDraft | null>(null);

  const rigManifest = useMemo(
    () => buildRigManifest(props.skeleton, props.rigGroups ?? [], props.skeletonType),
    [props.skeleton, props.rigGroups, props.skeletonType]
  );
  const resolvedA = useMemo(() => resolveRigPromptTargets(promptA, rigManifest), [promptA, rigManifest]);
  const resolvedB = useMemo(() => resolveRigPromptTargets(promptB, rigManifest), [promptB, rigManifest]);

  const isProviderReady =
    settings.provider === 'gemini' ? geminiConfigured : settings.apiKey.trim().length > 0;

  useEffect(() => {
    let active = true;
    fetch('/api/health')
      .then((res) => (res.ok ? res.json() : null))
      .then((health: { geminiConfigured?: boolean } | null) => {
        if (active) setGeminiConfigured(health?.geminiConfigured === true);
      })
      .catch(() => {
        if (active) setGeminiConfigured(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const persistGeminiKey = async (apiKey: string) => {
    const res = await fetch('/api/ai-anim/key', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: apiKey.trim() }),
    });
    const payload = (await res.json().catch(() => ({}))) as {
      configured?: boolean;
      error?: { message?: string };
    };
    if (!res.ok) throw new Error(payload.error?.message ?? `HTTP ${res.status}`);
    setGeminiConfigured(payload.configured === true);
    setGeminiKeyDraft('');
  };

  const handleSaveGeminiKey = async () => {
    const apiKey = geminiKeyDraft.trim();
    if (!apiKey) {
      props.onNotify('Hãy nhập Gemini API key trước.');
      return;
    }
    setSavingGeminiKey(true);
    try {
      await persistGeminiKey(apiKey);
      props.onNotify('Đã gửi Gemini API key tới máy chủ. Key chỉ được giữ trong bộ nhớ đến khi máy chủ khởi động lại.');
    } catch (err) {
      props.onNotify(`Không lưu được Gemini API key: ${err instanceof Error ? err.message : 'Lỗi không xác định.'}`);
    } finally {
      setSavingGeminiKey(false);
    }
  };

  const handleClearGeminiKey = async () => {
    try {
      const res = await fetch('/api/ai-anim/key', { method: 'DELETE' });
      const payload = (await res.json().catch(() => ({}))) as { configured?: boolean };
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setGeminiConfigured(payload.configured === true);
      setGeminiKeyDraft('');
      props.onNotify('Đã xoá Gemini API key khỏi bộ nhớ máy chủ.');
    } catch (err) {
      props.onNotify(`Không xoá được Gemini API key: ${err instanceof Error ? err.message : 'Lỗi không xác định.'}`);
    }
  };

  const updateSettings = (patch: Partial<AiSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      saveAiSettings(next);
      return next;
    });
  };

  const roleInfo = useMemo(() => {
    if (!props.skeleton) {
      return { valid: false, map: null, missingRoles: ['Chưa có Skeleton'] };
    }
    return resolveHumanBoneRoleMap(props.skeleton);
  }, [props.skeleton]);
  const currentAuthoredClipFingerprint = useMemo(
    () => JSON.stringify(props.currentAuthoredClip),
    [props.currentAuthoredClip]
  );
  useEffect(() => {
    if (!skillDraftB) {
      setSkillDraftTimelineAcceptedB(false);
      setSavedSkillTimelineFingerprintB(null);
    }
  }, [skillDraftB]);

  const skillRegistry = useMemo(() => {
    const registry = new SkillRegistry(STARTER_SKILLS);
    registry.loadProjectSkills(props.animationSkills ?? []);
    return registry;
  }, [props.animationSkills]);
  const librarySkills = useMemo(() =>
    skillRegistry.getAll().sort((a, b) =>
      a.category.localeCompare(b.category) || a.name.localeCompare(b.name)
    ), [skillRegistry]);
  const filteredLibrarySkills = useMemo(() => {
    const query = normalizeSkillText(skillLibrarySearch);
    return librarySkills.filter((skill) => {
      if (skillLibraryCategory !== 'all' && skill.category !== skillLibraryCategory) return false;
      if (!query) return true;
      return normalizeSkillText(`${skill.name} ${skill.id} ${skill.aliases.join(' ')}`).includes(query);
    });
  }, [librarySkills, skillLibrarySearch, skillLibraryCategory]);
  const projectSkillIds = useMemo(
    () => new Set((props.animationSkills ?? []).map((skill) => skill.id)),
    [props.animationSkills]
  );
  const skillDraftAlreadySavedForCurrentTimeline = Boolean(
    skillDraftSavedB && (
      !skillDraftTimelineAcceptedB ||
      savedSkillTimelineFingerprintB === currentAuthoredClipFingerprint
    )
  );
  const availableSkills = useMemo(() => {
    const skeletonNames = new Set([
      ...(props.skeleton?.bones.map((bone) => bone.name) ?? []),
      ...Object.keys(props.bindPose),
    ]);
    const isHuman = props.skeletonType.toLowerCase() === 'human';
    return skillRegistry.getAll().filter((skill) => {
      if (skill.skeleton === 'custom') return false;
      if (sameSkeletonOnly && skill.skeleton === 'humanoid' && !isHuman) return false;
      if (
        skill.bodyMask !== 'full' &&
        !(props.skeleton && roleInfo.valid && roleInfo.map)
      ) return false;
      if (skill.source.type === 'poses') return isHuman && Boolean(props.skeleton && roleInfo.valid && roleInfo.map);
      const clipId = skill.source.clipId;
      const sourceClip = props.libraryClips.find(
        (clip) => normalizeClipName(clip.name) === normalizeClipName(clipId)
      );
      return Boolean(
        sourceClip &&
          sourceClip.tracks.length > 0 &&
          sourceClip.tracks.every((track) => skeletonNames.has(track.name.split('.')[0]))
      );
    });
  }, [
    skillRegistry,
    sameSkeletonOnly,
    props.skeletonType,
    props.skeleton,
    props.bindPose,
    props.libraryClips,
    roleInfo,
  ]);
  const availableSkillRegistry = useMemo(() => new SkillRegistry(availableSkills), [availableSkills]);

  const handleCancelRequest = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setIsRunning(false);
  };

  // === MODE A: SKILL PLAN -> VALIDATE -> COMPOSITE CLIP ===
  const rebuildSkillPlanA = (plan: AnimSkillPlan, planWarnings: string[] = []) => {
    const baked = bakeAnimSkillPlan({
      plan,
      registry: availableSkillRegistry,
      libraryClips: props.libraryClips,
      bindPose: props.bindPose,
      skeleton: props.skeleton,
      roleMap: roleInfo.valid ? roleInfo.map : null,
      name: promptA,
    });
    setSkillPlanA(plan);
    setSkillPlanWarningsA(planWarnings);
    setResultA(baked.clip ? { clip: baked.clip, spans: baked.spans } : null);
    setAiWarnings([...planWarnings, ...baked.warnings]);
  };

  const clearErrors = () => {
    setAiError(null);
    setAiErrorDetails(null);
    setAiWarnings([]);
  };

  const handleCheckModel = async () => {
    setModelCheckStatus(null);
    setCheckingModel(true);
    try {
      if (geminiKeyDraft.trim()) await persistGeminiKey(geminiKeyDraft);
      const res = await checkGeminiModel(settings.model);
      setModelCheckStatus({ ok: res.exists, message: res.message });
    } catch (err) {
      setModelCheckStatus({
        ok: false,
        message: err instanceof Error ? err.message : 'Không kiểm tra được model.',
      });
    } finally {
      setCheckingModel(false);
    }
  };

  const handleTestConnection = async () => {
    setConnectionStatus(null);
    setTestingConnection(true);
    try {
      if (geminiKeyDraft.trim()) await persistGeminiKey(geminiKeyDraft);
      const res = await testGeminiConnection(settings.model);
      setConnectionStatus(res);
      if (!res.ok && res.details) {
        setAiErrorDetails(res.details);
      }
    } catch (err) {
      setConnectionStatus({
        ok: false,
        message: `FAIL — ${err instanceof Error ? err.message : 'Lỗi kết nối không xác định.'}`,
      });
    } finally {
      setTestingConnection(false);
    }
  };

  const runOfflineModeA = () => {
    clearErrors();
    const rawPlan = buildOfflineAnimSkillPlan(promptA, availableSkills, settings.maxLengthSec);
    const checked = validateAnimSkillPlan(rawPlan, availableSkillRegistry, settings.maxLengthSec);
    if (!checked.valid || !checked.value) {
      setAiError(checked.errors.join(' '));
      return;
    }
    rebuildSkillPlanA(checked.value, checked.warnings);
    props.onNotify(
      checked.value.missing.length > 0
        ? 'Có hành động chưa có skill phù hợp; xem mục Thiếu skill.'
        : 'Đã ghép theo alias trong Animation Skill Library (Offline).'
    );
  };

  const handleRunModeA = async () => {
    clearErrors();
    if (availableSkills.length === 0) {
      setAiError('Không có skill nào tương thích với skeleton hiện tại.');
      return;
    }

    const provider = createLlmProvider(settings);
    const systemPrompt = `Bạn lập kế hoạch animation bằng các skill đã cho. Chỉ trả về JSON có tracks và missing (có thể thêm loop).\n\nQuy tắc:\n- Chỉ dùng skill ID chính xác trong catalog; không đoán hoặc đổi skill gần nghĩa.\n- Layer base chứa chuyển động chính nối theo thời gian; layer overlay dùng cử động cục bộ như tay/chào chồng lên base.\n- Mỗi item gồm skill, start và duration tính bằng giây. Không gửi keyframe.\n- Nếu yêu cầu không có skill tương ứng, không thay thế âm thầm; thêm tên hành động ngắn vào missing.\n- Các item cùng layer có cùng bodyMask không được chồng thời gian.\n- Giữ tổng thời gian trong giới hạn đã nêu. Nếu prompt yêu cầu lặp, đặt loop=true.`;
    const userPrompt = `Yêu cầu: "${promptA.trim()}"\nThời lượng tối đa: ${settings.maxLengthSec}s.\nCatalog skill (chỉ metadata gọn, không có keyframe):\n${JSON.stringify(
      availableSkills.map(({ id, aliases, duration, bodyMask }) => ({ id, aliases, duration, bodyMask }))
    )}`;
    setPreviewPayload(buildPreviewPayload(systemPrompt, userPrompt));

    if (!provider) {
      runOfflineModeA();
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setIsRunning(true);
    let validationWarnings: string[] = [];
    try {
      const res = await runValidatedLlmPipeline<AnimSkillPlan>({
        provider,
        system: systemPrompt,
        user: userPrompt,
        schema: ANIM_SKILL_PLAN_JSON_SCHEMA,
        validate: (raw) => {
          const checked = validateAnimSkillPlan(raw, availableSkillRegistry, settings.maxLengthSec);
          validationWarnings = checked.warnings;
          return checked;
        },
        maxTokens: AI_HARD_LIMITS.MAX_TOKENS,
        externalSignal: controller.signal,
      });
      if (!res.ok || !res.data) {
        setAiError(res.errors.join(' '));
        setAiErrorDetails(res.errorDetails ?? null);
        return;
      }
      rebuildSkillPlanA(res.data, validationWarnings);
      props.onNotify(
        res.data.missing.length > 0
          ? 'AI đã đánh dấu hành động thiếu skill; xem mục Thiếu skill.'
          : res.retried
            ? 'Đã tạo kế hoạch skill sau một lần tự sửa JSON.'
            : 'Đã tạo kế hoạch skill AI.'
      );
    } catch (err) {
      setAiError((err as Error).message);
      setAiErrorDetails(null);
    } finally {
      setIsRunning(false);
      abortRef.current = null;
    }
  };

  const handleMoveSegmentA = (idx: number, dir: -1 | 1) => {
    if (!skillPlanA) return;
    const baseTrackIndex = skillPlanA.tracks.findIndex((track) => track.layer === 'base');
    if (baseTrackIndex < 0) return;
    const baseItems = [...skillPlanA.tracks[baseTrackIndex].items];
    const target = idx + dir;
    if (target < 0 || target >= baseItems.length) return;
    [baseItems[idx], baseItems[target]] = [baseItems[target], baseItems[idx]];
    let cursor = 0;
    const resequenced = baseItems.map((item) => {
      const next = { ...item, start: Number(cursor.toFixed(3)) };
      cursor += item.duration;
      return next;
    });
    const tracks = skillPlanA.tracks.map((track, index) =>
      index === baseTrackIndex ? { ...track, items: resequenced } : track
    );
    rebuildSkillPlanA({ ...skillPlanA, tracks }, skillPlanWarningsA);
  };
  // === MODE B: TEXT -> POSE SCRIPT -> SOLVER ===
  const handleRunModeB = async (useFeedback = false) => {
    clearErrors();

    if (props.skeletonType !== 'human') {
      setAiError('Chế độ B hiện chỉ hỗ trợ skeleton Human. Các loại khác hãy dùng Chế độ A.');
      return;
    }
    if (!props.skeleton || !roleInfo.valid || !roleInfo.map) {
      setAiError(
        `Chế độ B bị vô hiệu hóa do thiếu vai trò xương: ${roleInfo.missingRoles.join(', ')}.`
      );
      return;
    }

    const provider = createLlmProvider(settings);
    if (!provider) {
      setAiError('Chế độ B với Anthropic cần API key trong phần Cài đặt AI (hoặc chuyển sang Google Gemini).');
      return;
    }

    if (pendingSkillGeneration) {
      const allowedGroups: Record<AnimSkillBodyMask, string> = {
        full: 'hips, spine, head, arm_l, arm_r, leg_l, leg_r',
        upper: 'spine, head, arm_l, arm_r',
        lower: 'hips, leg_l, leg_r',
        arm_r: 'arm_r',
        arm_l: 'arm_l',
      };
      const systemPrompt = `${buildCompactPoseScriptSystemPrompt()}\nCreate sparse, reusable poses for a new Animation Skill. Use exactly 3 to 6 keyframes, including frames 0 and lengthFrames. Use only these pose groups: ${allowedGroups[pendingSkillGeneration.bodyMask]}. Keep root motion at zero and set inPlace true. For loops, make the end pose match the start pose.`;
      const baseUser = `Create a reusable ${pendingSkillGeneration.category} skill for bodyMask ${pendingSkillGeneration.bodyMask}. Action: "${promptB}". Return lengthFrames exactly ${lengthFramesB}, loop exactly ${loopB}, and 3 to 6 keys with first frame 0 and last frame ${lengthFramesB}.`;
      const userPrompt = useFeedback && lastScriptB && feedbackB.trim()
        ? `${baseUser}\nPrevious poses: ${JSON.stringify(lastScriptB)}\nUser edit request: "${feedbackB.trim()}"`
        : baseUser;
      setPreviewPayload(buildPreviewPayload(systemPrompt, userPrompt));
      const controller = new AbortController();
      abortRef.current = controller;
      setIsRunning(true);

      try {
        const result = await runValidatedLlmPipeline<PoseScript>({
          provider,
          system: systemPrompt,
          user: userPrompt,
          schema: POSE_SCRIPT_JSON_SCHEMA,
          validate: (raw) => {
            const checked = validatePoseScript(raw);
            if (!checked.valid || !checked.value) return checked;
            const errors: string[] = [];
            if (checked.value.lengthFrames !== lengthFramesB) {
              errors.push(`lengthFrames phải bằng ${lengthFramesB}.`);
            }
            if (checked.value.loop !== loopB) {
              errors.push(`loop phải bằng ${loopB}.`);
            }
            if (checked.value.keys.length < 3 || checked.value.keys.length > 6) {
              errors.push('Skill phải có từ 3 đến 6 keyframe.');
            }
            if (checked.value.keys[0]?.frame !== 0 || checked.value.keys.at(-1)?.frame !== lengthFramesB) {
              errors.push(`Cần keyframe ở frame 0 và frame ${lengthFramesB}.`);
            }
            const masked = filterPoseScriptByBodyMask(checked.value, pendingSkillGeneration.bodyMask);
            const hasAllowedPose = masked.keys.some((key) =>
              ['hips', 'spine', 'head', 'arm_l', 'arm_r', 'leg_l', 'leg_r'].some(
                (group) => (key as unknown as Record<string, unknown>)[group] !== undefined
              )
            );
            if (!hasAllowedPose) errors.push(`Không có pose hợp lệ cho bodyMask ${pendingSkillGeneration.bodyMask}.`);
            if (errors.length > 0) return { valid: false, value: null, errors };
            return {
              valid: true,
              value: { ...masked, loop: loopB, inPlace: true },
              errors: [],
            };
          },
          maxTokens: AI_HARD_LIMITS.MAX_TOKENS,
          timeoutMs: 30_000,
          externalSignal: controller.signal,
          compactRetry: { system: systemPrompt, user: userPrompt },
        });
        if (!result.ok || !result.data) {
          setAiError(result.errors.join(' '));
          setAiErrorDetails(result.errorDetails ?? null);
          return;
        }

        const skill = buildPoseAnimSkill({
          script: result.data,
          requestedName: pendingSkillGeneration.requested,
          category: pendingSkillGeneration.category,
          bodyMask: pendingSkillGeneration.bodyMask,
          existingIds: skillRegistry.getAll().map((entry) => entry.id),
        });
        const solved = solvePoseScriptToAuthoredClip({
          script: result.data,
          skeleton: props.skeleton,
          roleMap: roleInfo.map,
          bindPose: props.bindPose,
          intensity: intensityB,
        });
        setLastScriptB(result.data);
        setResultClipB(solved.clip);
        setSkillDraftB(skill);
        setSkillDraftSavedB(false);
        setSkillDraftTimelineAcceptedB(false);
        setSavedSkillTimelineFingerprintB(null);
        setAiWarnings(solved.warnings);
        props.onPreviewAuthoredClip(solved.clip);
        props.onNotify(`Đã tạo ${result.data.keys.length} pose cho skill "${skill.name}"${result.retried ? ' sau 1 lần thử lại.' : '.'}`);
      } catch (err) {
        setAiError((err as Error).message);
        setAiErrorDetails(null);
      } finally {
        setIsRunning(false);
        abortRef.current = null;
      }
      return;
    }

    const systemPrompt = buildPoseScriptSystemPrompt();
    const baseUser = `Mô tả hành động: "${promptB}"\nlengthFrames mong muốn: ${lengthFramesB} (30 FPS), loop: ${loopB}, inPlace: true.`;
    const userPrompt =
      useFeedback && lastScriptB && feedbackB.trim()
        ? `${baseUser}\n\nKịch bản trước:\n${JSON.stringify(lastScriptB)}\n\nGóp ý chỉnh sửa của người dùng: "${feedbackB.trim()}"`
        : baseUser;

    setPreviewPayload(buildPreviewPayload(systemPrompt, userPrompt));
    const controller = new AbortController();
    abortRef.current = controller;
    setIsRunning(true);

    try {
      const segments = planPoseScriptSegments(lengthFramesB);
      const generatedSegments: Array<{ startFrame: number; script: PoseScript }> = [];
      let previousEndPose: ReturnType<typeof getPoseScriptEndPose> | undefined;
      let didRetry = false;
      let errorDetails: GeminiErrorDetails | null = null;

      for (const segment of segments) {
        const segmentUser = buildPoseScriptSegmentUserPrompt(
          userPrompt,
          segment,
          segments.length,
          loopB,
          previousEndPose
        );
        const res = await runValidatedLlmPipeline<PoseScript>({
          provider,
          system: systemPrompt,
          user: segmentUser,
          schema: POSE_SCRIPT_JSON_SCHEMA,
          validate: (raw) => {
            const check = validatePoseScript(raw, { dropInvalidTracks: true });
            if (check.valid && check.value && check.value.lengthFrames !== segment.lengthFrames) {
              return {
                valid: false,
                value: null,
                errors: [
                  `Đoạn ${segment.index + 1} phải có lengthFrames đúng bằng ${segment.lengthFrames}.`,
                ],
              };
            }
            return check;
          },
          maxTokens: AI_HARD_LIMITS.POSE_MAX_TOKENS,
          timeoutMs: 45_000,
          externalSignal: controller.signal,
          compactRetry: {
            system: buildCompactPoseScriptSystemPrompt(),
            user: segmentUser,
          },
        });
        didRetry ||= res.retried;
        errorDetails = res.errorDetails ?? errorDetails;
        if (!res.ok || !res.data) {
          setAiError(res.errors.join(' '));
          setAiErrorDetails(errorDetails);
          return;
        }
        generatedSegments.push({ startFrame: segment.startFrame, script: res.data });
        previousEndPose = getPoseScriptEndPose(res.data);
      }

      const stitched = validatePoseScript(
        stitchPoseScriptSegments(generatedSegments, lengthFramesB, loopB),
        { dropInvalidTracks: true }
      );
      if (!stitched.valid || !stitched.value) {
        setAiError(stitched.errors.join(' ') || 'Không thể ghép các đoạn PoseScript thành clip hợp lệ.');
        setAiErrorDetails(errorDetails);
        return;
      }
      const resData = stitched.value;

      const solved = solvePoseScriptToAuthoredClip({
        script: resData,
        skeleton: props.skeleton,
        roleMap: roleInfo.map,
        bindPose: props.bindPose,
        intensity: intensityB,
      });
      setLastScriptB(resData);
      setResultClipB(solved.clip);
      setAiWarnings(solved.warnings);
      props.onPreviewAuthoredClip(solved.clip);
      props.onNotify(`Đã giải pose AI (${resData.keys.length} key thô)${didRetry ? ' sau 1 lần thử lại.' : '.'}`);
    } catch (err) {
      setAiError((err as Error).message);
      setAiErrorDetails(null);
    } finally {
      setIsRunning(false);
      abortRef.current = null;
    }
  };

  const handleSolveSecondaryMotionB = async () => {
    if (!props.skeleton || resolvedB.targets.length === 0) return;
    clearErrors();
    setIsRunning(true);
    try {
      const boneChainRests = captureSolverBoneRests(props.skeleton);
      const intent = resolvedB.motionIntent;
      const dir: [number, number, number] =
        intent.directionHint === 'left'
          ? [0.7, 0.15, -0.7]
          : intent.directionHint === 'right'
            ? [-0.7, 0.15, -0.7]
            : intent.directionHint === 'up'
              ? [0, 0.75, -0.65]
              : [0, 0.16, -1];
      let nextClip: AuthoredClip | null = resultClipB ?? null;
      for (const target of resolvedB.targets) {
        const group = (props.rigGroups ?? []).find((g) => g.id === target.groupId);
        const manifestGroup = rigManifest.groups.find((g) => g.id === target.groupId);
        if (!group) continue;
        const solved = await secondaryMotionWorker.solve({
          baseClip: nextClip,
          bindPose: props.bindPose,
          group,
          manifestGroup,
          manifest: rigManifest,
          boneChainRests,
          wind: {
            direction: dir,
            speed: Math.max(1.5, (intent.windSpeed || 2.8) * intensityB),
            gustFreq: intent.gustFreq || 1.2,
            turbulence: intent.flutter ? 0.35 : 0.15,
          },
          fps: 30,
          lengthFrames: lengthFramesB,
          keyStepFrames: 2,
        });
        nextClip = solved.clip;
      }
      if (nextClip) {
        setResultClipB(nextClip);
        props.onPreviewAuthoredClip(nextClip);
        props.onNotify(
          `Đã giải chuyển động phụ (${resolvedB.targets.map((t) => t.name).join(', ')}).`
        );
      }
    } catch (err) {
      setAiError((err as Error).message);
    } finally {
      setIsRunning(false);
    }
  };

  // === MODE C: EDIT EXISTING CLIP BY INSTRUCTIONS ===
  const resolveSourceClipC = (): AuthoredClip => {
    if (sourceC === '__current__') return props.currentAuthoredClip;
    const found = props.libraryClips.find((c) => c.name === sourceC);
    if (!found) return props.currentAuthoredClip;
    return threeClipToAuthoredClip(found, props.bindPose);
  };

  const handleRunModeC = async () => {
    clearErrors();
    const provider = createLlmProvider(settings);
    if (!provider) {
      setAiError('Chế độ C với Anthropic cần API key trong phần Cài đặt AI (hoặc chuyển sang Google Gemini).');
      return;
    }

    const baseClip = resolveSourceClipC();
    const systemPrompt = `Bạn là trợ lý chỉnh sửa animation theo EditPlan JSON.
KHÔNG tạo keyframe mới trực tiếp; chỉ trả về danh sách ops trong:
time_scale(from,to,factor 0.5..2), amplitude(group: arm_r|arm_l|legs|spine|head|all, factor 0.3..2),
offset_pose(frame,role,dir[x,y,z]), anticipation(frames 2..10, strength 0..1),
hold(frame,frames 1..8), ease(from,to,mode in|out|inout), trim(from,to), make_loop, mirror.`;
    const userPrompt = `Clip hiện tại: "${baseClip.name}", ${baseClip.lengthFrames} frames (${(
      baseClip.lengthFrames / 30
    ).toFixed(2)}s).\nYêu cầu chỉnh sửa: "${promptC}"`;

    setPreviewPayload(buildPreviewPayload(systemPrompt, userPrompt));
    const controller = new AbortController();
    abortRef.current = controller;
    setIsRunning(true);

    try {
      const res = await runValidatedLlmPipeline<EditPlan>({
        provider,
        system: systemPrompt,
        user: userPrompt,
        schema: EDIT_PLAN_JSON_SCHEMA,
        validate: (raw) => validateEditPlan(raw, baseClip.lengthFrames),
        externalSignal: controller.signal,
      });
      if (!res.ok || !res.data) {
        setAiError(res.errors.join(' '));
        setAiErrorDetails(res.errorDetails ?? null);
        return;
      }
      const nextOps = res.data.ops.map((op) => ({ op, checked: true }));
      const edited = applyEditPlan(baseClip, res.data.ops, {
        skeleton: props.skeleton ?? undefined,
        roleMap: roleInfo.map ?? undefined,
        bindPose: props.bindPose,
      });
      setBeforeClipC(baseClip);
      setAfterClipC(edited);
      setOpsC(nextOps);
      setShowingAfterC(true);
      props.onPreviewAuthoredClip(edited);
    } catch (err) {
      setAiError((err as Error).message);
      setAiErrorDetails(null);
    } finally {
      setIsRunning(false);
      abortRef.current = null;
    }
  };

  const handleToggleOpC = (idx: number) => {
    if (!beforeClipC) return;
    const updated = opsC.map((item, i) =>
      i === idx ? { ...item, checked: !item.checked } : item
    );
    setOpsC(updated);
    const activeOps = updated.filter((x) => x.checked).map((x) => x.op);
    const rebuilt = applyEditPlan(beforeClipC, activeOps, {
      skeleton: props.skeleton ?? undefined,
      roleMap: roleInfo.map ?? undefined,
      bindPose: props.bindPose,
    });
    setAfterClipC(rebuilt);
    if (showingAfterC) props.onPreviewAuthoredClip(rebuilt);
  };

  // === MODE D: OFFLINE COMBAT ANNOTATION ===
  const handleRunModeD = async () => {
    setAiError(null);
    setAiWarnings([]);
    if (!props.skeleton) {
      setAiError('Chưa có skeleton để phân tích chuyển động.');
      return;
    }

    const clipToAnalyze: THREE.AnimationClip =
      targetClipD === '__current__'
        ? buildThreeAnimationClip(props.currentAuthoredClip)
        : props.libraryClips.find((c) => c.name === targetClipD) ??
          buildThreeAnimationClip(props.currentAuthoredClip);

    const draft = analyzeClipForCombat({
      clip: clipToAnalyze,
      skeleton: props.skeleton,
      bindPose: props.bindPose,
      tipParentBoneName: props.tipParentBoneName,
      tipLocalOffset: props.tipLocalOffset,
      boneNaming: props.boneNaming,
      options: optsD,
    });

    if (!draft.found) {
      setDraftD(draft);
      props.onUpdateCombatDraft(null);
      setAiError(draft.reason ?? 'Không tìm thấy đòn đánh.');
      return;
    }

    // Optional LLM naming ONLY (never numbers) if key exists
    const provider = createLlmProvider(settings);
    if (provider && draft.moveDraft) {
      try {
        const controller = new AbortController();
        const nameRes = await runValidatedLlmPipeline<{ name: string; description: string }>({
          provider,
          system: 'Đặt tên ngắn gọn bằng tiếng Việt và mô tả 1 dòng cho đòn đánh game hành động. KHÔNG xuất số.',
          user: `Clip: ${clipToAnalyze.name}, thời lượng ${draft.duration.toFixed(2)}s, loại ${optsD.presetTier}, có tụt hông: ${draft.hipDropDetected}`,
          schema: {
            type: 'object',
            properties: { name: { type: 'string' }, description: { type: 'string' } },
            required: ['name', 'description'],
          },
          validate: (raw) => {
            const o = raw as { name?: string; description?: string };
            if (o && typeof o.name === 'string' && typeof o.description === 'string') {
              return { valid: true, value: { name: o.name, description: o.description }, errors: [] };
            }
            return { valid: false, value: null, errors: ['Tên đòn không hợp lệ'] };
          },
          externalSignal: controller.signal,
          maxTokens: 256,
        });
        if (nameRes.ok && nameRes.data) {
          draft.moveDraft.name = nameRes.data.name;
          draft.suggestedDescription = nameRes.data.description;
        }
      } catch {
        // Naming is strictly optional; ignore failures silently
      }
    }

    setDraftD(draft);
    props.onUpdateCombatDraft(draft);
    props.onNotify(`Đã gợi ý Combat cho "${clipToAnalyze.name}" (chưa tự áp dụng).`);
  };

  const handlePreviewLibrarySkill = (skill: AnimSkill) => {
    clearErrors();
    if (skill.source.type === 'poses' && (!props.skeleton || !roleInfo.valid || !roleInfo.map)) {
      setAiError('Cần skeleton Human hợp lệ để xem trước skill dạng pose.');
      return;
    }
    const baked = bakeAnimSkillPlan({
      plan: {
        tracks: [{ layer: 'base', items: [{ skill: skill.id, start: 0, duration: skill.duration }] }],
        missing: [],
        loop: skill.loop,
      },
      registry: skillRegistry,
      libraryClips: props.libraryClips,
      bindPose: props.bindPose,
      skeleton: props.skeleton,
      roleMap: roleInfo.map,
      name: `Preview_${skill.id}`,
    });
    if (!baked.clip) {
      setAiError(baked.warnings.join(' ') || `Không dựng được preview cho skill "${skill.name}".`);
      return;
    }
    setAiWarnings(baked.warnings);
    props.onPreviewAuthoredClip(baked.clip);
    props.onNotify(`Đang xem trước skill "${skill.name}".`);
  };

  const handleSaveSkillAliases = (skillId: string) => {
    const aliases = [...new Set(skillAliasesDraft.split(/[\n,;]+/).map((alias) => alias.trim()).filter(Boolean))];
    if (aliases.length === 0) {
      props.onNotify('Hãy giữ ít nhất một alias cho skill.');
      return;
    }
    const current = props.animationSkills ?? [];
    if (!current.some((skill) => skill.id === skillId)) return;
    props.onUpdateAnimationSkills(current.map((skill) =>
      skill.id === skillId ? { ...skill, aliases } : skill
    ));
    setEditingSkillAliasesId(null);
    props.onNotify('Đã cập nhật aliases của skill.');
  };

  const handleDeleteLibrarySkill = (skill: AnimSkill) => {
    if (!projectSkillIds.has(skill.id)) return;
    if (!window.confirm(`Xóa skill "${skill.name}" khỏi thư viện của project?`)) return;
    props.onUpdateAnimationSkills((props.animationSkills ?? []).filter((item) => item.id !== skill.id));
    setSkillPlanA((current) => {
      if (!current) return current;
      const tracks = current.tracks
        .map((track) => ({ ...track, items: track.items.filter((item) => item.skill !== skill.id) }))
        .filter((track) => track.items.length > 0);
      return {
        ...current,
        tracks,
        missing: current.missing.includes(skill.id) ? current.missing : [...current.missing, skill.id],
      };
    });
    props.onNotify(`Đã xóa skill "${skill.name}".`);
  };

  const handleExportSkillLibrary = () => {
    const skills = props.animationSkills ?? [];
    if (skills.length === 0) {
      props.onNotify('Project chưa có skill tự tạo để xuất.');
      return;
    }
    const blob = new Blob([serializeSkillLibrary(skills)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'animation-skills.skills.json';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
    props.onNotify(`Đã xuất ${skills.length} skill của project.`);
  };

  const handleImportSkillLibrary = async (file: File) => {
    try {
      const imported = parseSkillLibrary(await file.text());
      const merged = mergeSkillLibrary(
        props.animationSkills ?? [],
        imported.skills,
        imported.skippedCount
      );
      if (merged.addedCount > 0) props.onUpdateAnimationSkills(merged.skills);
      props.onNotify(
        `Đã nhập ${merged.addedCount} skill${merged.skippedCount ? `, bỏ qua ${merged.skippedCount}` : ''}.`
      );
    } catch (error) {
      props.onNotify(error instanceof Error ? `Không nhập được thư viện skill: ${error.message}` : 'Không nhập được thư viện skill.');
    }
  };

  return (
    <div className="space-y-3">
      {/* Header + Settings Toggle */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          <Sparkles className="w-3.5 h-3.5 text-amber-300" />
          <span className="font-display text-xs font-semibold text-slate-100">
            Build Animation với AI
          </span>
        </div>
        <button
          type="button"
          onClick={() => setShowSettings((v) => !v)}
          className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] border ${
            showSettings || !isProviderReady
              ? 'bg-[#181c26] border-amber-500/50 text-amber-300'
              : 'bg-[#181c26] border-slate-700 text-slate-300'
          }`}
        >
          <Settings className="w-3 h-3" />
          {isProviderReady ? settings.provider.toUpperCase() : 'Chưa có Key'}
        </button>
      </div>

      {/* AI-0 Settings Drawer */}
      {showSettings && (
        <section className="p-2.5 rounded bg-[#0f1218] border border-slate-800 space-y-2 text-xs">
          <div className="grid grid-cols-2 gap-1.5">
            <label className="block space-y-1">
              <span className="text-[10px] text-slate-400">Nhà cung cấp</span>
              <select
                value={settings.provider}
                onChange={(e) => {
                  const p = e.target.value as LlmProviderId;
                  updateSettings({ provider: p, model: DEFAULT_MODELS[p] });
                }}
                className="w-full bg-[#181c26] border border-slate-700 rounded px-2 py-1 text-[11px]"
              >
                <option value="gemini">Google Gemini</option>
                <option value="anthropic">Anthropic Claude (tự nhập key)</option>
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-[10px] text-slate-400">Model</span>
              <input
                type="text"
                value={settings.model}
                onChange={(e) => {
                  setModelCheckStatus(null);
                  updateSettings({ model: e.target.value });
                }}
                className="w-full bg-[#181c26] border border-slate-700 rounded px-2 py-1 text-[11px] font-mono-tabular"
              />
            </label>
          </div>

          {settings.provider === 'gemini' && (
            <div className="space-y-1.5">
              <label className="block space-y-1">
                <span className="text-[10px] text-slate-400">
                  Gemini API Key (chỉ giữ trong bộ nhớ máy chủ đến khi khởi động lại)
                </span>
                <div className="flex gap-1.5">
                  <input
                    type="password"
                    autoComplete="off"
                    placeholder={geminiConfigured ? 'Đã cấu hình key trên máy chủ' : 'Nhập Gemini API key...'}
                    value={geminiKeyDraft}
                    onChange={(e) => setGeminiKeyDraft(e.target.value)}
                    className="min-w-0 flex-1 bg-[#181c26] border border-slate-700 rounded px-2 py-1 text-[11px] font-mono-tabular"
                  />
                  <button
                    type="button"
                    disabled={savingGeminiKey || !geminiKeyDraft.trim()}
                    onClick={handleSaveGeminiKey}
                    className="px-2 py-1 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-[11px] text-emerald-200 disabled:opacity-40"
                  >
                    {savingGeminiKey ? 'Đang lưu...' : 'Lưu key'}
                  </button>
                </div>
              </label>
              {geminiConfigured && (
                <button
                  type="button"
                  onClick={handleClearGeminiKey}
                  className="px-2 py-1 rounded bg-red-500/10 hover:bg-red-500/20 border border-red-500/30 text-[10px] text-red-200"
                >
                  Xoá key trên máy chủ
                </button>
              )}
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  disabled={checkingModel || !settings.model.trim()}
                  onClick={handleCheckModel}
                  className="py-1 px-2 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-700 text-[11px] text-slate-200 disabled:opacity-40"
                >
                  {checkingModel ? 'Đang kiểm tra...' : 'Kiểm tra model'}
                </button>
                <button
                  type="button"
                  disabled={testingConnection}
                  onClick={handleTestConnection}
                  className="py-1 px-2 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-700 text-[11px] text-amber-300 disabled:opacity-40"
                >
                  {testingConnection ? 'Đang thử...' : 'Kiểm tra kết nối'}
                </button>
              </div>
              {modelCheckStatus && (
                <div
                  className={`p-1.5 rounded border text-[10px] ${
                    modelCheckStatus.ok
                      ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-200'
                      : 'bg-red-500/10 border-red-500/40 text-red-200'
                  }`}
                >
                  {modelCheckStatus.message}
                </div>
              )}
              {connectionStatus && (
                <div
                  className={`p-1.5 rounded border text-[10px] space-y-1 ${
                    connectionStatus.ok
                      ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-200'
                      : 'bg-red-500/10 border-red-500/40 text-red-200'
                  }`}
                >
                  <div>{connectionStatus.message}</div>
                  {!connectionStatus.ok && connectionStatus.details && (
                    <details className="text-[10px]">
                      <summary className="cursor-pointer underline">Chi tiết lỗi</summary>
                      <div className="mt-1 p-1 rounded bg-[#0b0d10] border border-red-500/30 font-mono-tabular break-words">
                        {connectionStatus.details.host && (
                          <div>Host: {connectionStatus.details.host}</div>
                        )}
                        {connectionStatus.details.status !== undefined && (
                          <div>HTTP Status: {connectionStatus.details.status}</div>
                        )}
                        {connectionStatus.details.finishReason && (
                          <div>finishReason: {connectionStatus.details.finishReason}</div>
                        )}
                        {connectionStatus.details.rawSnippet && (
                          <div className="whitespace-pre-wrap text-slate-300">
                            Raw: {redactSensitiveText(connectionStatus.details.rawSnippet)}
                          </div>
                        )}
                      </div>
                    </details>
                  )}
                </div>
              )}
            </div>
          )}

          <label className="flex items-center justify-between text-[11px] text-slate-300">
            <span>Độ dài clip tối đa (giây)</span>
            <input
              type="number"
              min={1}
              max={20}
              value={settings.maxLengthSec}
              onChange={(e) =>
                updateSettings({ maxLengthSec: Math.max(1, Math.min(20, Number(e.target.value) || 4)) })
              }
              className="w-16 bg-[#181c26] border border-slate-700 rounded px-1.5 py-0.5 text-xs font-mono-tabular"
            />
          </label>

          {settings.provider === 'anthropic' && (
            <>
              <label className="block space-y-1">
                <span className="text-[10px] text-slate-400">
                  Anthropic API Key (tự nhập key, chỉ lưu trong phiên trình duyệt)
                </span>
                <input
                  type="password"
                  placeholder="Nhập Anthropic API key..."
                  value={settings.apiKey}
                  onChange={(e) => {
                    updateSettings({ apiKey: e.target.value });
                  }}
                  className="w-full bg-[#181c26] border border-slate-700 rounded px-2 py-1 text-[11px] font-mono-tabular"
                />
              </label>

              <label className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={settings.rememberSession}
                  onChange={(e) => updateSettings({ rememberSession: e.target.checked })}
                  className="accent-amber-500"
                />
                <span>Nhớ trong phiên này (sessionStorage)</span>
              </label>

              <label className="flex items-start gap-2 text-[10px] text-amber-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={settings.persistLocalOptIn}
                  onChange={(e) => updateSettings({ persistLocalOptIn: e.target.checked })}
                  className="accent-amber-500 mt-0.5"
                />
                <span>
                  Lưu dài hạn (localStorage — cảnh báo: chỉ bật trên máy cá nhân, không xuất vào file dự án)
                </span>
              </label>

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => {
                    clearStoredAiKeys();
                    updateSettings({ apiKey: '', persistLocalOptIn: false });
                    props.onNotify('Đã xoá API key khỏi bộ nhớ trình duyệt.');
                  }}
                  className="px-2 py-1 rounded bg-red-500/15 hover:bg-red-500/25 border border-red-500/40 text-[11px] text-red-200"
                >
                  Xoá Key
                </button>
              </div>
            </>
          )}
        </section>
      )}

      {/* Mode Switcher (A / B / C / D) */}
      <div className="grid grid-cols-4 gap-1 bg-[#0f1218] p-1 rounded border border-slate-800">
        {(
          [
            ['A', 'A. Ghép'],
            ['B', 'B. Pose'],
            ['C', 'C. Sửa'],
            ['D', 'D. Combat'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => {
              setMode(id);
              setAiError(null);
            }}
            className={`py-1 rounded text-[11px] font-medium transition-colors ${
              mode === id
                ? 'bg-amber-500 text-slate-950 font-semibold'
                : 'text-slate-400 hover:text-slate-100'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="flex items-center justify-between rounded border border-slate-800 bg-[#0f1218] px-2 py-1.5">
        <span className="text-[11px] text-slate-300">
          Animation Skill Library <span className="text-slate-500">({librarySkills.length})</span>
        </span>
        <button
          type="button"
          aria-expanded={showSkillLibrary}
          onClick={() => setShowSkillLibrary((open) => !open)}
          className="px-2 py-1 rounded border border-slate-700 text-[10px] text-emerald-300 hover:bg-slate-800"
        >
          {showSkillLibrary ? 'Đóng' : 'Quản lý'}
        </button>
      </div>

      {showSkillLibrary && (
        <section className="p-2 rounded bg-[#0f1218] border border-slate-800 space-y-2">
          <div className="grid grid-cols-[1fr_auto] gap-1.5">
            <input
              aria-label="Tìm skill"
              type="search"
              value={skillLibrarySearch}
              onChange={(event) => setSkillLibrarySearch(event.target.value)}
              placeholder="Tìm skill hoặc alias..."
              className="min-w-0 bg-[#181c26] border border-slate-700 rounded px-2 py-1 text-[11px]"
            />
            <select
              value={skillLibraryCategory}
              onChange={(event) => setSkillLibraryCategory(event.target.value as AnimSkillCategory | 'all')}
              className="bg-[#181c26] border border-slate-700 rounded px-1.5 py-1 text-[10px]"
            >
              <option value="all">Tất cả nhóm</option>
              <option value="locomotion">Locomotion</option>
              <option value="idle">Idle</option>
              <option value="gesture">Gesture</option>
              <option value="combat">Combat</option>
              <option value="reaction">Reaction</option>
              <option value="emote">Emote</option>
            </select>
          </div>

          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={handleExportSkillLibrary}
              disabled={!props.animationSkills?.length}
              className="flex-1 rounded border border-slate-700 px-2 py-1 text-[10px] text-slate-200 disabled:opacity-40"
            >
              Xuất .skills.json
            </button>
            <button
              type="button"
              onClick={() => skillImportInputRef.current?.click()}
              className="flex-1 rounded border border-slate-700 px-2 py-1 text-[10px] text-slate-200"
            >
              Nhập .skills.json
            </button>
            <input
              ref={skillImportInputRef}
              type="file"
              accept=".json,.skills.json,application/json"
              className="hidden"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                if (file) void handleImportSkillLibrary(file);
                event.currentTarget.value = '';
              }}
            />
          </div>

          <div className="max-h-64 space-y-1.5 overflow-y-auto pr-0.5">
            {filteredLibrarySkills.length === 0 ? (
              <div className="rounded border border-slate-800 p-2 text-[10px] text-slate-500">
                Không tìm thấy skill phù hợp.
              </div>
            ) : filteredLibrarySkills.map((skill) => {
              const isProjectSkill = projectSkillIds.has(skill.id);
              const isEditingAliases = editingSkillAliasesId === skill.id;
              return (
                <article key={skill.id} className="rounded border border-slate-800 bg-[#131720] p-2 space-y-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-[11px] font-medium text-slate-100">{skill.name}</div>
                      <div className="break-all font-mono text-[9px] text-slate-500">{skill.id}</div>
                    </div>
                    <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[9px] text-slate-300">
                      {skill.category} · {skill.bodyMask}
                    </span>
                  </div>
                  <div className="text-[10px] leading-4 text-slate-400">
                    Alias: {skill.aliases.join(', ')}
                  </div>
                  {isEditingAliases && (
                    <div className="space-y-1">
                      <label className="field-label block text-[10px]" htmlFor={`skill-aliases-${skill.id}`}>
                        Aliases
                      </label>
                      <textarea
                        id={`skill-aliases-${skill.id}`}
                        rows={2}
                        value={skillAliasesDraft}
                        onChange={(event) => setSkillAliasesDraft(event.target.value)}
                        placeholder="vd. hello, chào, vẫy tay"
                        className="w-full rounded border border-slate-700 bg-[#181c26] p-1.5 text-[10px]"
                      />
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleSaveSkillAliases(skill.id)}
                          className="flex-1 rounded bg-emerald-500 px-2 py-1 text-[10px] font-semibold text-slate-950"
                        >
                          Lưu alias
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingSkillAliasesId(null)}
                          className="rounded border border-slate-700 px-2 py-1 text-[10px] text-slate-300"
                        >
                          Huỷ
                        </button>
                      </div>
                    </div>
                  )}
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => handlePreviewLibrarySkill(skill)}
                      className="flex-1 rounded border border-slate-700 px-2 py-1 text-[10px] text-emerald-300"
                    >
                      Xem trước
                    </button>
                    {isProjectSkill && !isEditingAliases && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingSkillAliasesId(skill.id);
                          setSkillAliasesDraft(skill.aliases.join(', '));
                        }}
                        className="rounded border border-slate-700 px-2 py-1 text-[10px] text-slate-200"
                      >
                        Sửa alias
                      </button>
                    )}
                    {isProjectSkill && (
                      <button
                        type="button"
                        onClick={() => handleDeleteLibrarySkill(skill)}
                        className="rounded border border-red-500/40 px-2 py-1 text-[10px] text-red-300"
                      >
                        Xóa
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}

      {/* Offline Status Notice for Anthropic without key */}
      {!isProviderReady && (mode === 'B' || mode === 'C') && (
        <div className="p-2 rounded bg-amber-500/10 border border-amber-500/40 text-[11px] text-amber-200 flex items-start gap-1.5">
          <KeyRound className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>
            Chế độ {mode} với Anthropic (tự nhập key) cần API key (hoặc chọn Google Gemini trong Cài đặt). Chế độ A (từ khoá) và D (Combat offline) vẫn hoạt động bình thường.
          </span>
        </div>
      )}

      {/* === MODE A === */}
      {mode === 'A' && (
        <div className="space-y-2.5">
          <label className="field-label block text-[10px]" htmlFor="prompt-skill-plan">
            Chuyển động
          </label>
          <textarea
            id="prompt-skill-plan"
            rows={2}
            value={promptA}
            onChange={(e) => setPromptA(e.target.value)}
            placeholder="vd. đi bộ → dừng → vẫy tay"
            className="w-full bg-[#181c26] border border-slate-700 rounded p-2 text-xs text-slate-100"
          />
          {(resolvedA.targets.length > 0 || resolvedA.ambiguous.length > 0 || resolvedA.unmatchedTerms.length > 0) && (
            <div className="flex flex-wrap items-center gap-1 text-[10px]">
              {resolvedA.targets.map((t) => (
                <span key={t.groupId} className="rounded border border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0.5 text-emerald-200">
                  {t.name} · {t.boneIds.length}b
                </span>
              ))}
              {resolvedA.ambiguous.map((a) => (
                <span key={a.queryTerm} className="rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-amber-200">
                  {a.reason}
                </span>
              ))}
              {resolvedA.unmatchedTerms.length > 0 && (
                <span className="text-slate-500">Không có nhóm: {resolvedA.unmatchedTerms.join(', ')}</span>
              )}
            </div>
          )}
          <label className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={sameSkeletonOnly}
              onChange={(e) => setSameSkeletonOnly(e.target.checked)}
              className="accent-amber-500"
            />
            <span>Chỉ dùng clip cùng loại skeleton ({props.skeletonType})</span>
          </label>

          <div className="flex gap-1.5">
            <button
              type="button"
              disabled={isRunning || !promptA.trim()}
              onClick={handleRunModeA}
              className="flex-1 flex items-center justify-center gap-1.5 py-1.5 px-3 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 font-semibold text-xs"
            >
              <Wand2 className="w-3.5 h-3.5" />
              {isProviderReady ? 'Ghép bằng AI' : 'Ghép từ khoá (Offline)'}
            </button>
            {isProviderReady && !isRunning && (
              <button
                type="button"
                disabled={!promptA.trim()}
                onClick={runOfflineModeA}
                title="Ghép nhanh bằng từ khoá không cần gọi AI"
                className="px-2 py-1.5 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-700 text-[11px] text-slate-300"
              >
                Offline
              </button>
            )}
            {isRunning && (
              <button
                type="button"
                onClick={handleCancelRequest}
                className="px-2.5 py-1.5 rounded bg-red-500/20 border border-red-500/50 text-xs text-red-200 flex items-center gap-1"
              >
                <Square className="w-3 h-3" />
                Huỷ
              </button>
            )}
          </div>

          {skillPlanA && skillPlanA.missing.length > 0 && (
            <div className="p-2 rounded bg-amber-500/10 border border-amber-500/40 text-[11px] text-amber-200 space-y-1.5">
              <div>
                Thiếu skill: {skillPlanA.missing.map((item) => getMissingSkillLabel(item, skillRegistry)).join(', ')}
              </div>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    const missingItem = skillPlanA.missing[0];
                    const requested = getMissingSkillLabel(missingItem, skillRegistry);
                    const inferred = inferSkillMetadata(requested);
                    setPendingSkillGeneration({ requested, missingItem, ...inferred });
                    setSkillDraftB(null);
                    setSkillDraftSavedB(false);
                    setLastScriptB(null);
                    setResultClipB(null);
                    setFeedbackB('');
                    setPromptB(`Tạo chuyển động: ${requested}`);
                    setMode('B');
                    props.onNotify('Đã chuyển mô tả sang Pose AI.');
                  }}
                  className="px-2 py-1 rounded bg-amber-400/20 border border-amber-400/40"
                >
                  Tạo bằng Pose AI
                </button>
                <button
                  type="button"
                  onClick={() => rebuildSkillPlanA({ ...skillPlanA, missing: [] }, skillPlanWarningsA)}
                  className="px-2 py-1 rounded bg-[#181c26] border border-slate-700 text-slate-300"
                >
                  Bỏ qua
                </button>
              </div>
            </div>
          )}

          {resultA && skillPlanA && (
            <div className="p-2.5 rounded bg-[#0f1218] border border-slate-800 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-amber-300">{resultA.clip.name}</span>
                <span className="font-mono-tabular text-[11px] text-slate-400">
                  {resultA.clip.lengthFrames}f ({(resultA.clip.lengthFrames / 30).toFixed(2)}s)
                </span>
              </div>

              {/* Timeline rows for the base sequence and overlays */}
              <div className="space-y-1">
                {(['base', 'overlay'] as const).map((layer) => {
                  const spans = resultA.spans.filter((span) => (span.layer ?? 'base') === layer);
                  if (spans.length === 0) return null;
                  return (
                    <div key={layer} className="flex items-center gap-1">
                      <span className="w-10 shrink-0 text-[9px] text-slate-500">{layer === 'base' ? 'Base' : 'Overlay'}</span>
                      <div className="relative flex-1 h-5 rounded overflow-hidden border border-slate-800 bg-[#181c26]">
                        {spans.map((span, index) => {
                          const total = Math.max(1, resultA.clip.lengthFrames);
                          const left = (span.startFrame / total) * 100;
                          const width = Math.max(3, ((span.endFrame - span.startFrame) / total) * 100);
                          return (
                            <div
                              key={span.clip + '_' + index}
                              style={{ left: left + '%', width: width + '%', backgroundColor: SEGMENT_COLORS[index % SEGMENT_COLORS.length] }}
                              title={span.clip + ': Frame ' + span.startFrame + '–' + span.endFrame}
                              className="absolute top-0 h-full px-1 flex items-center justify-center text-[9px] font-semibold text-slate-950 truncate border-r border-slate-900/40"
                            >
                              {span.clip}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>

              {editingOrderA && skillPlanA && (() => {
                const baseTrackIndex = skillPlanA.tracks.findIndex((track) => track.layer === 'base');
                const baseItems = baseTrackIndex >= 0 ? skillPlanA.tracks[baseTrackIndex].items : [];
                return (
                  <div className="space-y-1">
                    {baseItems.map((item, idx) => (
                      <div
                        key={item.skill + '_' + idx}
                        className="flex items-center justify-between px-2 py-1 rounded bg-[#181c26] border border-slate-800 text-[11px]"
                      >
                        <span className="font-mono-tabular truncate">{skillRegistry.findById(item.skill)?.name ?? item.skill}</span>
                        <div className="flex items-center gap-1">
                          <button type="button" onClick={() => handleMoveSegmentA(idx, -1)}>
                            <ArrowUp className="w-3 h-3 text-slate-400 hover:text-white" />
                          </button>
                          <button type="button" onClick={() => handleMoveSegmentA(idx, 1)}>
                            <ArrowDown className="w-3 h-3 text-slate-400 hover:text-white" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (baseItems.length <= 1) return;
                              let cursor = 0;
                              const remaining = baseItems
                                .filter((_, itemIndex) => itemIndex !== idx)
                                .map((remainingItem) => {
                                  const next = { ...remainingItem, start: Number(cursor.toFixed(3)) };
                                  cursor += remainingItem.duration;
                                  return next;
                                });
                              const tracks = skillPlanA.tracks
                                .map((track, trackIndex) => trackIndex === baseTrackIndex ? { ...track, items: remaining } : track)
                                .filter((track) => track.items.length > 0);
                              rebuildSkillPlanA({ ...skillPlanA, tracks }, skillPlanWarningsA);
                            }}
                          >
                            <Trash2 className="w-3 h-3 text-red-400" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                );
              })()}

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => props.onPreviewAuthoredClip(resultA.clip)}
                  className="flex items-center justify-center gap-1 py-1 px-2 rounded bg-[#181c26] border border-slate-700 text-xs text-slate-200"
                >
                  <Play className="w-3 h-3" />
                  Xem trước
                </button>
                <button
                  type="button"
                  onClick={() => setEditingOrderA((v) => !v)}
                  className="py-1 px-2 rounded bg-[#181c26] border border-slate-700 text-xs text-slate-200"
                >
                  {editingOrderA ? 'Xong sửa' : 'Sửa danh sách'}
                </button>
                <button
                  type="button"
                  onClick={handleRunModeA}
                  className="flex items-center justify-center gap-1 py-1 px-2 rounded bg-[#181c26] border border-slate-700 text-xs text-slate-200"
                >
                  <RefreshCw className="w-3 h-3" />
                  Thử lại
                </button>
                <button
                  type="button"
                  onClick={() => props.onAcceptAuthoredClip(resultA.clip, true)}
                  className="flex items-center justify-center gap-1 py-1 px-2 rounded bg-emerald-500 text-slate-950 font-semibold text-xs"
                >
                  <Check className="w-3 h-3" />
                  Chấp nhận
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* === MODE B === */}
      {mode === 'B' && (
        <div className="space-y-2.5">
          {!roleInfo.valid || props.skeletonType !== 'human' ? (
            <div className="p-2.5 rounded bg-red-500/10 border border-red-500/40 text-[11px] text-red-200 space-y-1">
              <div className="font-semibold flex items-center gap-1">
                <ShieldAlert className="w-3.5 h-3.5" />
                Chế độ B tạm khoá:
              </div>
              {props.skeletonType !== 'human' ? (
                <div>Hiện tại là skeleton "{props.skeletonType}". Chế độ B chỉ hỗ trợ Human.</div>
              ) : (
                <div>Thiếu vai trò xương: {roleInfo.missingRoles.join(', ')}</div>
              )}
            </div>
          ) : (
            <div className="text-[10px] text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 rounded px-2 py-1">
              BoneRoleMap Human sẵn sàng (hips: {roleInfo.map?.hips}, hand_r: {roleInfo.map?.hand_r})
            </div>
          )}

          <div className="flex flex-wrap gap-1">
            {MODE_B_CHIPS.map((c) => (
              <button
                key={c.label}
                type="button"
                onClick={() => {
                  setPromptB(c.prompt);
                  setSkillDraftB(null);
                  setSkillDraftSavedB(false);
                }}
                className="px-2 py-0.5 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-700 text-[10px] text-slate-300"
              >
                {c.label}
              </button>
            ))}
          </div>

          {pendingSkillGeneration && (
            <div className="p-2 rounded bg-emerald-500/10 border border-emerald-500/40 space-y-1.5 text-[11px]">
              <div className="text-emerald-200">
                Skill còn thiếu: <span className="font-semibold">{pendingSkillGeneration.requested}</span>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <label className="space-y-0.5 text-slate-400">
                  <span>Nhóm</span>
                  <select
                    value={pendingSkillGeneration.category}
                    onChange={(event) => {
                      setPendingSkillGeneration((current) => current ? {
                        ...current,
                        category: event.target.value as AnimSkillCategory,
                      } : current);
                      setSkillDraftB(null);
                      setSkillDraftSavedB(false);
                    }}
                    className="w-full bg-[#181c26] border border-slate-700 rounded px-2 py-1 text-slate-100"
                  >
                    <option value="gesture">Gesture</option>
                    <option value="locomotion">Locomotion</option>
                    <option value="idle">Idle</option>
                    <option value="combat">Combat</option>
                    <option value="reaction">Reaction</option>
                    <option value="emote">Emote</option>
                  </select>
                </label>
                <label className="space-y-0.5 text-slate-400">
                  <span>Vùng xương</span>
                  <select
                    value={pendingSkillGeneration.bodyMask}
                    onChange={(event) => {
                      setPendingSkillGeneration((current) => current ? {
                        ...current,
                        bodyMask: event.target.value as AnimSkillBodyMask,
                      } : current);
                      setSkillDraftB(null);
                      setSkillDraftSavedB(false);
                    }}
                    className="w-full bg-[#181c26] border border-slate-700 rounded px-2 py-1 text-slate-100"
                  >
                    <option value="full">Toàn thân</option>
                    <option value="upper">Thân trên</option>
                    <option value="lower">Thân dưới</option>
                    <option value="arm_r">Tay phải</option>
                    <option value="arm_l">Tay trái</option>
                  </select>
                </label>
              </div>
              <div className="text-[10px] field-label">3–6 pose · sửa timeline · lưu skill</div>
            </div>
          )}

          <label className="field-label block text-[10px]" htmlFor="prompt-pose-ai">
            Tư thế / hành động
          </label>
          <textarea
            id="prompt-pose-ai"
            rows={2}
            value={promptB}
            onChange={(e) => {
              setPromptB(e.target.value);
              setSkillDraftB(null);
              setSkillDraftSavedB(false);
            }}
            placeholder="vd. vẫy tay phải rồi gật đầu"
            className="w-full bg-[#181c26] border border-slate-700 rounded p-2 text-xs text-slate-100"
          />
          {(resolvedB.targets.length > 0 || resolvedB.ambiguous.length > 0 || resolvedB.unmatchedTerms.length > 0) && (
            <div className="flex flex-wrap items-center gap-1 text-[10px]">
              {resolvedB.targets.map((t) => (
                <span key={t.groupId} className="rounded border border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0.5 text-emerald-200">
                  {t.name} · {t.boneIds.length}b
                </span>
              ))}
              {resolvedB.targets.length > 0 && (resolvedB.motionIntent.hasWind || resolvedB.motionIntent.swing || resolvedB.motionIntent.flap) && (
                <button
                  type="button"
                  disabled={isRunning}
                  onClick={() => void handleSolveSecondaryMotionB()}
                  className="rounded border border-cyan-500/40 bg-cyan-500/15 px-1.5 py-0.5 text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-40"
                >
                  Sinh chuyển động phụ
                </button>
              )}
              {resolvedB.ambiguous.map((a) => (
                <span key={a.queryTerm} className="rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-amber-200">
                  {a.reason}
                </span>
              ))}
              {resolvedB.unmatchedTerms.length > 0 && (
                <span className="text-slate-500">Không có nhóm: {resolvedB.unmatchedTerms.join(', ')}</span>
              )}
            </div>
          )}

          <div className="grid grid-cols-2 gap-2 text-[11px]">
            <label className="space-y-0.5">
              <span className="text-slate-400">Độ dài: {lengthFramesB}f</span>
              <input
                type="range"
                min={12}
                max={300}
                value={lengthFramesB}
                onChange={(e) => {
                  setLengthFramesB(Number(e.target.value));
                  if (pendingSkillGeneration) {
                    setSkillDraftB(null);
                    setSkillDraftSavedB(false);
                  }
                }}
                className="w-full accent-amber-500"
              />
            </label>
            <label className="space-y-0.5">
              <span className="text-slate-400">Cường độ: {intensityB.toFixed(1)}x</span>
              <input
                type="range"
                min={0.5}
                max={1.5}
                step={0.1}
                value={intensityB}
                onChange={(e) => setIntensityB(Number(e.target.value))}
                className="w-full accent-amber-500"
              />
            </label>
          </div>

          <label className="flex items-center justify-between text-xs text-slate-300 cursor-pointer">
            <span>Khớp vòng lặp (Loop)</span>
            <input
              type="checkbox"
              checked={loopB}
              onChange={(e) => {
                setLoopB(e.target.checked);
                if (pendingSkillGeneration) {
                  setSkillDraftB(null);
                  setSkillDraftSavedB(false);
                }
              }}
              className="accent-amber-500"
            />
          </label>

          <div className="flex gap-1.5">
            <button
              type="button"
              disabled={isRunning || !isProviderReady || !roleInfo.valid || props.skeletonType !== 'human'}
              onClick={() => handleRunModeB(false)}
              className="flex-1 flex items-center justify-center gap-1.5 py-1.5 px-3 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 font-semibold text-xs"
            >
              <Wand2 className="w-3.5 h-3.5" />
              {isRunning ? 'Đang sinh Pose...' : 'Tạo'}
            </button>
            {isRunning && (
              <button
                type="button"
                onClick={handleCancelRequest}
                className="px-2.5 py-1.5 rounded bg-red-500/20 border border-red-500/50 text-xs text-red-200"
              >
                Huỷ
              </button>
            )}
          </div>

          {/* Local offline quick preview of a sample PoseScript if user wants to verify PoseSolver */}
          {roleInfo.valid && props.skeleton && props.skeletonType === 'human' && (
            <button
              type="button"
              onClick={() => {
                const solved = solvePoseScriptToAuthoredClip({
                  script: SAMPLE_POSE_SCRIPTS.wave,
                  skeleton: props.skeleton!,
                  roleMap: roleInfo.map!,
                  bindPose: props.bindPose,
                  intensity: intensityB,
                });
                setLastScriptB(SAMPLE_POSE_SCRIPTS.wave);
                setResultClipB(solved.clip);
                setSkillDraftB(null);
                setSkillDraftSavedB(false);
                setAiWarnings(solved.warnings);
                props.onPreviewAuthoredClip(solved.clip);
              }}
              className="w-full py-1 px-2 rounded bg-[#181c26] border border-slate-700 text-[11px] text-slate-300"
            >
              Thử bộ giải PoseSolver với kịch bản mẫu (Offline)
            </button>
          )}

          {resultClipB && (
            <div className="p-2.5 rounded bg-[#0f1218] border border-slate-800 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-amber-300">{resultClipB.name}</span>
                <span className="font-mono-tabular text-[11px] text-slate-400">
                  {resultClipB.lengthFrames}f
                </span>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => props.onPreviewAuthoredClip(resultClipB)}
                  className="py-1 px-2 rounded bg-[#181c26] border border-slate-700 text-xs text-slate-200"
                >
                  Xem trước
                </button>
                <button
                  type="button"
                  onClick={() => {
                    props.onAcceptAuthoredClip(resultClipB, false, Boolean(skillDraftB));
                    if (skillDraftB) {
                      setSkillDraftTimelineAcceptedB(true);
                      if (skillDraftSavedB) {
                        setSavedSkillTimelineFingerprintB(JSON.stringify(resultClipB));
                      }
                    }
                  }}
                  className="py-1 px-2 rounded bg-emerald-500 text-slate-950 font-semibold text-xs"
                >
                  {skillDraftB ? 'Chấp nhận để sửa timeline' : 'Chấp nhận'}
                </button>
              </div>
              {skillDraftB && (
                <button
                  type="button"
                  disabled={skillDraftAlreadySavedForCurrentTimeline}
                  onClick={() => {
                    try {
                      let skillToSave = skillDraftB;
                      const timelineWasEdited = skillDraftTimelineAcceptedB &&
                        currentAuthoredClipFingerprint !== JSON.stringify(resultClipB);
                      if (timelineWasEdited && props.skeleton && roleInfo.map) {
                        const editedScript = authoredClipToPoseScript({
                          clip: props.currentAuthoredClip,
                          skeleton: props.skeleton,
                          roleMap: roleInfo.map,
                          bindPose: props.bindPose,
                          name: skillDraftB.name,
                          loop: skillDraftB.loop,
                          keyCount: skillDraftB.source.type === 'poses' ? skillDraftB.source.keys.length : 3,
                        });
                        const maskedScript = filterPoseScriptByBodyMask(editedScript, skillDraftB.bodyMask);
                        skillToSave = {
                          ...skillDraftB,
                          duration: editedScript.lengthFrames / 30,
                          source: { type: 'poses', keys: maskedScript.keys },
                        };
                      }
                      if (!validateAnimSkill(skillToSave)) {
                        throw new Error('Pose trên timeline chưa tạo được AnimSkill hợp lệ.');
                      }
                      props.onUpdateAnimationSkills([
                        ...(props.animationSkills ?? []).filter((skill) => skill.id !== skillToSave.id),
                        skillToSave,
                      ]);
                      setSkillPlanA((current) => current ? {
                        ...current,
                        missing: current.missing.filter((item) => item !== pendingSkillGeneration?.missingItem),
                      } : current);
                      setSkillDraftSavedB(true);
                      setSavedSkillTimelineFingerprintB(
                        skillDraftTimelineAcceptedB ? currentAuthoredClipFingerprint : null
                      );
                      setPendingSkillGeneration(null);
                      props.onNotify(timelineWasEdited
                        ? `Đã lưu skill "${skillToSave.name}" cùng chỉnh sửa từ timeline.`
                        : `Đã lưu skill "${skillToSave.name}" vào Animation Skill Library của project.`);
                    } catch (error) {
                      setAiError(error instanceof Error ? error.message : 'Không lưu được skill từ timeline.');
                    }
                  }}
                  className="w-full flex items-center justify-center gap-1 py-1.5 px-2 rounded bg-emerald-500 text-slate-950 font-semibold text-xs disabled:opacity-60"
                >
                  <Check className="w-3 h-3" />
                  {skillDraftAlreadySavedForCurrentTimeline
                    ? 'Đã lưu vào thư viện'
                    : skillDraftTimelineAcceptedB
                      ? 'Lưu chỉnh sửa timeline vào thư viện'
                      : 'Lưu vào thư viện skill'}
                </button>
              )}
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={feedbackB}
                  onChange={(e) => setFeedbackB(e.target.value)}
                  placeholder="Góp ý (vd: giơ tay cao hơn)..."
                  className="flex-1 bg-[#181c26] border border-slate-700 rounded px-2 py-1 text-[11px]"
                />
                <button
                  type="button"
                  disabled={!isProviderReady || !feedbackB.trim() || isRunning}
                  onClick={() => handleRunModeB(true)}
                  className="px-2 py-1 rounded bg-[#181c26] border border-slate-700 text-[11px] text-amber-300 disabled:opacity-40"
                >
                  Thử lại
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* === MODE C === */}
      {mode === 'C' && (
        <div className="space-y-2.5">
          <label className="block space-y-1">
            <span className="text-[10px] text-slate-400">Clip nguồn</span>
            <select
              value={sourceC}
              onChange={(e) => setSourceC(e.target.value)}
              className="w-full bg-[#181c26] border border-slate-700 rounded px-2 py-1 text-xs"
            >
              <option value="__current__">
                Clip đang sửa ({props.currentAuthoredClip.name})
              </option>
              {props.libraryClips.map((c) => (
                <option key={c.name} value={c.name}>
                  Thư viện: {c.name} (sẽ tạo bản sao sửa được)
                </option>
              ))}
            </select>
          </label>

          <label className="field-label block text-[10px]" htmlFor="prompt-edit-clip">
            Yêu cầu chỉnh sửa
          </label>
          <textarea
            id="prompt-edit-clip"
            rows={2}
            value={promptC}
            onChange={(e) => setPromptC(e.target.value)}
            placeholder="vd. chém nhanh hơn, thêm đà trước đòn"
            className="w-full bg-[#181c26] border border-slate-700 rounded p-2 text-xs text-slate-100"
          />

          <div className="flex gap-1.5">
            <button
              type="button"
              disabled={isRunning || !isProviderReady || !promptC.trim()}
              onClick={handleRunModeC}
              className="flex-1 py-1.5 px-3 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 font-semibold text-xs"
            >
              {isRunning ? 'Đang tạo EditPlan...' : 'Phân tích lệnh chỉnh'}
            </button>
            {isRunning && (
              <button
                type="button"
                onClick={handleCancelRequest}
                className="px-2.5 py-1.5 rounded bg-red-500/20 border border-red-500/50 text-xs text-red-200"
              >
                Huỷ
              </button>
            )}
          </div>

          {opsC.length > 0 && beforeClipC && afterClipC && (
            <div className="p-2.5 rounded bg-[#0f1218] border border-slate-800 space-y-2">
              <div className="text-[11px] font-semibold text-slate-200">
                Kế hoạch chỉnh sửa (bỏ tick để loại thao tác):
              </div>
              <div className="space-y-1">
                {opsC.map((item, i) => (
                  <label
                    key={i}
                    className="flex items-start gap-2 text-[11px] text-slate-300 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={item.checked}
                      onChange={() => handleToggleOpC(i)}
                      className="accent-amber-500 mt-0.5"
                    />
                    <span>{describeEditOp(item.op)}</span>
                  </label>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    const nextShow = !showingAfterC;
                    setShowingAfterC(nextShow);
                    props.onPreviewAuthoredClip(nextShow ? afterClipC : beforeClipC);
                  }}
                  className="py-1 px-2 rounded bg-[#181c26] border border-slate-700 text-xs text-slate-200"
                >
                  Đang xem: {showingAfterC ? 'Sau sửa' : 'Trước sửa'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    props.onApplyEditPlanUndoable(afterClipC, 'Áp dụng EditPlan AI');
                    setOpsC([]);
                  }}
                  className="py-1 px-2 rounded bg-emerald-500 text-slate-950 font-semibold text-xs"
                >
                  Áp dụng (1 Undo)
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* === MODE D: OFFLINE COMBAT ANNOTATION === */}
      {mode === 'D' && (
        <div className="space-y-2.5">
          <div className="text-[10px] text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 rounded px-2 py-1">
            Chế độ D hoạt động hoàn toàn OFFLINE (không cần API key).
          </div>

          <label className="block space-y-1">
            <span className="text-[10px] text-slate-400">Clip cần gợi ý Combat</span>
            <select
              value={targetClipD}
              onChange={(e) => setTargetClipD(e.target.value)}
              className="w-full bg-[#181c26] border border-slate-700 rounded px-2 py-1 text-xs"
            >
              <option value="__current__">
                Clip đang tạo ({props.currentAuthoredClip.name})
              </option>
              {props.libraryClips.map((c) => (
                <option key={c.name} value={c.name}>
                  {c.name} ({c.duration.toFixed(2)}s)
                </option>
              ))}
            </select>
          </label>

          <div className="grid grid-cols-2 gap-2 text-[11px]">
            <label className="space-y-0.5">
              <span className="text-slate-400">
                Ngưỡng Active: {Math.round(optsD.activeRatio * 100)}%
              </span>
              <input
                type="range"
                min={0.3}
                max={0.9}
                step={0.05}
                value={optsD.activeRatio}
                onChange={(e) =>
                  setOptsD((p) => ({ ...p, activeRatio: Number(e.target.value) }))
                }
                className="w-full accent-amber-500"
              />
            </label>
            <label className="space-y-0.5">
              <span className="text-slate-400">Radius Hitbox: {optsD.hitboxRadius}m</span>
              <input
                type="range"
                min={0.06}
                max={0.45}
                step={0.02}
                value={optsD.hitboxRadius}
                onChange={(e) =>
                  setOptsD((p) => ({ ...p, hitboxRadius: Number(e.target.value) }))
                }
                className="w-full accent-amber-500"
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => setOptsD((p) => ({ ...p, presetTier: 'light' }))}
              className={`py-1 rounded text-xs border ${
                optsD.presetTier === 'light'
                  ? 'bg-amber-500 text-slate-950 font-semibold border-amber-500'
                  : 'bg-[#181c26] border-slate-700 text-slate-300'
              }`}
            >
              Đòn Nhẹ (Light)
            </button>
            <button
              type="button"
              onClick={() => setOptsD((p) => ({ ...p, presetTier: 'heavy' }))}
              className={`py-1 rounded text-xs border ${
                optsD.presetTier === 'heavy'
                  ? 'bg-amber-500 text-slate-950 font-semibold border-amber-500'
                  : 'bg-[#181c26] border-slate-700 text-slate-300'
              }`}
            >
              Đòn Nặng (Heavy)
            </button>
          </div>

          <button
            type="button"
            onClick={handleRunModeD}
            className="w-full py-1.5 px-3 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs"
          >
            Phân tích tốc độ & Gợi ý Combat
          </button>

          {draftD && draftD.found && draftD.moveDraft && (
            <div className="p-2.5 rounded bg-[#0f1218] border border-slate-800 space-y-2 text-[11px]">
              <div className="font-semibold text-amber-300">{draftD.moveDraft.name}</div>
              {draftD.suggestedDescription && (
                <div className="text-slate-400 italic">{draftD.suggestedDescription}</div>
              )}
              <div className="grid grid-cols-3 gap-1 font-mono-tabular text-center bg-[#181c26] p-1.5 rounded border border-slate-800">
                <div>
                  <div className="text-[9px] text-slate-400">Startup</div>
                  <div>{draftD.startupEnd.toFixed(2)}s</div>
                </div>
                <div>
                  <div className="text-[9px] text-red-400">Active</div>
                  <div>{draftD.activeEnd.toFixed(2)}s</div>
                </div>
                <div>
                  <div className="text-[9px] text-cyan-300">Cancel</div>
                  <div>{draftD.cancelStart.toFixed(2)}s</div>
                </div>
              </div>
              <div className="text-slate-400">
                Đỉnh vận tốc: Frame {draftD.peakFrame} ({draftD.peakSpeed} m/s) ·{' '}
                {draftD.vfxBindingsDraft.length} VFX
                {draftD.hipDropDetected ? ' (có Shockwave tụt hông)' : ''}
              </div>
              <div className="grid grid-cols-3 gap-1">
                <button
                  type="button"
                  onClick={() => props.onApplyCombatDraft(draftD, 'all')}
                  className="py-1 px-1.5 rounded bg-emerald-500 text-slate-950 font-semibold"
                >
                  Áp dụng tất cả
                </button>
                <button
                  type="button"
                  onClick={() => props.onApplyCombatDraft(draftD, 'move_only')}
                  className="py-1 px-1.5 rounded bg-[#181c26] border border-slate-700 text-slate-200"
                >
                  Chỉ Move
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDraftD(null);
                    props.onUpdateCombatDraft(null);
                  }}
                  className="py-1 px-1.5 rounded bg-red-500/15 border border-red-500/40 text-red-200"
                >
                  Bỏ
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Preview "Dữ liệu sẽ gửi" (Cost & Privacy Guard) */}
      {previewPayload && (
        <div className="space-y-1">
          <button
            type="button"
            onClick={() => setShowPayloadPreview((v) => !v)}
            className="flex items-center gap-1 text-[10px] text-slate-400 hover:text-slate-200"
          >
            <Eye className="w-3 h-3" />
            Dữ liệu sẽ gửi (~{previewPayload.estimatedTokens} tokens, không gửi mesh/key)
          </button>
          {showPayloadPreview && (
            <pre className="max-h-28 overflow-auto p-2 rounded bg-[#0b0d10] border border-slate-800 text-[10px] font-mono-tabular text-slate-400 whitespace-pre-wrap">
              {previewPayload.user}
            </pre>
          )}
        </div>
      )}

      {/* Errors & Warnings */}
      {aiError && (
        <div className="p-2 rounded bg-red-500/10 border border-red-500/50 text-[11px] text-red-200 space-y-1.5">
          <div>{aiError}</div>
          {aiErrorDetails && (
            <details className="text-[10px] text-red-300/90">
              <summary className="cursor-pointer select-none underline hover:text-red-100">
                Chi tiết lỗi
              </summary>
              <div className="mt-1 p-1.5 rounded bg-[#0b0d10] border border-red-500/30 font-mono-tabular space-y-0.5 break-words">
                {aiErrorDetails.host && <div>Host: {aiErrorDetails.host}</div>}
                {aiErrorDetails.status !== undefined && (
                  <div>HTTP Status: {aiErrorDetails.status}</div>
                )}
                {aiErrorDetails.finishReason && (
                  <div>finishReason: {aiErrorDetails.finishReason}</div>
                )}
                {aiErrorDetails.blockReason && (
                  <div>blockReason: {aiErrorDetails.blockReason}</div>
                )}
                {aiErrorDetails.rawSnippet && (
                  <div className="whitespace-pre-wrap text-slate-300">
                    Raw (300 ký tự đầu):{' '}
                    {redactSensitiveText(
                      aiErrorDetails.rawSnippet,
                      settings.provider === 'anthropic' ? settings.apiKey : undefined
                    )}
                  </div>
                )}
              </div>
            </details>
          )}
        </div>
      )}
      {aiWarnings.length > 0 && (
        <div className="p-2 rounded bg-amber-500/10 border border-amber-500/40 text-[11px] text-amber-200 space-y-0.5">
          {aiWarnings.map((w, i) => (
            <div key={i} className="flex items-start gap-1">
              <AlertTriangle className="w-3 h-3 shrink-0 mt-0.5" />
              <span>{w}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
