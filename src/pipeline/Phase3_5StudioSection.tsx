import React from 'react';
import {
  AlertTriangle,
  Brush,
  CheckCircle2,
  Download,
  Eye,
  FolderOpen,
  Play,
  Redo2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Undo2,
  Wand2,
  Wrench,
  XCircle,
} from 'lucide-react';
import type {
  BodyAnalysis,
  CapsuleFit,
  CleanMesh,
  DeformationPoseId,
  Landmarks,
  NormalizedMesh,
  QualityReport,
  SkeletonFit,
  SkinOptions,
  SkinResult,
  StageResult,
  WeightPaintTool,
} from './types';

export interface Phase3_5PipelineState {
  busy: boolean;
  progressText: string | null;
  wizardActive: boolean;
  wizardPausedReason: 'orientation' | 'arms_down' | 'low_confidence' | null;
  skinOptions: Required<Pick<SkinOptions, 'hardness' | 'smoothIterations'>>;
  skinResult: SkinResult | null;
  skinMs: number;
  qualityReport: QualityReport | null;
  poseThumbnails: Partial<Record<DeformationPoseId, string>>;
  heatmapEnabled: boolean;
  heatmapBone: string;
  weightPaintEnabled: boolean;
  paintTool: WeightPaintTool;
  paintBone: string;
  paintRadius: number;
  paintStrength: number;
  paintMirrorX: boolean;
  paintUndoCount: number;
  paintRedoCount: number;
  cacheLoadedNote: string | null;
}

interface Phase3_5StudioSectionProps {
  hasRawModel: boolean;
  cleanResult: StageResult<CleanMesh> | null;
  normalizeResult: StageResult<NormalizedMesh> | null;
  capsuleResult: StageResult<{ analysis: BodyAnalysis; capsule: CapsuleFit }> | null;
  analysisResult: StageResult<BodyAnalysis> | null;
  landmarksResult: StageResult<Landmarks> | null;
  skeletonFitResult: StageResult<SkeletonFit> | null;
  boneNames: string[];
  state: Phase3_5PipelineState;
  onStartOneClickWizard: () => void;
  onResumeWizardAfterConfirm: () => void;
  onRunSkinning: (opts?: SkinOptions) => void;
  onUpdateSkinOptions: (patch: Partial<Pick<SkinOptions, 'hardness' | 'smoothIterations'>>) => void;
  onToggleHeatmap: (enabled: boolean, boneName?: string) => void;
  onAutoFixDoctor: () => void;
  onManualFixAction: (action: 'auto_reskin' | 'edit_landmarks' | 'confirm_orientation' | 'edit_weights') => void;
  onPlayProof3s: () => void;
  onUpdateWeightPaint: (patch: Partial<{
    enabled: boolean;
    tool: WeightPaintTool;
    boneName: string;
    radius: number;
    strength: number;
    mirrorX: boolean;
  }>) => void;
  onUndoWeightPaint: () => void;
  onRedoWeightPaint: () => void;
  onExportS8Package: (allowFailOverride: boolean) => void;
  onImportS8Package: (glbFile: File, profileFile?: File | null) => void;
  onRerunStage?: (stage: 'S1' | 'S2' | 'S6') => void;
}

