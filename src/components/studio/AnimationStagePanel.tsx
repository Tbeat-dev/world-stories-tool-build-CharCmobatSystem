import React, { useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import {
  Check,
  Copy,
  Edit3,
  Film,
  Layers,
  Play,
  Plus,
  RefreshCw,
  Scissors,
  Search,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
} from 'lucide-react';
import AnimatedList from '../reactbits/AnimatedList/AnimatedList';
import SpotlightCard from '../reactbits/SpotlightCard/SpotlightCard';
import ShinyText from '../reactbits/ShinyText/ShinyText';
import type { AuthoredClip, PoseSnapshotMap } from '../../animator/types';
import { buildThreeAnimationClip } from '../../animator/ClipBuilder';
import { normalizeClipName } from '../../combat/combatMath';
import { resolveHumanBoneRoleMap } from '../../ai-anim/BoneRoleMap';
import { runValidatedLlmPipeline } from '../../ai-anim/AiRequestPipeline';
import { createLlmProvider, loadAiSettings } from '../../ai-anim/LlmProvider';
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
} from '../../ai-anim/PoseScript';
import { solvePoseScriptToAuthoredClip } from '../../ai-anim/PoseSolver';
import { AI_HARD_LIMITS, type PoseScript } from '../../ai-anim/types';
import type {
  AnimClip,
  AnimClipEvent,
  AnimClipEventType,
  ClipUsageSummary,
} from '../../store/projectTypes';
import { SafeDeleteModal } from './SafeDeleteModal';

interface AnimationStagePanelProps {
  characterId: string;
  skeleton: THREE.Skeleton | null;
  skeletonType: string;
  bindPose: PoseSnapshotMap;
  clips: AnimClip[];
  aiDrafts: AnimClip[];
  selectedClipId: string | null;
  inspectUsage: (clipId: string) => ClipUsageSummary;
  onSelectClip: (clipId: string) => void;
  onPreviewClip: (clip: AnimClip) => void;
  onRenameClip: (clipId: string, nextName: string) => void;
  onDuplicateClip: (clipId: string) => void;
  onUpdateClipMeta: (
    clipId: string,
    patch: Partial<Pick<AnimClip, 'loop' | 'speed' | 'fps' | 'tags' | 'events' | 'needsCheck'>>
  ) => void;
  onTrimClip: (clipId: string, startSec: number, endSec: number) => void;
  onDeleteClipWithResolution: (
    clipId: string,
    resolution: { mode: 'replace'; replacementClipId: string } | { mode: 'detach' }
  ) => void;
  onDeleteClipImmediate: (clipId: string) => void;
  onImportClipFile: (file: File) => Promise<{
    matchedTracks: number;
    totalTracks: number;
    clipNames: string[];
    warnings: string[];
  }>;
  onCreateAiDraft: (authored: AuthoredClip, prompt: string) => void;
  onAcceptAiDraft: (draftId: string) => void;
  onDiscardAiDraft: (draftId: string) => void;
  onPreviewAuthoredClip: (clip: AuthoredClip) => void;
  onOpenManualComposer: () => void;
  onNotify: (msg: string) => void;
}

const SOURCE_LABELS: Record<AnimClip['source'], string> = {
  ai: 'AI',
  imported: 'Nhập',
  manual: 'Thủ công',
};

