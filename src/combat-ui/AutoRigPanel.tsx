import React from 'react';
import { AlertTriangle, CheckCircle2, Play, Sparkles, Upload, Wand2 } from 'lucide-react';
import {
  SKELETON_TYPES,
  type ModelAnalysisReport,
  type RigProcessStep,
  type RigQualitySummary,
  type SkeletonType,
} from '../rigging/AutoRigWorkflow';
import { RIG_TEMPLATES, type RigExtraGroup, type RigExtras, type RigTemplateId } from '../rigging/RigTemplates';
import { RigEditorPanel, type RigBoneNode } from './RigEditorPanel';
import type { StudioEngine } from '../combat/StudioEngine';
import {
  Phase1PipelineSection,
  type Phase1PipelineState,
} from '../pipeline/Phase1PipelineSection';
import {
  Phase2RigSection,
  type Phase2PipelineState,
} from '../pipeline/Phase2RigSection';
import {
  Phase3_5StudioSection,
  type Phase3_5PipelineState,
} from '../pipeline/Phase3_5StudioSection';
import { Phase6TestRunnerSection } from '../pipeline/Phase6TestRunnerSection';
import type {
  CapsuleOverrides,
  LandmarkName,
  NormalizeOptions,
  SkinOptions,
  WeightPaintTool,
} from '../pipeline/types';

interface AutoRigPanelProps {
  engine: StudioEngine | null;
  boneHierarchy: RigBoneNode[];
  selectedRigBone: string | null;
  onSelectRigBone: (name: string | null) => void;
  onRigStructureChanged: () => void;
  analysis: ModelAnalysisReport | null;
  skeletonType: SkeletonType;
  rigTemplateId: RigTemplateId;
  rigExtras: RigExtras;
  rigHeadStiffness: number;
  currentStep: RigProcessStep | null;
  wizardAwaitingConfirm: boolean;
  guidedWizardMode: boolean;
  rigSummary: RigQualitySummary | null;
  errorMessage: string | null;
  onSelectSkeletonType: (t: SkeletonType) => void;
  onSelectRigTemplate: (template: RigTemplateId) => void;
  onSetRigHeadStiffness: (value: number) => void;
  onToggleRigExtra: (group: RigExtraGroup, enabled: boolean) => void;
  onToggleGuidedWizard: (val: boolean) => void;
  onImportRawModel: (file: File) => void;
  onLoadSampleUnrigged: () => void;
  onLoadMauThoRaw?: () => void;
  onStartAutoRig: () => void;
  onUseExistingSkeleton: () => void;
  onContinueWizard: () => void;
  onCancelStaging: () => void;
  onTestSampleIdle: () => void;
  onGoToPoseAnimator: () => void;
  characterStatus?: 'raw' | 'rigged' | 'ready';
  characterHitbox?: { radius: number; halfSegment: number; center: [number, number, number] };
  characterNeedsCheck?: boolean;
  p1State?: Phase1PipelineState;
  onCancelPipelineWork?: () => void;
  onUpdatePipelineNormalize?: (patch: Partial<NormalizeOptions>) => void;
  onConfirmPipelineOrientation?: () => void;
  onUpdatePipelineCapsule?: (overrides: CapsuleOverrides) => void;
  onRefitPipelineCapsule?: () => void;
  onTogglePipelineOverlay?: (patch: {
    showFacingArrow?: boolean;
    showCapsule?: boolean;
    showOldBbox?: boolean;
  }) => void;
  onRebuildRigInstead?: () => void;
  p2State?: Phase2PipelineState;
  onRunPhase2?: () => void;
  onRebuildFromLandmarks?: () => void;
  onResetLandmarks?: () => void;
  onConfirmArmsDown?: () => void;
  onSelectLandmark?: (name: LandmarkName | null) => void;
  onEditLandmarkCoord?: (name: LandmarkName, pos: [number, number, number]) => void;
  onTogglePhase2Options?: (patch: {
    editLandmarksEnabled?: boolean;
    mirrorLandmarks?: boolean;
    showLandmarks?: boolean;
    showSkeleton?: boolean;
  }) => void;
  onOpenRigEditorFromPipeline?: () => void;
  p35State?: Phase3_5PipelineState;
  onStartOneClickWizard?: () => void;
  onResumeWizardAfterConfirm?: () => void;
  onRunPhase3Skinning?: (opts?: SkinOptions) => void;
  onUpdateSkinOptions?: (patch: Partial<Pick<SkinOptions, 'hardness' | 'smoothIterations'>>) => void;
  onToggleSkinHeatmap?: (enabled: boolean, boneName?: string) => void;
  onAutoFixDoctor?: () => void;
  onManualFixAction?: (action: 'auto_reskin' | 'edit_landmarks' | 'confirm_orientation' | 'edit_weights') => void;
  onPlayProof3s?: () => void;
  onUpdateWeightPaint?: (patch: Partial<{
    enabled: boolean;
    tool: WeightPaintTool;
    boneName: string;
    radius: number;
    strength: number;
    mirrorX: boolean;
  }>) => void;
  onUndoWeightPaint?: () => void;
  onRedoWeightPaint?: () => void;
  onExportS8Package?: (allowFailOverride: boolean) => void;
  onImportS8Package?: (glbFile: File, profileFile?: File | null) => void;
  onRerunPipelineStage?: (stage: 'S1' | 'S2' | 'S6') => void;
  onNotify?: (msg: string) => void;
}

