import React from 'react';
import { AlertTriangle, CheckCircle2, Play, Sparkles, Upload, Wand2 } from 'lucide-react';
import {
  SKELETON_TYPES,
  type ModelAnalysisReport,
  type RigProcessStep,
  type RigQualitySummary,
  type SkeletonType,
} from '../rigging/AutoRigWorkflow';

interface AutoRigPanelProps {
  analysis: ModelAnalysisReport | null;
  skeletonType: SkeletonType;
  currentStep: RigProcessStep | null;
  wizardAwaitingConfirm: boolean;
  guidedWizardMode: boolean;
  rigSummary: RigQualitySummary | null;
  errorMessage: string | null;
  onSelectSkeletonType: (t: SkeletonType) => void;
  onToggleGuidedWizard: (val: boolean) => void;
  onImportRawModel: (file: File) => void;
  onLoadSampleUnrigged: () => void;
  onStartAutoRig: () => void;
  onContinueWizard: () => void;
  onCancelStaging: () => void;
  onTestSampleIdle: () => void;
  onGoToPoseAnimator: () => void;
}

const RIG_STEPS: { id: RigProcessStep; label: string }[] = [
  { id: 'LoadModel', label: '1. Nạp & Phân tích Model' },
  { id: 'LoadSkeleton', label: '2. Đặt Skeleton mẫu' },
  { id: 'EditSkeleton', label: '3. Căn chỉnh khớp xương' },
  { id: 'WeightSkin', label: '4. Tự động Skin Weight' },
  { id: 'BindPose', label: '5. Hoàn tất Bind Pose' },
];

export const AutoRigPanel: React.FC<AutoRigPanelProps> = ({
  analysis,
  skeletonType,
  currentStep,
  wizardAwaitingConfirm,
  guidedWizardMode,
  rigSummary,
  errorMessage,
  onSelectSkeletonType,
  onToggleGuidedWizard,
  onImportRawModel,
  onLoadSampleUnrigged,
  onStartAutoRig,
  onContinueWizard,
  onCancelStaging,
  onTestSampleIdle,
  onGoToPoseAnimator,
}) => {
  const stepOrder = RIG_STEPS.map((s) => s.id);
  const activeIdx = currentStep ? stepOrder.indexOf(currentStep) : -1;
  const hasBlockingIssues = (analysis?.blockingIssues.length ?? 0) > 0;

  return (
    <aside className="w-[360px] shrink-0 bg-[#12151c] border-l border-slate-800/90 flex flex-col h-full overflow-hidden">
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        <section className="space-y-2.5">
          <h2 className="font-display text-sm font-semibold text-slate-100">
            Auto-Rig nhanh (Phase R)
          </h2>
          <p className="text-xs text-slate-400 leading-relaxed">
            Nhập mô hình 3D (.glb / .gltf) chưa có xương hoặc dùng mesh mẫu để tự động đặt skeleton và skin weight.
          </p>

          <div className="grid grid-cols-2 gap-2">
            <label className="flex items-center justify-center gap-1.5 py-2 px-2.5 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-700 text-xs text-slate-200 cursor-pointer">
              <Upload className="w-3.5 h-3.5" />
              Nhập Model (.glb)
              <input
                type="file"
                accept=".glb,.gltf"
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
              className="flex items-center justify-center gap-1.5 py-2 px-2.5 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-700 text-xs text-amber-300"
            >
              <Sparkles className="w-3.5 h-3.5" />
              Mesh Thô Mẫu
            </button>
          </div>
        </section>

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
                <div className="text-[10px] text-slate-400">Tam giác</div>
                <div className="text-xs font-mono-tabular text-slate-100">
                  {analysis.triangleCount.toLocaleString('vi-VN')}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-slate-400">Số Mesh</div>
                <div className="text-xs font-mono-tabular text-slate-100">
                  {analysis.meshCount}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-slate-400">Chiều cao</div>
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

        {/* Skeleton Selector & Trigger */}
        <section className="border-t border-slate-800 pt-3 space-y-2.5">
          <label className="block space-y-1">
            <span className="text-[11px] text-slate-400">Loại khung xương (11 loại chuẩn)</span>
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

          <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={guidedWizardMode}
              onChange={(e) => onToggleGuidedWizard(e.target.checked)}
              className="accent-amber-500"
            />
            <span>Dừng tại bước EditSkeleton để xác nhận trước khi Skin</span>
          </label>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={hasBlockingIssues}
              onClick={onStartAutoRig}
              className="flex-1 flex items-center justify-center gap-1.5 py-2 px-3 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-40 disabled:cursor-not-allowed text-slate-950 font-semibold text-xs"
            >
              <Wand2 className="w-3.5 h-3.5" />
              Tạo rig tự động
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
        </section>

        {/* Step Progress List */}
        <section className="border-t border-slate-800 pt-3 space-y-1.5">
          <h3 className="text-xs font-semibold text-slate-300">Tiến trình quy trình</h3>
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

        {/* Rig Quality Summary */}
        {rigSummary && (
          <section className="border-t border-slate-800 pt-3 space-y-2.5">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-300">
              <CheckCircle2 className="w-4 h-4" />
              Tổng kết chất lượng Rig
            </div>

            <div className="grid grid-cols-2 gap-2 bg-[#181c26] border border-slate-800 rounded p-2.5 text-xs">
              <div>
                <div className="text-[10px] text-slate-400">Số lượng xương</div>
                <div className="font-mono-tabular text-slate-100">{rigSummary.boneCount} bones</div>
              </div>
              <div>
                <div className="text-[10px] text-slate-400">Mesh đã Skin</div>
                <div className="font-mono-tabular text-slate-100">
                  {rigSummary.skinnedMeshCount} mesh
                </div>
              </div>
            </div>

            {rigSummary.unskinnedMeshNames.length > 0 && (
              <div className="p-2 rounded bg-red-500/10 border border-red-500/50 text-[11px] text-red-200">
                Lỗi: Có mesh chưa được gán weight: {rigSummary.unskinnedMeshNames.join(', ')}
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
      </div>
    </aside>
  );
};