export const AnimationStagePanel: React.FC<AnimationStagePanelProps> = (props) => {
  const [libraryTab, setLibraryTab] = useState<'library' | 'drafts'>('library');
  const [showAiGenerator, setShowAiGenerator] = useState(false);
  const [aiPrompt, setAiPrompt] = useState('Vung kiếm ngang bằng tay phải từ phải sang trái');
  const [aiLengthFrames, setAiLengthFrames] = useState(36);
  const [aiLoop, setAiLoop] = useState(false);
  const [aiRunning, setAiRunning] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [search, setSearch] = useState('');
  const [sourceFilter, setSourceFilter] = useState<'all' | AnimClip['source']>('all');
  const [tagFilter, setTagFilter] = useState<string>('all');
  const [importReport, setImportReport] = useState<{
    matchedTracks: number;
    totalTracks: number;
    clipNames: string[];
    warnings: string[];
  } | null>(null);

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [trimStart, setTrimStart] = useState(0);
  const [trimEnd, setTrimEnd] = useState(0.5);
  const [newEventFrame, setNewEventFrame] = useState(10);
  const [newEventType, setNewEventType] = useState<AnimClipEventType>('hitboxOn');
  const [newEventRefId, setNewEventRefId] = useState('');

  const [deleteTargetUsage, setDeleteTargetUsage] = useState<ClipUsageSummary | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const c of props.clips) {
      for (const t of c.tags) set.add(t);
    }
    return Array.from(set).sort();
  }, [props.clips]);

  const filteredClips = useMemo(() => {
    const q = search.trim().toLowerCase();
    return props.clips.filter((c) => {
      if (sourceFilter !== 'all' && c.source !== sourceFilter) return false;
      if (tagFilter !== 'all' && !c.tags.includes(tagFilter)) return false;
      if (q && !c.name.toLowerCase().includes(q) && !c.tags.some((t) => t.toLowerCase().includes(q))) {
        return false;
      }
      return true;
    });
  }, [props.clips, search, sourceFilter, tagFilter]);

  const selectedClip = useMemo(
    () => props.clips.find((c) => c.id === props.selectedClipId) ?? props.clips[0] ?? null,
    [props.clips, props.selectedClipId]
  );

  // Sync trim range defaults when selectedClip changes
  React.useEffect(() => {
    if (!selectedClip) return;
    setTrimStart(0);
    setTrimEnd(Number(selectedClip.duration.toFixed(2)));
  }, [selectedClip?.id, selectedClip?.duration]);

  const handleGenerateAiDraft = async (promptText: string, offlineSample = false) => {
    setAiError(null);
    if (!props.skeleton) {
      setAiError('Chưa có skeleton để tạo animation.');
      return;
    }
    const roleInfo = resolveHumanBoneRoleMap(props.skeleton);
    if (props.skeletonType !== 'human' || !roleInfo.valid || !roleInfo.map) {
      setAiError(
        `Chưa hỗ trợ sinh AI trực tiếp cho skeleton "${props.skeletonType}" (thiếu: ${roleInfo.missingRoles.join(', ')}). Hãy dùng Ghép thủ công.`
      );
      return;
    }

    if (offlineSample) {
      const solved = solvePoseScriptToAuthoredClip({
        script: SAMPLE_POSE_SCRIPTS.wave,
        skeleton: props.skeleton,
        roleMap: roleInfo.map,
        bindPose: props.bindPose,
        intensity: 1,
      });
      const clip: AuthoredClip = {
        ...solved.clip,
        name: normalizeClipName(promptText.slice(0, 28) || 'AI_Wave_Draft'),
      };
      props.onCreateAiDraft(clip, promptText || 'Mẫu Offline PoseSolver');
      props.onPreviewAuthoredClip(clip);
      setLibraryTab('drafts');
      return;
    }

    const settings = loadAiSettings();
    const provider = createLlmProvider(settings);
    if (!provider) {
      setAiError(
        'Chưa cấu hình API key AI (Anthropic) hoặc chuyển sang Gemini trong Ghép thủ công → AI Cài đặt. Bạn vẫn có thể dùng "Tạo mẫu AI (Offline)" để thử luồng Bản nháp.'
      );
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setAiRunning(true);
    const timeoutTimer = window.setTimeout(() => controller.abort(), 30_000);

    try {
      const systemPrompt = buildPoseScriptSystemPrompt();
      const baseUser = `Mô tả hành động: "${promptText}"\nlengthFrames mong muốn: ${aiLengthFrames} (30 FPS), loop: ${aiLoop}, inPlace: true.`;
      const segments = planPoseScriptSegments(aiLengthFrames);
      const generatedSegments: Array<{ startFrame: number; script: PoseScript }> = [];
      let prevEnd: ReturnType<typeof getPoseScriptEndPose> | undefined;

      for (const segment of segments) {
        const segmentUser = buildPoseScriptSegmentUserPrompt(
          baseUser,
          segment,
          segments.length,
          aiLoop,
          prevEnd
        );
        const res = await runValidatedLlmPipeline<PoseScript>({
          provider,
          system: systemPrompt,
          user: segmentUser,
          schema: POSE_SCRIPT_JSON_SCHEMA,
          validate: (raw) => validatePoseScript(raw, { dropInvalidTracks: true }),
          maxTokens: AI_HARD_LIMITS.POSE_MAX_TOKENS,
          timeoutMs: 28_000,
          externalSignal: controller.signal,
          compactRetry: {
            system: buildCompactPoseScriptSystemPrompt(),
            user: segmentUser,
          },
        });
        if (!res.ok || !res.data) {
          throw new Error(res.errors.join(' ') || 'AI không trả về PoseScript hợp lệ.');
        }
        generatedSegments.push({ startFrame: segment.startFrame, script: res.data });
        prevEnd = getPoseScriptEndPose(res.data);
      }

      const stitched = validatePoseScript(
        stitchPoseScriptSegments(generatedSegments, aiLengthFrames, aiLoop),
        { dropInvalidTracks: true }
      );
      if (!stitched.valid || !stitched.value) {
        throw new Error(stitched.errors.join(' ') || 'Không thể ghép các đoạn AI.');
      }

      const solved = solvePoseScriptToAuthoredClip({
        script: stitched.value,
        skeleton: props.skeleton,
        roleMap: roleInfo.map,
        bindPose: props.bindPose,
        intensity: 1,
      });

      props.onCreateAiDraft(solved.clip, promptText);
      props.onPreviewAuthoredClip(solved.clip);
      setLibraryTab('drafts');
      props.onNotify(`Đã tạo bản nháp AI "${solved.clip.name}". Hãy xem thử và Chấp nhận để lưu.`);
    } catch (err) {
      const msg =
        err instanceof Error && /abort/i.test(err.name + err.message)
          ? 'Yêu cầu AI quá thời gian chờ (30s) hoặc đã bị huỷ. Vui lòng thử lại.'
          : err instanceof Error
            ? err.message
            : 'Lỗi tạo animation bằng AI.';
      setAiError(msg);
      props.onNotify(msg);
    } finally {
      window.clearTimeout(timeoutTimer);
      setAiRunning(false);
      abortRef.current = null;
    }
  };

  const handleRequestDeleteClip = (clip: AnimClip) => {
    const usage = props.inspectUsage(clip.id);
    if (usage.totalRefs > 0) {
      setDeleteTargetUsage(usage);
      return;
    }
    props.onDeleteClipImmediate(clip.id);
  };

  return (
    <aside className="w-[380px] shrink-0 bg-[#12151c] border-l border-slate-800/90 flex flex-col h-full overflow-hidden">
      {/* 3 Creation Modes Header */}
      <div className="p-3 border-b border-slate-800 space-y-2 bg-[#0f1218] shrink-0">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-sm font-semibold text-slate-100">
            Animation Library
          </h2>
          <span className="text-[11px] font-mono-tabular text-slate-400">
            {props.clips.length} clip
          </span>
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          <button
            type="button"
            onClick={() => setShowAiGenerator((v) => !v)}
            className={`flex items-center justify-center gap-1 py-1.5 px-2 rounded border text-[11px] font-semibold transition-colors ${
              showAiGenerator
                ? 'bg-emerald-500/20 border-emerald-500/60 text-emerald-200'
                : 'bg-[#181c26] hover:bg-slate-800 border-slate-700 text-slate-200'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
            Tạo bằng AI
          </button>

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="flex items-center justify-center gap-1 py-1.5 px-2 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-700 text-[11px] font-semibold text-slate-200"
          >
            <Upload className="w-3.5 h-3.5 text-sky-400" />
            Nhập clip
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".glb,.gltf,.fbx"
            className="hidden"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (!f) return;
              try {
                const report = await props.onImportClipFile(f);
                setImportReport(report);
              } catch (err) {
                props.onNotify((err as Error).message);
              }
            }}
          />

          <button
            type="button"
            onClick={props.onOpenManualComposer}
            className="flex items-center justify-center gap-1 py-1.5 px-2 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-700 text-[11px] font-semibold text-amber-200"
          >
            <Layers className="w-3.5 h-3.5 text-amber-400" />
            Ghép thủ công
          </button>
        </div>

        {/* AI Generation Sub-Flow */}
        {showAiGenerator && (
          <div className="p-2.5 rounded bg-[#151923] border border-emerald-500/35 space-y-2">
            <label className="block space-y-1">
              <span className="text-[10px] text-emerald-300 font-semibold">
                Mô tả động tác (AI → Bản nháp)
              </span>
              <textarea
                rows={2}
                value={aiPrompt}
                onChange={(e) => setAiPrompt(e.target.value)}
                placeholder="vd. Vung kiếm ngang, Đấm thẳng, Đứng thở..."
                className="w-full bg-[#0e1114] border border-slate-700 rounded p-1.5 text-xs text-slate-100"
              />
            </label>
            <div className="grid grid-cols-2 gap-2 text-[11px] text-slate-300">
              <label className="flex items-center gap-1.5">
                <span>Frame:</span>
                <input
                  type="number"
                  min={12}
                  max={240}
                  value={aiLengthFrames}
                  onChange={(e) => setAiLengthFrames(Math.max(12, Number(e.target.value) || 36))}
                  className="w-16 px-1.5 py-0.5 text-xs font-mono-tabular"
                />
              </label>
              <label className="flex items-center gap-1.5 justify-end cursor-pointer">
                <input
                  type="checkbox"
                  checked={aiLoop}
                  onChange={(e) => setAiLoop(e.target.checked)}
                  className="accent-emerald-500"
                />
                <span>Loop</span>
              </label>
            </div>

            {aiRunning ? (
              <div className="flex items-center justify-between px-2 py-1.5 rounded bg-emerald-500/10 border border-emerald-500/30">
                <ShinyText
                  text="AI đang sinh chuyển động vào Bản nháp..."
                  speed={1.8}
                  color="#6ee7b7"
                  shineColor="#ffffff"
                  className="text-xs font-medium"
                />
                <button
                  type="button"
                  onClick={() => abortRef.current?.abort()}
                  className="text-[11px] text-red-300 hover:underline"
                >
                  Huỷ
                </button>
              </div>
            ) : (
              <div className="flex gap-1.5">
                <button
                  type="button"
                  disabled={!aiPrompt.trim()}
                  onClick={() => void handleGenerateAiDraft(aiPrompt, false)}
                  className="flex-1 flex items-center justify-center gap-1 py-1.5 px-2 rounded bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 font-semibold text-xs"
                >
                  <Wand2 className="w-3.5 h-3.5" />
                  Tạo bản nháp AI
                </button>
                <button
                  type="button"
                  onClick={() => void handleGenerateAiDraft(aiPrompt, true)}
                  title="Tạo nhanh bản nháp từ bộ giải PoseSolver offline"
                  className="px-2 py-1.5 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-700 text-[11px] text-slate-300"
                >
                  Mẫu Offline
                </button>
              </div>
            )}

            {aiError && (
              <div className="p-2 rounded bg-red-500/10 border border-red-500/40 text-[11px] text-red-200">
                {aiError}
              </div>
            )}
          </div>
        )}

        {/* Import Track Compatibility Report */}
        {importReport && (
          <div className="p-2 rounded bg-sky-500/10 border border-sky-500/40 text-[11px] text-sky-100 space-y-1">
            <div className="flex items-center justify-between font-semibold">
              <span>
                Tương thích rig: {importReport.matchedTracks}/{importReport.totalTracks} track khớp
              </span>
              <button
                type="button"
                onClick={() => setImportReport(null)}
                className="text-slate-400 hover:text-white"
              >
                ×
              </button>
            </div>
            <div className="text-slate-300 truncate">
              Đã nhập: {importReport.clipNames.join(', ')}
            </div>
            {importReport.warnings.map((w, idx) => (
              <div key={idx} className="text-amber-200">
                • {w}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Library / Drafts Tabs */}
      <div className="grid grid-cols-2 border-b border-slate-800 bg-[#0f1218] shrink-0 text-xs font-medium">
        <button
          type="button"
          onClick={() => setLibraryTab('library')}
          className={`py-2 border-b-2 transition-colors ${
            libraryTab === 'library'
              ? 'border-emerald-500 text-emerald-300 bg-[#12151c]'
              : 'border-transparent text-slate-400 hover:text-slate-100'
          }`}
        >
          Thư viện ({props.clips.length})
        </button>
        <button
          type="button"
          onClick={() => setLibraryTab('drafts')}
          className={`py-2 border-b-2 transition-colors flex items-center justify-center gap-1.5 ${
            libraryTab === 'drafts'
              ? 'border-emerald-500 text-emerald-300 bg-[#12151c]'
              : 'border-transparent text-slate-400 hover:text-slate-100'
          }`}
        >
          <span>Bản nháp AI</span>
          {props.aiDrafts.length > 0 && (
            <span className="px-1.5 py-0.2 rounded-full bg-amber-500/20 text-amber-300 text-[10px] font-mono-tabular">
              {props.aiDrafts.length}
            </span>
          )}
        </button>
      </div>

      {/* Main Scrollable Content */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {libraryTab === 'drafts' ? (
          <div className="space-y-2.5">
            {props.aiDrafts.length === 0 ? (
              <div className="p-4 rounded border border-slate-800 bg-[#151922] text-xs text-slate-400 text-center">
                Chưa có bản nháp AI nào. Nhấn <strong>Tạo bằng AI</strong> ở trên để sinh clip mới.
              </div>
            ) : (
              props.aiDrafts.map((draft) => (
                <SpotlightCard
                  key={draft.id}
                  spotlightColor="#10b981"
                  intensity={0.12}
                  className="!rounded !p-2.5 !bg-[#161a23] border border-slate-800 space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-amber-300 truncate">
                        {draft.name}
                      </div>
                      <div className="text-[11px] text-slate-400 line-clamp-2">
                        Prompt: {draft.aiMeta?.prompt ?? '—'}
                      </div>
                    </div>
                    <span className="text-[10px] font-mono-tabular text-slate-400 shrink-0">
                      {draft.duration.toFixed(2)}s
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-1.5">
                    <button
                      type="button"
                      onClick={() => props.onPreviewClip(draft)}
                      className="flex items-center justify-center gap-1 py-1 px-1.5 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-700 text-[11px] text-slate-200"
                    >
                      <Play className="w-3 h-3" />
                      Thử
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        props.onAcceptAiDraft(draft.id);
                        setLibraryTab('library');
                      }}
                      className="flex items-center justify-center gap-1 py-1 px-1.5 rounded bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-[11px]"
                    >
                      <Check className="w-3 h-3" />
                      Chấp nhận
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAiPrompt(draft.aiMeta?.prompt ?? aiPrompt);
                        setShowAiGenerator(true);
                        void handleGenerateAiDraft(draft.aiMeta?.prompt ?? aiPrompt, false);
                      }}
                      className="flex items-center justify-center gap-1 py-1 px-1.5 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-700 text-[11px] text-slate-200"
                    >
                      <RefreshCw className="w-3 h-3" />
                      Tạo lại
                    </button>
                    <button
                      type="button"
                      onClick={() => props.onDiscardAiDraft(draft.id)}
                      className="flex items-center justify-center gap-1 py-1 px-1.5 rounded bg-red-500/15 hover:bg-red-500/25 border border-red-500/40 text-[11px] text-red-200"
                    >
                      Bỏ
                    </button>
                  </div>
                </SpotlightCard>
              ))
            )}
          </div>
        ) : (
          <>
            {/* Search & Filters */}
            <div className="space-y-1.5">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="Tìm clip theo tên hoặc tag..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="w-full bg-[#181c26] border border-slate-700 rounded pl-7 pr-2 py-1 text-xs text-slate-100"
                />
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <select
                  value={sourceFilter}
                  onChange={(e) => setSourceFilter(e.target.value as 'all' | AnimClip['source'])}
                  className="bg-[#181c26] border border-slate-700 rounded px-2 py-1 text-[11px]"
                >
                  <option value="all">Tất cả nguồn</option>
                  <option value="ai">Nguồn: AI</option>
                  <option value="imported">Nguồn: Nhập</option>
                  <option value="manual">Nguồn: Thủ công</option>
                </select>
                <select
                  value={tagFilter}
                  onChange={(e) => setTagFilter(e.target.value)}
                  className="bg-[#181c26] border border-slate-700 rounded px-2 py-1 text-[11px]"
                >
                  <option value="all">Tất cả tag</option>
                  {allTags.map((t) => (
                    <option key={t} value={t}>
                      #{t}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Library AnimatedList */}
            {filteredClips.length === 0 ? (
              <div className="p-3 rounded border border-slate-800 text-xs text-slate-400 text-center">
                Không có clip phù hợp bộ lọc.
              </div>
            ) : (
              <AnimatedList
                items={filteredClips.map((c) => ({ id: c.id, title: c.name }))}
                frame={false}
                theme="dark"
                animation="fade"
                showGradients={false}
                maxHeight="220px"
                width="100%"
                gap={5}
                onItemSelect={(_, idx) => {
                  const clip = filteredClips[idx];
                  if (clip) props.onSelectClip(clip.id);
                }}
                renderItem={(_, idx) => {
                  const clip = filteredClips[idx];
                  const isSelected = clip.id === selectedClip?.id;
                  const usage = props.inspectUsage(clip.id);
                  return (
                    <div
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData('application/x-bladeforge-clip', clip.id);
                      }}
                      className={`p-2 rounded border cursor-pointer transition-colors space-y-1 ${
                        isSelected
                          ? 'bg-emerald-500/15 border-emerald-500/60'
                          : 'bg-[#161a23] border-slate-800 hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <Film className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                          <span className="text-xs font-semibold text-slate-100 truncate">
                            {clip.name}
                          </span>
                          {clip.needsCheck && (
                            <span className="px-1 rounded bg-amber-500/20 text-amber-300 text-[9px]">
                              Cần kiểm tra
                            </span>
                          )}
                        </div>
                        <span className="px-1.5 py-0.2 rounded bg-slate-800 text-[10px] text-slate-300 shrink-0">
                          {SOURCE_LABELS[clip.source]}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-[10px] text-slate-400 font-mono-tabular">
                        <span>
                          {clip.duration.toFixed(2)}s · {clip.fps}fps · {clip.loop ? 'Loop' : 'Once'}
                        </span>
                        <span>Dùng: {usage.totalRefs} nơi</span>
                      </div>
                      {clip.tags.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {clip.tags.map((t) => (
                            <span
                              key={t}
                              className="px-1.5 rounded bg-black/30 border border-slate-800 text-[9px] text-slate-400"
                            >
                              #{t}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                }}
              />
            )}

            {/* Selected Clip Editor & Events */}
            {selectedClip && (
              <div className="border-t border-slate-800 pt-3 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-emerald-300 truncate">
                    Chi tiết: {selectedClip.name}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => props.onPreviewClip(selectedClip)}
                      title="Xem thử trong viewport"
                      className="p-1.5 rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-200"
                    >
                      <Play className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setRenamingId(selectedClip.id);
                        setRenameDraft(selectedClip.name);
                      }}
                      title="Đổi tên"
                      className="p-1.5 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-700 text-slate-200"
                    >
                      <Edit3 className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => props.onDuplicateClip(selectedClip.id)}
                      title="Nhân đôi"
                      className="p-1.5 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-700 text-slate-200"
                    >
                      <Copy className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRequestDeleteClip(selectedClip)}
                      title="Xóa clip"
                      className="p-1.5 rounded bg-red-500/15 hover:bg-red-500/25 border border-red-500/40 text-red-300"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>

                {renamingId === selectedClip.id && (
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={renameDraft}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      className="flex-1 px-2 py-1 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (renameDraft.trim()) props.onRenameClip(selectedClip.id, renameDraft);
                        setRenamingId(null);
                      }}
                      className="px-2.5 py-1 rounded bg-emerald-500 text-slate-950 font-semibold text-xs"
                    >
                      Lưu
                    </button>
                  </div>
                )}

                {/* Clip Properties: loop, speed, FPS, tags */}
                <div className="grid grid-cols-3 gap-1.5 text-[11px]">
                  <label className="space-y-0.5">
                    <span className="text-slate-400">Speed</span>
                    <input
                      type="number"
                      step={0.1}
                      min={0.1}
                      max={4}
                      value={selectedClip.speed}
                      onChange={(e) =>
                        props.onUpdateClipMeta(selectedClip.id, {
                          speed: Math.max(0.1, Number(e.target.value) || 1),
                        })
                      }
                      className="w-full px-1.5 py-1 text-xs font-mono-tabular"
                    />
                  </label>
                  <label className="space-y-0.5">
                    <span className="text-slate-400">FPS</span>
                    <input
                      type="number"
                      min={1}
                      max={120}
                      value={selectedClip.fps}
                      onChange={(e) =>
                        props.onUpdateClipMeta(selectedClip.id, {
                          fps: Math.max(1, Number(e.target.value) || 30),
                        })
                      }
                      className="w-full px-1.5 py-1 text-xs font-mono-tabular"
                    />
                  </label>
                  <label className="flex items-end pb-1.5 gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={selectedClip.loop}
                      onChange={(e) =>
                        props.onUpdateClipMeta(selectedClip.id, { loop: e.target.checked })
                      }
                      className="accent-emerald-500"
                    />
                    <span className="text-slate-200">Loop</span>
                  </label>
                </div>

                <label className="block space-y-0.5 text-[11px]">
                  <span className="text-slate-400">Tags (phân cách bằng dấu phẩy)</span>
                  <input
                    type="text"
                    value={selectedClip.tags.join(', ')}
                    onChange={(e) =>
                      props.onUpdateClipMeta(selectedClip.id, {
                        tags: e.target.value
                          .split(',')
                          .map((s) => s.trim())
                          .filter(Boolean),
                      })
                    }
                    className="w-full px-2 py-1 text-xs"
                  />
                </label>

                {/* Trim Start / End */}
                <div className="p-2 rounded bg-[#161a23] border border-slate-800 space-y-1.5">
                  <div className="text-[11px] font-semibold text-slate-300 flex items-center gap-1">
                    <Scissors className="w-3 h-3 text-amber-400" />
                    Cắt đầu / cuối (giây)
                  </div>
                  <div className="grid grid-cols-3 gap-1.5 items-center">
                    <input
                      type="number"
                      step={0.05}
                      min={0}
                      max={selectedClip.duration}
                      value={trimStart}
                      onChange={(e) => setTrimStart(Math.max(0, Number(e.target.value) || 0))}
                      className="px-1.5 py-1 text-xs font-mono-tabular"
                    />
                    <input
                      type="number"
                      step={0.05}
                      min={0.05}
                      max={selectedClip.duration}
                      value={trimEnd}
                      onChange={(e) =>
                        setTrimEnd(Math.min(selectedClip.duration, Number(e.target.value) || 0.1))
                      }
                      className="px-1.5 py-1 text-xs font-mono-tabular"
                    />
                    <button
                      type="button"
                      onClick={() => props.onTrimClip(selectedClip.id, trimStart, trimEnd)}
                      className="py-1 px-2 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-xs font-semibold text-amber-200"
                    >
                      Cắt clip
                    </button>
                  </div>
                </div>

                {/* Frame Events */}
                <div className="p-2 rounded bg-[#161a23] border border-slate-800 space-y-2">
                  <div className="text-[11px] font-semibold text-slate-300">
                    Events theo frame ({selectedClip.events.length})
                  </div>
                  <div className="grid grid-cols-4 gap-1">
                    <input
                      type="number"
                      min={0}
                      value={newEventFrame}
                      onChange={(e) => setNewEventFrame(Math.max(0, Number(e.target.value) || 0))}
                      title="Frame"
                      className="px-1.5 py-1 text-[11px] font-mono-tabular"
                    />
                    <select
                      value={newEventType}
                      onChange={(e) => setNewEventType(e.target.value as AnimClipEventType)}
                      className="col-span-2 px-1.5 py-1 text-[11px]"
                    >
                      <option value="vfx">VFX</option>
                      <option value="hitboxOn">Hitbox On</option>
                      <option value="hitboxOff">Hitbox Off</option>
                      <option value="sound">Sound</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => {
                        const nextEv: AnimClipEvent = {
                          id: `ev_${Date.now().toString(36)}`,
                          frame: newEventFrame,
                          type: newEventType,
                          refId: newEventRefId.trim() || undefined,
                        };
                        props.onUpdateClipMeta(selectedClip.id, {
                          events: [...selectedClip.events, nextEv].sort(
                            (a, b) => a.frame - b.frame
                          ),
                        });
                        setNewEventRefId('');
                      }}
                      className="flex items-center justify-center rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-200"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <input
                    type="text"
                    placeholder="refId (vd. vfx_kiem_khi_do hoặc hitbox id)"
                    value={newEventRefId}
                    onChange={(e) => setNewEventRefId(e.target.value)}
                    className="w-full px-2 py-1 text-[11px]"
                  />

                  {selectedClip.events.length > 0 && (
                    <div className="space-y-1 max-h-28 overflow-y-auto">
                      {selectedClip.events.map((ev) => (
                        <div
                          key={ev.id}
                          className="flex items-center justify-between px-2 py-1 rounded bg-[#0e1116] border border-slate-800 text-[11px]"
                        >
                          <span className="font-mono-tabular text-slate-200">
                            F{ev.frame} · <strong className="text-emerald-300">{ev.type}</strong>
                            {ev.refId ? ` (${ev.refId})` : ''}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              props.onUpdateClipMeta(selectedClip.id, {
                                events: selectedClip.events.filter((x) => x.id !== ev.id),
                              })
                            }
                            className="text-red-400 hover:text-red-300"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Safe Delete Modal */}
      <SafeDeleteModal
        open={deleteTargetUsage !== null}
        entityLabel="Clip"
        entityName={deleteTargetUsage?.clipName ?? ''}
        usages={[
          { category: 'Animator States', items: deleteTargetUsage?.stateNames ?? [] },
          { category: 'Combat Moves', items: deleteTargetUsage?.moveNames ?? [] },
        ]}
        replacementOptions={props.clips
          .filter((c) => c.id !== deleteTargetUsage?.clipId)
          .map((c) => ({ id: c.id, label: c.name }))}
        onCancel={() => setDeleteTargetUsage(null)}
        onConfirmReplace={(replacementClipId) => {
          if (deleteTargetUsage) {
            props.onDeleteClipWithResolution(deleteTargetUsage.clipId, {
              mode: 'replace',
              replacementClipId,
            });
          }
          setDeleteTargetUsage(null);
        }}
        onConfirmDetach={() => {
          if (deleteTargetUsage) {
            props.onDeleteClipWithResolution(deleteTargetUsage.clipId, { mode: 'detach' });
          }
          setDeleteTargetUsage(null);
        }}
      />
    </aside>
  );
};