const RIG_STEPS: { id: RigProcessStep; label: string }[] = [
  { id: 'LoadModel', label: '1. Nạp & Phân tích Model' },
  { id: 'LoadSkeleton', label: '2. Đặt Skeleton mẫu' },
  { id: 'EditSkeleton', label: '3. Căn chỉnh khớp xương' },
  { id: 'WeightSkin', label: '4. Tự động Skin Weight' },
  { id: 'BindPose', label: '5. Hoàn tất Bind Pose' },
];

export const AutoRigPanel: React.FC<AutoRigPanelProps> = ({
  engine,
  boneHierarchy,
  selectedRigBone,
  onSelectRigBone,
  onRigStructureChanged,
  analysis,
  skeletonType,
  rigTemplateId,
  rigExtras,
  rigHeadStiffness,
  currentStep,
  wizardAwaitingConfirm,
  guidedWizardMode,
  rigSummary,
  errorMessage,
  onSelectSkeletonType,
  onSelectRigTemplate,
  onSetRigHeadStiffness,
  onToggleRigExtra,
  onToggleGuidedWizard,
  onImportRawModel,
  onLoadSampleUnrigged,
  onLoadMauThoRaw,
  onStartAutoRig,
  onUseExistingSkeleton,
  onContinueWizard,
  onCancelStaging,
  onTestSampleIdle,
  onGoToPoseAnimator,
  characterStatus = 'ready',
  characterHitbox,
  characterNeedsCheck = false,
  p1State,
  onCancelPipelineWork,
  onUpdatePipelineNormalize,
  onConfirmPipelineOrientation,
  onUpdatePipelineCapsule,
  onRefitPipelineCapsule,
  onTogglePipelineOverlay,
  onRebuildRigInstead,
  p2State,
  onRunPhase2,
  onRebuildFromLandmarks,
  onResetLandmarks,
  onConfirmArmsDown,
  onSelectLandmark,
  onEditLandmarkCoord,
  onTogglePhase2Options,
  onOpenRigEditorFromPipeline,
  p35State,
  onStartOneClickWizard,
  onResumeWizardAfterConfirm,
  onRunPhase3Skinning,
  onUpdateSkinOptions,
  onToggleSkinHeatmap,
  onAutoFixDoctor,
  onManualFixAction,
  onPlayProof3s,
  onUpdateWeightPaint,
  onUndoWeightPaint,
  onRedoWeightPaint,
  onExportS8Package,
  onImportS8Package,
  onRerunPipelineStage,
  onNotify,
}) => {
  const [showAdvancedRigEditor, setShowAdvancedRigEditor] = React.useState(false);
  const [showLegacyRigSection, setShowLegacyRigSection] = React.useState(false);
  const [showPhase6TestSuite, setShowPhase6TestSuite] = React.useState(false);
  const stepOrder = RIG_STEPS.map((s) => s.id);
  const activeIdx = currentStep ? stepOrder.indexOf(currentStep) : -1;
  const hasBlockingIssues = (analysis?.blockingIssues.length ?? 0) > 0;
  const hasNoTemplate = skeletonType === 'none';
  const hasExistingRig = (analysis?.existingBoneCount ?? 0) > 1 && (analysis?.skinnedMeshCount ?? 0) > 0;

  return (
    <aside className="w-[360px] shrink-0 bg-[#12151c] border-l border-slate-800/90 flex flex-col h-full overflow-hidden">
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        <section className="p-2.5 rounded bg-[#181c26] border border-slate-800 space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="text-slate-400">Trạng thái nhân vật</span>
            <span
              className={`px-2 py-0.5 rounded font-mono-tabular text-[11px] font-semibold border ${
                characterStatus === 'raw'
                  ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                  : characterStatus === 'rigged'
                    ? 'bg-sky-500/15 text-sky-300 border-sky-500/40'
                    : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
              }`}
            >
              {characterStatus}
            </span>
          </div>
          {characterHitbox && (
            <div className="text-[11px] text-slate-400 font-mono-tabular flex items-center justify-between">
              <span>Capsule fit:</span>
              <span>
                r={characterHitbox.radius}m · h={Number((characterHitbox.halfSegment * 2 + characterHitbox.radius * 2).toFixed(2))}m
              </span>
            </div>
          )}
          {characterStatus === 'raw' && (
            <div className="text-[11px] text-amber-300 font-medium">
              Cần rig trước khi tạo animation.
            </div>
          )}
          {characterNeedsCheck && (
            <div className="text-[11px] text-amber-300">
              Cần kiểm tra: Rig vừa thay đổi, các clip/socket/move cũ đã được đánh dấu kiểm tra lại.
            </div>
          )}
        </section>

        <section className="space-y-2.5">
          <h2 className="font-display text-sm font-semibold text-slate-100">Auto-Rig</h2>
          <div className="field-label text-[10px] uppercase tracking-wide">Model đầu vào</div>

          <div className="grid grid-cols-2 gap-2">
            <label className="flex items-center justify-center gap-1.5 py-2 px-2 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-700 text-[11px] text-slate-200 cursor-pointer">
              <Upload className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">Nhập (.glb/.obj/.fbx)</span>
              <input
                type="file"
                accept=".glb,.gltf,.obj,.fbx"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) onImportRawModel(f);
                  e.target.value = '';
                }}
              />
            </label>
            <button
              type="button"
              onClick={onLoadSampleUnrigged}
              className="flex items-center justify-center gap-1.5 py-2 px-2 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-700 text-[11px] text-amber-300"
            >
              <Sparkles className="w-3.5 h-3.5 shrink-0" />
              Mesh Thô Mẫu
            </button>
          </div>
          {onLoadMauThoRaw && (
            <button
              type="button"
              onClick={onLoadMauThoRaw}
              className="w-full py-1.5 px-2.5 rounded bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/40 text-[11px] font-medium text-sky-200"
            >
              Nạp mẫu AI thật: mau_tho.glb (S0 → S1 → S3)
            </button>
          )}
        </section>

        {p1State && (
          <Phase1PipelineSection
            state={p1State}
            onCancelWork={() => onCancelPipelineWork?.()}
            onUpdateNormalize={(patch) => onUpdatePipelineNormalize?.(patch)}
            onConfirmOrientation={() => onConfirmPipelineOrientation?.()}
            onUpdateCapsule={(ov) => onUpdatePipelineCapsule?.(ov)}
            onRefitCapsule={() => onRefitPipelineCapsule?.()}
            onToggleOverlay={(patch) => onTogglePipelineOverlay?.(patch)}
            onUseExistingSkeleton={onUseExistingSkeleton}
            onRebuildRigInstead={() => onRebuildRigInstead?.()}
          />
        )}

        {p2State && (
          <Phase2RigSection
            hasNormalizedModel={Boolean(p1State?.normalizeResult?.ok && p1State?.normalizeResult?.data)}
            state={p2State}
            onRunPhase2={() => onRunPhase2?.()}
            onRebuildFromLandmarks={() => onRebuildFromLandmarks?.()}
            onResetLandmarks={() => onResetLandmarks?.()}
            onConfirmArmsDown={() => onConfirmArmsDown?.()}
            onSelectLandmark={(name) => onSelectLandmark?.(name)}
            onEditLandmarkCoord={(name, pos) => onEditLandmarkCoord?.(name, pos)}
            onToggleOptions={(patch) => onTogglePhase2Options?.(patch)}
            onOpenRigEditor={() => {
              onOpenRigEditorFromPipeline?.();
              setShowAdvancedRigEditor(true);
            }}
          />
        )}

        {p35State && (
          <Phase3_5StudioSection
            hasRawModel={Boolean(p1State?.cleanResult?.ok && p1State?.cleanResult?.data)}
            cleanResult={p1State?.cleanResult ?? null}
            normalizeResult={p1State?.normalizeResult ?? null}
            capsuleResult={p1State?.capsuleResult ?? null}
            analysisResult={p2State?.analysisResult ?? null}
            landmarksResult={p2State?.landmarksResult ?? null}
            skeletonFitResult={p2State?.skeletonFitResult ?? null}
            boneNames={boneHierarchy.map((b) => b.name)}
            state={p35State}
            onStartOneClickWizard={() => onStartOneClickWizard?.()}
            onResumeWizardAfterConfirm={() => onResumeWizardAfterConfirm?.()}
            onRunSkinning={(opts) => onRunPhase3Skinning?.(opts)}
            onUpdateSkinOptions={(patch) => onUpdateSkinOptions?.(patch)}
            onToggleHeatmap={(enabled, boneName) => onToggleSkinHeatmap?.(enabled, boneName)}
            onAutoFixDoctor={() => onAutoFixDoctor?.()}
            onManualFixAction={(action) => onManualFixAction?.(action)}
            onPlayProof3s={() => onPlayProof3s?.()}
            onUpdateWeightPaint={(patch) => onUpdateWeightPaint?.(patch)}
            onUndoWeightPaint={() => onUndoWeightPaint?.()}
            onRedoWeightPaint={() => onRedoWeightPaint?.()}
            onExportS8Package={(allow) => onExportS8Package?.(allow)}
            onImportS8Package={(glb, prof) => onImportS8Package?.(glb, prof)}
            onRerunStage={(st) => onRerunPipelineStage?.(st)}
          />
        )}

        {errorMessage && (
          <div className="p-2.5 rounded bg-red-500/10 border border-red-500/50 text-xs text-red-200">
            {errorMessage}
          </div>
        )}

        {/* ModelAnalysisReport */}
        {analysis && (
          <section className="border-t border-slate-800 pt-3 space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-slate-200">
                Báo cáo phân tích Model
              </h3>
              <span className="text-[11px] font-mono-tabular text-slate-400 truncate max-w-[160px]">
                {analysis.modelName}
              </span>
            </div>

            <div className="grid grid-cols-3 gap-1.5 text-center bg-[#181c26] border border-slate-800 rounded p-2">
              <div>
                <div className="field-label text-[10px]">Tam giác</div>
                <div className="text-xs font-mono-tabular text-slate-100">
                  {analysis.triangleCount.toLocaleString('vi-VN')}
                </div>
              </div>
              <div>
                <div className="field-label text-[10px]">Số Mesh</div>
                <div className="text-xs font-mono-tabular text-slate-100">
                  {analysis.meshCount}
                </div>
              </div>
              <div>
                <div className="field-label text-[10px]">Chiều cao</div>
                <div className="text-xs font-mono-tabular text-slate-100">
                  {analysis.heightMeters}m
                </div>
              </div>
            </div>

            {analysis.blockingIssues.length > 0 && (
              <div className="p-2.5 rounded bg-red-500/10 border border-red-500/50 space-y-1">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-red-300">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  Lỗi chặn Auto-Rig:
                </div>
                {analysis.blockingIssues.map((msg, i) => (
                  <div key={i} className="text-[11px] text-red-200">
                    • {msg}
                  </div>
                ))}
              </div>
            )}

            {analysis.warnings.length > 0 && (
              <div className="p-2.5 rounded bg-amber-500/10 border border-amber-500/40 space-y-1">
                {analysis.warnings.map((w, i) => (
                  <div key={i} className="text-[11px] text-amber-200">
                    • {w}
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {/* Skeleton Selector & Trigger (Legacy / Existing Skeleton) */}
        <section className="border-t border-slate-800 pt-3 space-y-2.5">
          <button
            type="button"
            onClick={() => setShowLegacyRigSection((v) => !v)}
            className="w-full flex items-center justify-between px-2.5 py-1.5 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-700/80 text-xs text-slate-300 font-medium"
          >
            <span>Tuỳ chọn Template / Rig có sẵn</span>
            <span className="text-[11px] text-slate-400">
              {showLegacyRigSection ? 'Thu gọn' : 'Mở'}
            </span>
          </button>

          {showLegacyRigSection && (
            <div className="space-y-2.5">
              {skeletonType === 'human' && (
                <label className="block space-y-1">
                  <span className="text-[11px]">Template rig</span>
                  <select
                    value={rigTemplateId}
                    onChange={(event) => onSelectRigTemplate(event.target.value as RigTemplateId)}
                    className="w-full bg-[#181c26] border border-slate-700 rounded px-2.5 py-1.5 text-xs text-slate-100"
                  >
                    {RIG_TEMPLATES.map((template) => (
                      <option key={template.id} value={template.id}>{template.label} · {template.description}</option>
                    ))}
                  </select>
                </label>
              )}
              <label className="block space-y-1">
                <span className="text-[11px]">Khung xương</span>
                <select
                  value={skeletonType}
                  onChange={(e) => onSelectSkeletonType(e.target.value as SkeletonType)}
                  className="w-full bg-[#181c26] border border-slate-700 rounded px-2.5 py-1.5 text-xs text-slate-100"
                >
                  {SKELETON_TYPES.map((st) => (
                    <option key={st.id} value={st.id}>
                      {st.label}
                    </option>
                  ))}
                </select>
              </label>

              {skeletonType === 'human' && rigTemplateId === 'chibi-extras' && (
                <div className="grid grid-cols-3 gap-1 text-[10px] text-slate-300">
                  {(['ears', 'tail', 'cape'] as const).map((group) => (
                    <label key={group} className="flex items-center gap-1 rounded bg-[#181c26] border border-slate-800 px-1.5 py-1">
                      <input type="checkbox" checked={rigExtras[group]} onChange={(event) => onToggleRigExtra(group, event.target.checked)} />
                      {group === 'ears' ? 'Tai' : group === 'tail' ? 'Đuôi' : 'Áo choàng'}
                    </label>
                  ))}
                </div>
              )}

              {skeletonType === 'human' && (rigTemplateId === 'chibi' || rigTemplateId === 'chibi-extras') && (
                <label className="block text-[10px] text-slate-400">
                  Độ cứng vùng đầu · {Math.round(rigHeadStiffness * 100)}%
                  <input type="range" min="0.5" max="0.98" step="0.01" value={rigHeadStiffness} onChange={(event) => onSetRigHeadStiffness(Number(event.target.value))} className="w-full accent-emerald-500" />
                </label>
              )}

              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={guidedWizardMode}
                  onChange={(e) => onToggleGuidedWizard(e.target.checked)}
                  className="accent-amber-500"
                />
                <span>Xác nhận skeleton trước khi skin</span>
              </label>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={hasBlockingIssues || hasNoTemplate}
                  onClick={onStartAutoRig}
                  title={hasNoTemplate ? 'Chọn template hoặc dùng skeleton có sẵn.' : undefined}
                  className="flex-1 flex items-center justify-center gap-1.5 py-2 px-3 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-40 disabled:cursor-not-allowed text-slate-950 font-semibold text-xs"
                >
                  <Wand2 className="w-3.5 h-3.5" />
                  Tạo rig tự động (Legacy)
                </button>
                {analysis && !rigSummary && (
                  <button
                    type="button"
                    onClick={onCancelStaging}
                    className="py-2 px-2.5 rounded bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 border border-slate-700"
                  >
                    Huỷ
                  </button>
                )}
              </div>

              {hasNoTemplate && (
                <p className="text-[11px] text-amber-200">
                  Chọn template hoặc dùng skeleton có sẵn.
                </p>
              )}

              {hasExistingRig && (
                <button
                  type="button"
                  disabled={hasBlockingIssues}
                  onClick={onUseExistingSkeleton}
                  className="w-full flex items-center justify-center gap-1.5 py-2 px-3 rounded bg-emerald-500/15 hover:bg-emerald-500/25 disabled:opacity-40 disabled:cursor-not-allowed border border-emerald-500/40 text-emerald-200 font-semibold text-xs"
                >
                  Dùng skeleton có sẵn · giữ {analysis?.existingBoneCount} xương / {analysis?.skinnedMeshCount} skin
                </button>
              )}
            </div>
          )}
        </section>

        {/* Legacy Step Progress List (only shown when legacy rig flow is active or expanded) */}
        {(showLegacyRigSection || currentStep !== null || wizardAwaitingConfirm) && (
          <section className="border-t border-slate-800 pt-3 space-y-1.5">
            <h3 className="text-xs font-semibold text-slate-300">Tiến trình quy trình (Legacy)</h3>
            {RIG_STEPS.map((st, idx) => {
              const done = rigSummary ? true : activeIdx > idx;
              const current = !rigSummary && activeIdx === idx;
              return (
                <div
                  key={st.id}
                  className={`flex items-center justify-between px-2.5 py-1.5 rounded text-xs border ${
                    current
                      ? 'bg-amber-500/15 border-amber-500/50 text-amber-200'
                      : done
                        ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                        : 'bg-[#181c26] border-slate-800 text-slate-500'
                  }`}
                >
                  <span>{st.label}</span>
                  <span className="text-[10px] font-mono-tabular">
                    {done ? 'Xong' : current ? 'Đang chờ' : '—'}
                  </span>
                </div>
              );
            })}

            {wizardAwaitingConfirm && (
              <div className="p-2.5 rounded bg-amber-500/10 border border-amber-500/40 space-y-2 mt-2">
                <div className="text-xs text-amber-200">
                  Đang tạm dừng tại bước <strong>EditSkeleton</strong>. Kiểm tra tỷ lệ khung xương mẫu rồi nhấn Tiếp tục để thực hiện WeightSkin.
                </div>
                <button
                  type="button"
                  onClick={onContinueWizard}
                  className="w-full py-1.5 px-3 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs"
                >
                  Tiếp tục (WeightSkin & BindPose)
                </button>
              </div>
            )}
          </section>
        )}

        {/* Rig Quality Summary */}
        {rigSummary && (
          <section className="border-t border-slate-800 pt-3 space-y-2.5">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-300">
              <CheckCircle2 className="w-4 h-4" />
              Tổng kết chất lượng Rig
            </div>

            <div className="grid grid-cols-3 gap-2 bg-[#181c26] border border-slate-800 rounded p-2.5 text-xs">
              <div>
                <div className="field-label text-[10px]">Số lượng xương</div>
                <div className="font-mono-tabular text-slate-100">{rigSummary.boneCount} bones</div>
              </div>
              <div>
                <div className="field-label text-[10px]">Skin mềm</div>
                <div className="font-mono-tabular text-slate-100">
                  {rigSummary.softSkinnedMeshCount ?? rigSummary.skinnedMeshCount} mesh
                </div>
              </div>
              <div>
                <div className="field-label text-[10px]">Gán cứng</div>
                <div className="font-mono-tabular text-slate-100">{rigSummary.rigidMeshCount ?? 0} mesh</div>
              </div>
            </div>

            {rigSummary.unskinnedMeshNames.length > 0 && (
              <div className="p-2 rounded bg-red-500/10 border border-red-500/50 text-[11px] text-red-200">
                Lỗi: Có mesh chưa được gán weight: {rigSummary.unskinnedMeshNames.join(', ')}
              </div>
            )}

            {(rigSummary.warnings?.length ?? 0) > 0 && (
              <div className="p-2 rounded bg-amber-500/10 border border-amber-500/40 space-y-1">
                {rigSummary.warnings?.map((warning, index) => (
                  <div key={index} className="text-[11px] text-amber-200">{warning}</div>
                ))}
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={onTestSampleIdle}
                className="flex items-center justify-center gap-1.5 py-2 px-2 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-100"
              >
                <Play className="w-3.5 h-3.5" />
                Kiểm tra mẫu Idle
              </button>
              <button
                type="button"
                onClick={onGoToPoseAnimator}
                className="py-2 px-2 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs"
              >
                Tạo Animation →
              </button>
            </div>
          </section>
        )}

        <section className="border-t border-slate-800 pt-3 space-y-3">
          <button
            type="button"
            onClick={() => setShowAdvancedRigEditor((v) => !v)}
            className="w-full flex items-center justify-between px-2.5 py-2 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-700/80 text-xs text-slate-200 font-medium"
          >
            <span>Nâng cao: Rig Editor</span>
            <span className="text-[11px] text-slate-400">
              {showAdvancedRigEditor ? 'Thu gọn' : 'Mở'}
            </span>
          </button>
          {showAdvancedRigEditor && (
            <div>
              <RigEditorPanel
                engine={engine}
                bones={boneHierarchy}
                selectedBone={selectedRigBone}
                onSelectBone={onSelectRigBone}
                onStructureChanged={onRigStructureChanged}
              />
            </div>
          )}

          <button
            type="button"
            onClick={() => setShowPhase6TestSuite((v) => !v)}
            className="w-full flex items-center justify-between px-2.5 py-2 rounded bg-[#181c26] hover:bg-slate-800 border border-amber-500/30 text-xs text-amber-200 font-medium"
          >
            <span>Kiểm thử Pipeline (A–H)</span>
            <span className="text-[11px] text-slate-400">
              {showPhase6TestSuite ? 'Thu gọn' : 'Mở'}
            </span>
          </button>
          {showPhase6TestSuite && (
            <Phase6TestRunnerSection
              getRendererMemory={() => engine?.getRendererMemoryStats() ?? { geometries: 0, textures: 0 }}
              onNotify={onNotify}
            />
          )}
        </section>
      </div>
    </aside>
  );
};
