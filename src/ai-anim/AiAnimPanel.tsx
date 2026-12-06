import React, { useMemo, useRef, useState } from 'react';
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
import { buildThreeAnimationClip } from '../animator/ClipBuilder';
import type { BoneNamingMode } from '../combat/types';
import { buildPreviewPayload, runValidatedLlmPipeline } from './AiRequestPipeline';
import { resolveHumanBoneRoleMap } from './BoneRoleMap';
import { bakeEditListToAuthoredClip, type SequencedSegmentSpan } from './ClipSequencer';
import { analyzeClipForCombat, DEFAULT_COMBAT_ANALYSIS_OPTIONS } from './CombatAnalyzer';
import {
  applyEditPlan,
  describeEditOp,
  EDIT_PLAN_JSON_SCHEMA,
  threeClipToAuthoredClip,
  validateEditPlan,
} from './EditPlan';
import {
  buildKeywordFallbackEditList,
  buildLibraryCatalog,
  EDIT_LIST_JSON_SCHEMA,
  searchLibraryClips,
  validateEditList,
} from './LibraryRetrieval';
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
  buildPoseScriptSystemPrompt,
  POSE_SCRIPT_JSON_SCHEMA,
  SAMPLE_POSE_SCRIPTS,
  validatePoseScript,
} from './PoseScript';
import { solvePoseScriptToAuthoredClip } from './PoseSolver';
import {
  AI_HARD_LIMITS,
  type AiPreviewPayload,
  type AiSettings,
  type CombatAnalysisOptions,
  type CombatAnnotationDraft,
  type EditList,
  type EditOp,
  type EditPlan,
  type GeminiErrorDetails,
  type LlmProviderId,
  type PoseScript,
} from './types';

export type AiModeId = 'A' | 'B' | 'C' | 'D';

interface AiAnimPanelProps {
  skeleton: THREE.Skeleton | null;
  skeletonType: string;
  bindPose: PoseSnapshotMap;
  libraryClips: THREE.AnimationClip[];
  currentAuthoredClip: AuthoredClip;
  boneNaming: BoneNamingMode;
  tipParentBoneName?: string;
  tipLocalOffset?: [number, number, number];
  onPreviewAuthoredClip: (clip: AuthoredClip) => void;
  onAcceptAuthoredClip: (clip: AuthoredClip, saveToLibrary?: boolean) => void;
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
  const [showSettings, setShowSettings] = useState(false);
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

  // Mode A state
  const [promptA, setPromptA] = useState('đi bộ rồi dừng lại vẫy tay');
  const [sameSkeletonOnly, setSameSkeletonOnly] = useState(true);
  const [editListA, setEditListA] = useState<EditList | null>(null);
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

  const isProviderReady =
    settings.provider === 'gemini' ? true : settings.apiKey.trim().length > 0;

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

  const catalog = useMemo(
    () => buildLibraryCatalog(props.libraryClips, props.skeletonType, true),
    [props.libraryClips, props.skeletonType]
  );