export const Phase3_5StudioSection: React.FC<Phase3_5StudioSectionProps> = ({
  hasRawModel,
  cleanResult,
  normalizeResult,
  capsuleResult,
  analysisResult,
  landmarksResult,
  skeletonFitResult,
  boneNames,
  state,
  onStartOneClickWizard,
  onResumeWizardAfterConfirm,
  onRunSkinning,
  onUpdateSkinOptions,
  onToggleHeatmap,
  onAutoFixDoctor,
  onManualFixAction,
  onPlayProof3s,
  onUpdateWeightPaint,
  onUndoWeightPaint,
  onRedoWeightPaint,
  onExportS8Package,
  onImportS8Package,
  onRerunStage,
}) => {
  const [allowFailExportOverride, setAllowFailExportOverride] = React.useState(false);
  const [pendingGlbFile, setPendingGlbFile] = React.useState<File | null>(null);
  const [timelineExpanded, setTimelineExpanded] = React.useState(true);

  const skin = state.skinResult;
  const doctor = state.qualityReport;
  const selectableBones = React.useMemo(() => {
    const list = skin?.boneNames && skin.boneNames.length > 0 ? skin.boneNames : boneNames;
    return list.length > 0
      ? list
      : [
          'hips',
          'spine',
          'chest',
          'neck',
          'head',
          'upper_arm_l',
          'forearm_l',
          'hand_l',
          'upper_arm_r',
          'forearm_r',
          'hand_r',
          'thigh_l',
          'shin_l',
          'foot_l',
          'thigh_r',
          'shin_r',
          'foot_r',
        ];
  }, [skin?.boneNames, boneNames]);

  const stageTimeline = React.useMemo(() => {
    const norm = normalizeResult?.data;
    const cap = capsuleResult?.data?.capsule;
    const lm = landmarksResult?.data;
    const fit = skeletonFitResult?.data;
    const rows: {
      id: 'S0' | 'S1' | 'S2' | 'S3' | 'S4' | 'S5' | 'S6' | 'S7' | 'S8';
      label: string;
      status: 'Xong' | 'Chờ' | 'Lỗi' | '—';
      conf: string;
      ms: string;
      rerun?: 'S1' | 'S2' | 'S6';
    }[] = [
      {
        id: 'S0',
        label: 'S0 Làm sạch',
        status: cleanResult ? (cleanResult.ok ? 'Xong' : 'Lỗi') : '—',
        conf: cleanResult?.ok ? `${Math.round(cleanResult.confidence * 100)}%` : '—',
        ms: cleanResult ? `${Math.round(cleanResult.ms)}ms` : '—',
      },
      {
        id: 'S1',
        label: 'S1 Chuẩn hoá',
        status: norm
          ? norm.needsOrientationConfirm && !norm.orientationConfirmed
            ? 'Chờ'
            : 'Xong'
          : normalizeResult && !normalizeResult.ok
            ? 'Lỗi'
            : '—',
        conf: norm ? `${Math.round(Math.min(norm.upConfidence, norm.facingConfidence) * 100)}%` : '—',
        ms: normalizeResult ? `${Math.round(normalizeResult.ms)}ms` : '—',
        rerun: 'S1',
      },
      {
        id: 'S2',
        label: 'S2 Khối 64³',
        status: analysisResult ? (analysisResult.ok ? 'Xong' : 'Lỗi') : '—',
        conf: analysisResult?.data ? `${Math.round(analysisResult.data.symmetryScore * 100)}%` : '—',
        ms: analysisResult ? `${Math.round(analysisResult.ms)}ms` : '—',
        rerun: 'S2',
      },
      {
        id: 'S3',
        label: 'S3 Capsule',
        status: cap ? 'Xong' : capsuleResult && !capsuleResult.ok ? 'Lỗi' : '—',
        conf: cap ? `${Math.round(cap.containedRatio * 100)}%` : '—',
        ms: capsuleResult ? `${Math.round(capsuleResult.ms)}ms` : '—',
      },
      {
        id: 'S4',
        label: 'S4 Mốc khớp',
        status: lm ? (lm.needsArmsConfirmation && !lm.armsConfirmed ? 'Chờ' : 'Xong') : '—',
        conf: landmarksResult ? `${Math.round(landmarksResult.confidence * 100)}%` : '—',
        ms: landmarksResult ? `${Math.round(landmarksResult.ms)}ms` : '—',
      },
      {
        id: 'S5',
        label: 'S5 Skeleton',
        status: fit ? (fit.sanityPassed ? 'Xong' : 'Lỗi') : '—',
        conf: skeletonFitResult ? `${Math.round(skeletonFitResult.confidence * 100)}%` : '—',
        ms: skeletonFitResult ? `${Math.round(skeletonFitResult.ms)}ms` : '—',
      },
      {
        id: 'S6',
        label: 'S6 Geodesic Skin',
        status: skin ? 'Xong' : '—',
        conf: skin ? (skin.stats.invalidVertexCount === 0 ? '100%' : 'Warn') : '—',
        ms: skin ? `${Math.round(state.skinMs || skin.stats.ms)}ms` : '—',
        rerun: 'S6',
      },
      {
        id: 'S7',
        label: 'S7 Doctor',
        status: doctor ? (doctor.grade === 'Fail' ? 'Lỗi' : 'Xong') : '—',
        conf: doctor ? `Hạng ${doctor.grade}` : '—',
        ms: '—',
      },
      {
        id: 'S8',
        label: 'S8 Xuất gói',
        status: doctor && doctor.grade !== 'Fail' ? 'Xong' : '—',
        conf: doctor ? (doctor.grade === 'Fail' ? 'Khóa' : 'Sẵn sàng') : '—',
        ms: '—',
      },
    ];
    return rows;
  }, [
    cleanResult,
    normalizeResult,
    capsuleResult,
    analysisResult,
    landmarksResult,
    skeletonFitResult,
    skin,
    doctor,
    state.skinMs,
  ]);

  const gradeBadgeCls =
    doctor?.grade === 'A'
      ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-300'
      : doctor?.grade === 'B'
        ? 'bg-sky-500/15 border-sky-500/50 text-sky-300'
        : doctor?.grade === 'C'
          ? 'bg-amber-500/15 border-amber-500/50 text-amber-300'
          : 'bg-red-500/15 border-red-500/50 text-red-300';

  return (
    <div className="space-y-3 border-t border-slate-800 pt-3">
      {/* One-Click Wizard Header & CTA */}
      <section className="p-2.5 rounded bg-[#181c26] border border-slate-800 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-emerald-300 flex items-center gap-1.5">
            <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
            Dựng nhân vật tự động (S0 → S8)
          </span>
          <button
            type="button"
            onClick={() => setTimelineExpanded((v) => !v)}
            className="text-[10px] text-slate-400 hover:text-slate-200"
          >
            {timelineExpanded ? 'Ẩn tiến trình' : 'Xem S0..S8'}
          </button>
        </div>

        {state.cacheLoadedNote && (
          <div className="px-2 py-1 rounded bg-sky-500/10 border border-sky-500/30 text-[10px] text-sky-200">
            {state.cacheLoadedNote}
          </div>
        )}

        <button
          type="button"
          disabled={!hasRawModel || state.busy}
          onClick={onStartOneClickWizard}
          className="w-full flex items-center justify-center gap-1.5 py-2 px-3 rounded bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 font-semibold text-xs"
        >
          <Wand2 className="w-3.5 h-3.5" />
          {state.busy ? state.progressText ?? 'Đang xử lý pipeline...' : 'Dựng nhân vật'}
        </button>

        {state.wizardPausedReason && (
          <div className="p-2 rounded bg-amber-500/15 border border-amber-500/40 space-y-1.5 text-[11px] text-amber-200">
            <div className="font-semibold flex items-center gap-1">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              {state.wizardPausedReason === 'orientation'
                ? 'Tạm dừng tại S1: Độ tin cậy hướng mặt chưa cao.'
                : state.wizardPausedReason === 'arms_down'
                  ? 'Tạm dừng tại S4: Phát hiện dáng tay xuôi (arms_down).'
                  : 'Tạm dừng tại S4: Có mốc khớp độ tin cậy < 70%.'}
            </div>
            <p className="text-[10px] text-amber-100/90">
              Kiểm tra hướng/mốc khớp trên khung cảnh 3D rồi nhấn Xác nhận để tiếp tục Skin & Doctor.
            </p>
            <button
              type="button"
              onClick={onResumeWizardAfterConfirm}
              className="w-full py-1.5 px-2.5 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-[11px]"
            >
              Xác nhận & Tiếp tục Skin (S6 → S8)
            </button>
          </div>
        )}

        {/* Stage Timeline S0..S8 */}
        {timelineExpanded && (
          <div className="divide-y divide-slate-800/70 rounded bg-[#12151c] border border-slate-800/80 text-[10px]">
            {stageTimeline.map((row) => (
              <div key={row.id} className="flex items-center justify-between px-2 py-1 gap-1.5">
                <span className="text-slate-300 truncate">{row.label}</span>
                <div className="flex items-center gap-2 shrink-0 font-mono-tabular">
                  <span
                    className={
                      row.status === 'Xong'
                        ? 'text-emerald-400'
                        : row.status === 'Chờ'
                          ? 'text-amber-300'
                          : row.status === 'Lỗi'
                            ? 'text-red-400'
                            : 'text-slate-500'
                    }
                  >
                    {row.status}
                  </span>
                  <span className="text-slate-400 w-10 text-right">{row.conf}</span>
                  <span className="text-slate-500 w-11 text-right">{row.ms}</span>
                  {row.rerun && onRerunStage && (
                    <button
                      type="button"
                      disabled={!hasRawModel || state.busy}
                      onClick={() => onRerunStage(row.rerun!)}
                      className="text-sky-400 hover:text-sky-300 disabled:opacity-30"
                      title={`Chạy lại ${row.id}`}
                    >
                      Chạy lại
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* S6 Auto Skinning & Heatmap */}
      {skeletonFitResult?.ok && skeletonFitResult.data && (
        <section className="p-2.5 rounded bg-[#181c26] border border-slate-800 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-sky-200">
              Phase 3 · S6 Geodesic Auto Skin
            </span>
            {skin && (
              <span className="font-mono-tabular text-[10px] text-slate-400">
                {skin.vertexCount.toLocaleString('vi-VN')} đỉnh · {Math.round(skin.stats.ms)}ms
              </span>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2 text-[10px]">
            <label className="space-y-1 text-slate-300">
              <div className="flex justify-between">
                <span>Độ cứng (Hardness)</span>
                <span className="font-mono-tabular text-sky-300">{state.skinOptions.hardness}</span>
              </div>
              <input
                type="range"
                min={1}
                max={5}
                step={0.5}
                value={state.skinOptions.hardness}
                onChange={(e) => onUpdateSkinOptions({ hardness: Number(e.target.value) })}
                className="w-full accent-sky-400"
              />
            </label>
            <label className="space-y-1 text-slate-300">
              <div className="flex justify-between">
                <span>Làm mượt (Smooth)</span>
                <span className="font-mono-tabular text-sky-300">
                  {state.skinOptions.smoothIterations}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={6}
                step={1}
                value={state.skinOptions.smoothIterations}
                onChange={(e) =>
                  onUpdateSkinOptions({ smoothIterations: Number(e.target.value) })
                }
                className="w-full accent-sky-400"
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              disabled={state.busy}
              onClick={() => onRunSkinning(state.skinOptions)}
              className="flex items-center justify-center gap-1.5 py-1.5 px-2 rounded bg-sky-500 hover:bg-sky-400 disabled:opacity-40 text-slate-950 font-semibold text-[11px]"
            >
              <RefreshCw className="w-3 h-3" />
              {skin ? 'Skin lại (S6)' : 'Auto Skin (S6)'}
            </button>
            <button
              type="button"
              disabled={!skin}
              onClick={() => onToggleHeatmap(!state.heatmapEnabled, state.heatmapBone)}
              className={`flex items-center justify-center gap-1.5 py-1.5 px-2 rounded border text-[11px] font-medium disabled:opacity-40 ${
                state.heatmapEnabled
                  ? 'bg-amber-500/20 border-amber-500/60 text-amber-200'
                  : 'bg-[#12151c] border-slate-700 text-slate-200 hover:bg-slate-800'
              }`}
            >
              <Eye className="w-3 h-3" />
              Xem trọng số
            </button>
          </div>

          {skin && state.heatmapEnabled && (
            <div className="p-2 rounded bg-[#12151c] border border-slate-800 space-y-1.5 text-[10px]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400 shrink-0">Xương Heatmap</span>
                <select
                  value={state.heatmapBone}
                  onChange={(e) => onToggleHeatmap(true, e.target.value)}
                  className="flex-1 bg-[#181c26] border border-slate-700 rounded px-2 py-1 text-[11px] text-slate-100"
                >
                  {selectableBones.map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-0.5">
                <div className="h-2 rounded bg-gradient-to-r from-blue-600 via-emerald-400 via-yellow-400 to-red-500" />
                <div className="flex justify-between text-[9px] font-mono-tabular text-slate-400">
                  <span>0%</span>
                  <span>25%</span>
                  <span>50%</span>
                  <span>75%</span>
                  <span>100%</span>
                </div>
              </div>
            </div>
          )}
        </section>
      )}

      {/* S7 Quality Doctor */}
      {doctor && (
        <section className="p-2.5 rounded bg-[#181c26] border border-slate-800 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-100 flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
              S7 · Quality Doctor
            </span>
            <span className={`px-2 py-0.5 rounded border font-mono-tabular text-[11px] font-bold ${gradeBadgeCls}`}>
              Hạng {doctor.grade}
            </span>
          </div>

          <div className="text-[11px] text-slate-300 leading-snug">{doctor.summaryMessage}</div>

          {/* 5 Quality Checks */}
          <div className="rounded bg-[#12151c] border border-slate-800 divide-y divide-slate-800/80 text-[10px]">
            {doctor.checks.map((chk) => (
              <div key={chk.id} className="p-1.5 flex items-center justify-between gap-1.5">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1 text-slate-200 font-medium truncate">
                    {chk.status === 'PASS' ? (
                      <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0" />
                    ) : chk.status === 'WARN' ? (
                      <AlertTriangle className="w-3 h-3 text-amber-400 shrink-0" />
                    ) : (
                      <XCircle className="w-3 h-3 text-red-400 shrink-0" />
                    )}
                    <span className="truncate">{chk.label}</span>
                  </div>
                  <div className="pl-4 font-mono-tabular text-slate-400">
                    {chk.value} (chuẩn: {chk.limit})
                  </div>
                </div>
                {chk.status !== 'PASS' && chk.fixAction && (
                  <button
                    type="button"
                    onClick={() => onManualFixAction(chk.fixAction!)}
                    className="shrink-0 px-1.5 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-200 text-[10px]"
                  >
                    Sửa
                  </button>
                )}
              </div>
            ))}
          </div>

          {/* 6 Deformation Pose Thumbnails (120x120) */}
          <div className="space-y-1.5">
            <div className="text-[10px] font-semibold text-slate-300">
              6 Pose kiểm tra biến dạng (120×120)
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {doctor.deformations.map((d) => {
                const thumb = state.poseThumbnails[d.poseId];
                return (
                  <div
                    key={d.poseId}
                    className="rounded bg-[#12151c] border border-slate-800 p-1.5 space-y-1"
                  >
                    <div className="w-full aspect-square max-h-[110px] bg-[#0b0e14] rounded overflow-hidden flex items-center justify-center">
                      {thumb ? (
                        <img
                          src={thumb}
                          alt={d.label}
                          className="w-full h-full object-contain"
                        />
                      ) : (
                        <span className="text-[9px] text-slate-500">Chưa render</span>
                      )}
                    </div>
                    <div className="flex items-center justify-between gap-1 text-[10px]">
                      <span className="text-slate-200 truncate">{d.label}</span>
                      <span
                        className={`font-mono-tabular font-semibold shrink-0 ${
                          d.status === 'PASS'
                            ? 'text-emerald-400'
                            : d.status === 'WARN'
                              ? 'text-amber-300'
                              : 'text-red-400'
                        }`}
                      >
                        {d.status}
                      </span>
                    </div>
                    <div className="font-mono-tabular text-[9px] text-slate-400 leading-tight">
                      Bleed {(d.distantTorsoDispMeters * 100).toFixed(1)}cm · Vol {d.localVolumeRatio} · Stretch{' '}
                      {d.maxEdgeStretch}x
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            <button
              type="button"
              onClick={onPlayProof3s}
              className="flex items-center justify-center gap-1 py-1.5 px-1.5 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-200 font-semibold text-[10px]"
            >
              <Play className="w-3 h-3" />
              Proof 3s
            </button>
            <button
              type="button"
              onClick={onAutoFixDoctor}
              className="flex items-center justify-center gap-1 py-1.5 px-1.5 rounded bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-200 font-semibold text-[10px]"
            >
              <Wand2 className="w-3 h-3" />
              Sửa tự động
            </button>
            <button
              type="button"
              onClick={() => onManualFixAction('edit_weights')}
              className="flex items-center justify-center gap-1 py-1.5 px-1.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-[10px]"
            >
              <Wrench className="w-3 h-3" />
              Thủ công
            </button>
          </div>
        </section>
      )}

      {/* P5 Minimal Weight Paint */}
      {skin && (
        <section className="p-2.5 rounded bg-[#181c26] border border-slate-800 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-amber-200 flex items-center gap-1.5">
              <Brush className="w-3.5 h-3.5 text-amber-400" />
              Phase 5 · Weight Paint (Tối giản)
            </span>
            <button
              type="button"
              onClick={() => onUpdateWeightPaint({ enabled: !state.weightPaintEnabled })}
              className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${
                state.weightPaintEnabled
                  ? 'bg-amber-500 text-slate-950 border-amber-400'
                  : 'bg-[#12151c] text-slate-300 border-slate-700 hover:bg-slate-800'
              }`}
            >
              {state.weightPaintEnabled ? 'Đang bật cọ' : 'Bật cọ'}
            </button>
          </div>

          {state.weightPaintEnabled && (
            <div className="space-y-2 text-[10px]">
              <div className="grid grid-cols-3 gap-1">
                {(['add', 'subtract', 'smooth'] as WeightPaintTool[]).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => onUpdateWeightPaint({ tool: t })}
                    className={`py-1 rounded border capitalize font-medium ${
                      state.paintTool === t
                        ? 'bg-sky-500/20 border-sky-500/60 text-sky-200'
                        : 'bg-[#12151c] border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {t === 'add' ? 'Cộng (+)' : t === 'subtract' ? 'Trừ (-)' : 'Làm mượt'}
                  </button>
                ))}
              </div>

              <label className="block space-y-1 text-slate-300">
                <span>Xương đang vẽ</span>
                <select
                  value={state.paintBone}
                  onChange={(e) => onUpdateWeightPaint({ boneName: e.target.value })}
                  className="w-full bg-[#12151c] border border-slate-700 rounded px-2 py-1 text-[11px] text-slate-100"
                >
                  {selectableBones.map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
              </label>

              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-0.5 text-slate-300">
                  <div className="flex justify-between">
                    <span>Bán kính</span>
                    <span className="font-mono-tabular">{state.paintRadius.toFixed(2)}m</span>
                  </div>
                  <input
                    type="range"
                    min={0.04}
                    max={0.45}
                    step={0.02}
                    value={state.paintRadius}
                    onChange={(e) => onUpdateWeightPaint({ radius: Number(e.target.value) })}
                    className="w-full accent-amber-400"
                  />
                </label>
                <label className="space-y-0.5 text-slate-300">
                  <div className="flex justify-between">
                    <span>Độ mạnh</span>
                    <span className="font-mono-tabular">{Math.round(state.paintStrength * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0.1}
                    max={1}
                    step={0.05}
                    value={state.paintStrength}
                    onChange={(e) => onUpdateWeightPaint({ strength: Number(e.target.value) })}
                    className="w-full accent-amber-400"
                  />
                </label>
              </div>

              <div className="flex items-center justify-between gap-2">
                <label className="flex items-center gap-1.5 text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={state.paintMirrorX}
                    onChange={(e) => onUpdateWeightPaint({ mirrorX: e.target.checked })}
                    className="accent-amber-400"
                  />
                  <span>Đối xứng X</span>
                </label>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={state.paintUndoCount === 0}
                    onClick={onUndoWeightPaint}
                    className="flex items-center gap-1 px-2 py-1 rounded bg-[#12151c] border border-slate-700 text-slate-200 disabled:opacity-35"
                    title="Hoàn tác nét vẽ (Ctrl+Z)"
                  >
                    <Undo2 className="w-3 h-3" />
                    <span>{state.paintUndoCount}</span>
                  </button>
                  <button
                    type="button"
                    disabled={state.paintRedoCount === 0}
                    onClick={onRedoWeightPaint}
                    className="flex items-center gap-1 px-2 py-1 rounded bg-[#12151c] border border-slate-700 text-slate-200 disabled:opacity-35"
                    title="Làm lại nét vẽ (Ctrl+Y)"
                  >
                    <Redo2 className="w-3 h-3" />
                    <span>{state.paintRedoCount}</span>
                  </button>
                </div>
              </div>
              <div className="text-[10px] text-slate-400">
                Nhấp và kéo chuột trái trực tiếp lên bề mặt 3D để tô trọng số; thả chuột sẽ cập nhật Quality Doctor.
              </div>
            </div>
          )}
        </section>
      )}

      {/* S8 Package Export & Import */}
      <section className="p-2.5 rounded bg-[#181c26] border border-slate-800 space-y-2">
        <div className="text-xs font-semibold text-slate-200">
          S8 · Gói Nhân Vật (.glb + .profile.json)
        </div>

        {doctor?.grade === 'Fail' && (
          <label className="flex items-start gap-1.5 p-2 rounded bg-red-500/10 border border-red-500/40 text-[10px] text-red-200 cursor-pointer">
            <input
              type="checkbox"
              checked={allowFailExportOverride}
              onChange={(e) => setAllowFailExportOverride(e.target.checked)}
              className="mt-0.5 accent-red-500"
            />
            <span>Rig đang ở Hạng Fail. Tôi hiểu rủi ro và vẫn muốn xuất gói S8.</span>
          </label>
        )}

        <button
          type="button"
          disabled={!skin || !doctor || (doctor.grade === 'Fail' && !allowFailExportOverride)}
          onClick={() => onExportS8Package(allowFailExportOverride)}
          className="w-full flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 font-semibold text-[11px]"
        >
          <Download className="w-3.5 h-3.5" />
          Xuất character.glb + profile.json
        </button>

        <div className="grid grid-cols-2 gap-1.5 text-[10px]">
          <label className="flex items-center justify-center gap-1 py-1.5 px-2 rounded bg-[#12151c] hover:bg-slate-800 border border-slate-700 text-slate-200 cursor-pointer">
            <FolderOpen className="w-3 h-3" />
            <span className="truncate">{pendingGlbFile ? pendingGlbFile.name : 'Nhập S8 .glb'}</span>
            <input
              type="file"
              accept=".glb,.gltf"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) {
                  setPendingGlbFile(f);
                  onImportS8Package(f, null);
                }
                e.target.value = '';
              }}
            />
          </label>
          <label className="flex items-center justify-center gap-1 py-1.5 px-2 rounded bg-[#12151c] hover:bg-slate-800 border border-slate-700 text-slate-200 cursor-pointer">
            <FolderOpen className="w-3 h-3" />
            <span className="truncate">Kèm .profile.json</span>
            <input
              type="file"
              accept=".json"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f && pendingGlbFile) {
                  onImportS8Package(pendingGlbFile, f);
                }
                e.target.value = '';
              }}
            />
          </label>
        </div>
      </section>
    </div>
  );
};