  const handleCancelRequest = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setIsRunning(false);
  };

  // === MODE A: LIBRARY RETRIEVAL & SEQUENCE ===
  const rebuildSequenceA = (el: EditList) => {
    const baked = bakeEditListToAuthoredClip({
      editList: el,
      libraryClips: props.libraryClips,
      bindPose: props.bindPose,
    });
    setEditListA(el);
    setResultA(baked);
    setAiWarnings(baked.warnings);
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

  const handleRunModeA = async () => {
    clearErrors();
    const candidates = searchLibraryClips(
      promptA,
      catalog,
      sameSkeletonOnly ? props.skeletonType : undefined,
      AI_HARD_LIMITS.MAX_CATALOG_CLIPS
    );
    if (candidates.length === 0) {
      setAiError('Không tìm thấy clip nào phù hợp trong thư viện.');
      return;
    }

    const provider = createLlmProvider(settings);
    const systemPrompt =
      'Bạn là bộ ghép animation từ thư viện. Chỉ chọn tên clip có trong danh sách ứng viên, xuất EditList JSON hợp lệ.';
    const userPrompt = `Yêu cầu: "${promptA}"\nGiới hạn tổng thời lượng <= ${settings.maxLengthSec}s.\nDanh sách clip ứng viên (tối đa 40):\n${JSON.stringify(
      candidates.map((c) => ({ name: c.name, duration: c.duration, tags: c.tags }))
    )}`;
    setPreviewPayload(buildPreviewPayload(systemPrompt, userPrompt));

    if (!provider) {
      const fallback = buildKeywordFallbackEditList(promptA, candidates, settings.maxLengthSec);
      try {
        rebuildSequenceA(fallback);
        props.onNotify('Đang dùng chế độ ghép từ khoá offline.');
      } catch (err) {
        setAiError((err as Error).message);
      }
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setIsRunning(true);
    try {
      const res = await runValidatedLlmPipeline<EditList>({
        provider,
        system: systemPrompt,
        user: userPrompt,
        schema: EDIT_LIST_JSON_SCHEMA,
        validate: (raw) => validateEditList(raw, candidates, settings.maxLengthSec),
        externalSignal: controller.signal,
      });
      if (!res.ok || !res.data) {
        setAiError(res.errors.join(' '));
        setAiErrorDetails(res.errorDetails ?? null);
        return;
      }
      rebuildSequenceA(res.data);
      props.onNotify(res.retried ? 'Đã tạo chuỗi clip (sau 1 lần tự sửa JSON).' : 'Đã tạo chuỗi clip AI.');
    } catch (err) {
      setAiError((err as Error).message);
      setAiErrorDetails(null);
    } finally {
      setIsRunning(false);
      abortRef.current = null;
    }
  };

  const handleMoveSegmentA = (idx: number, dir: -1 | 1) => {
    if (!editListA) return;
    const target = idx + dir;
    if (target < 0 || target >= editListA.segments.length) return;
    const nextSegs = [...editListA.segments];
    const tmp = nextSegs[idx];
    nextSegs[idx] = nextSegs[target];
    nextSegs[target] = tmp;
    rebuildSequenceA({ ...editListA, segments: nextSegs });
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
      const res = await runValidatedLlmPipeline<PoseScript>({
        provider,
        system: systemPrompt,
        user: userPrompt,
        schema: POSE_SCRIPT_JSON_SCHEMA,
        validate: validatePoseScript,
        maxTokens: AI_HARD_LIMITS.POSE_MAX_TOKENS,
        externalSignal: controller.signal,
      });
      if (!res.ok || !res.data) {
        setAiError(res.errors.join(' '));
        setAiErrorDetails(res.errorDetails ?? null);
        return;
      }

      const solved = solvePoseScriptToAuthoredClip({
        script: res.data,
        skeleton: props.skeleton,
        roleMap: roleInfo.map,
        bindPose: props.bindPose,
        intensity: intensityB,
      });
      setLastScriptB(res.data);
      setResultClipB(solved.clip);
      setAiWarnings(solved.warnings);
      props.onPreviewAuthoredClip(solved.clip);
      props.onNotify(`Đã giải pose AI (${res.data.keys.length} key thô).`);
    } catch (err) {
      setAiError((err as Error).message);
      setAiErrorDetails(null);
    } finally {
      setIsRunning(false);
      abortRef.current = null;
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
          <textarea
            rows={2}
            value={promptA}
            onChange={(e) => setPromptA(e.target.value)}
            placeholder="Ví dụ: đi bộ rồi dừng lại vẫy tay..."
            className="w-full bg-[#181c26] border border-slate-700 rounded p-2 text-xs text-slate-100"
          />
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
                onClick={() => {
                  setAiError(null);
                  setAiWarnings([]);
                  const candidates = searchLibraryClips(
                    promptA,
                    catalog,
                    sameSkeletonOnly ? props.skeletonType : undefined,
                    AI_HARD_LIMITS.MAX_CATALOG_CLIPS
                  );
                  if (candidates.length === 0) {
                    setAiError('Không tìm thấy clip nào phù hợp trong thư viện.');
                    return;
                  }
                  const fallback = buildKeywordFallbackEditList(
                    promptA,
                    candidates,
                    settings.maxLengthSec
                  );
                  rebuildSequenceA(fallback);
                  props.onNotify('Đã ghép bằng từ khoá offline.');
                }}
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

          {resultA && editListA && (
            <div className="p-2.5 rounded bg-[#0f1218] border border-slate-800 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-amber-300">{resultA.clip.name}</span>
                <span className="font-mono-tabular text-[11px] text-slate-400">
                  {resultA.clip.lengthFrames}f ({(resultA.clip.lengthFrames / 30).toFixed(2)}s)
                </span>
              </div>

              {/* Mini Timeline Colored Blocks */}
              <div className="flex h-6 rounded overflow-hidden border border-slate-800 bg-[#181c26]">
                {resultA.spans.map((sp, i) => {
                  const pct = Math.max(
                    8,
                    ((sp.endFrame - sp.startFrame) / Math.max(1, resultA.clip.lengthFrames)) * 100
                  );
                  return (
                    <div
                      key={`${sp.clip}_${i}`}
                      style={{ width: `${pct}%`, backgroundColor: SEGMENT_COLORS[i % SEGMENT_COLORS.length] }}
                      title={`${sp.clip}: Frame ${sp.startFrame}–${sp.endFrame}`}
                      className="h-full px-1 flex items-center justify-center text-[10px] font-semibold text-slate-950 truncate border-r border-slate-900/40"
                    >
                      {sp.clip}
                    </div>
                  );
                })}
              </div>

              {editingOrderA && (
                <div className="space-y-1">
                  {editListA.segments.map((seg, idx) => (
                    <div
                      key={idx}
                      className="flex items-center justify-between px-2 py-1 rounded bg-[#181c26] border border-slate-800 text-[11px]"
                    >
                      <span className="font-mono-tabular truncate">{seg.clip}</span>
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
                            if (editListA.segments.length <= 1) return;
                            rebuildSequenceA({
                              ...editListA,
                              segments: editListA.segments.filter((_, i) => i !== idx),
                            });
                          }}
                        >
                          <Trash2 className="w-3 h-3 text-red-400" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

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
                onClick={() => setPromptB(c.prompt)}
                className="px-2 py-0.5 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-700 text-[10px] text-slate-300"
              >
                {c.label}
              </button>
            ))}
          </div>

          <textarea
            rows={2}
            value={promptB}
            onChange={(e) => setPromptB(e.target.value)}
            placeholder="Mô tả tư thế/hành động nhân vật Human..."
            className="w-full bg-[#181c26] border border-slate-700 rounded p-2 text-xs text-slate-100"
          />

          <div className="grid grid-cols-2 gap-2 text-[11px]">
            <label className="space-y-0.5">
              <span className="text-slate-400">Độ dài: {lengthFramesB}f</span>
              <input
                type="range"
                min={12}
                max={300}
                value={lengthFramesB}
                onChange={(e) => setLengthFramesB(Number(e.target.value))}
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
              onChange={(e) => setLoopB(e.target.checked)}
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
                  onClick={() => props.onAcceptAuthoredClip(resultClipB, false)}
                  className="py-1 px-2 rounded bg-emerald-500 text-slate-950 font-semibold text-xs"
                >
                  Chấp nhận
                </button>
              </div>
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
            <span className="text-[10px] text-slate-400">Clip nguồn để chỉnh sửa</span>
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

          <textarea
            rows={2}
            value={promptC}
            onChange={(e) => setPromptC(e.target.value)}
            placeholder="Ví dụ: làm đòn chém nhanh hơn và có đà trước khi chém..."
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
