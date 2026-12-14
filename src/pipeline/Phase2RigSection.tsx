import React from 'react';
import {
  AlertTriangle,
  Bone,
  Check,
  CheckCircle2,
  Crosshair,
  RefreshCw,
  RotateCcw,
  Wrench,
  XCircle,
} from 'lucide-react';
import type { LandmarkOverrides } from './s4Landmarks';
import type {
  BodyAnalysis,
  LandmarkName,
  Landmarks,
  SkeletonFit,
  StageResult,
} from './types';

export interface Phase2PipelineState {
  busy: boolean;
  analysisResult: StageResult<BodyAnalysis> | null;
  landmarksResult: StageResult<Landmarks> | null;
  skeletonFitResult: StageResult<SkeletonFit> | null;
  landmarkOverrides: LandmarkOverrides;
  armsConfirmed: boolean;
  editLandmarksEnabled: boolean;
  mirrorLandmarks: boolean;
  showLandmarks: boolean;
  showSkeleton: boolean;
  selectedLandmark: LandmarkName | null;
}

interface Phase2RigSectionProps {
  hasNormalizedModel: boolean;
  state: Phase2PipelineState;
  onRunPhase2: () => void;
  onRebuildFromLandmarks: () => void;
  onResetLandmarks: () => void;
  onConfirmArmsDown: () => void;
  onSelectLandmark: (name: LandmarkName | null) => void;
  onEditLandmarkCoord: (name: LandmarkName, pos: [number, number, number]) => void;
  onToggleOptions: (patch: {
    editLandmarksEnabled?: boolean;
    mirrorLandmarks?: boolean;
    showLandmarks?: boolean;
    showSkeleton?: boolean;
  }) => void;
  onOpenRigEditor: () => void;
}

const LANDMARK_LABELS: Record<LandmarkName, string> = {
  head_top: 'Đỉnh đầu',
  chin_neck: 'Cằm / Cổ',
  shoulder_l: 'Vai trái (+X)',
  shoulder_r: 'Vai phải (-X)',
  elbow_l: 'Khuỷu trái',
  elbow_r: 'Khuỷu phải',
  wrist_l: 'Cổ tay trái',
  wrist_r: 'Cổ tay phải',
  hip_center: 'Tâm hông',
  crotch: 'Đáy háng',
  knee_l: 'Gối trái',
  knee_r: 'Gối phải',
  ankle_l: 'Cổ chân trái',
  ankle_r: 'Cổ chân phải',
  toe_l: 'Mũi chân trái',
  toe_r: 'Mũi chân phải',
};

const LANDMARK_ORDER: LandmarkName[] = [
  'head_top',
  'chin_neck',
  'shoulder_l',
  'shoulder_r',
  'elbow_l',
  'elbow_r',
  'wrist_l',
  'wrist_r',
  'hip_center',
  'crotch',
  'knee_l',
  'knee_r',
  'ankle_l',
  'ankle_r',
  'toe_l',
  'toe_r',
];

export const Phase2RigSection: React.FC<Phase2RigSectionProps> = ({
  hasNormalizedModel,
  state,
  onRunPhase2,
  onRebuildFromLandmarks,
  onResetLandmarks,
  onConfirmArmsDown,
  onSelectLandmark,
  onEditLandmarkCoord,
  onToggleOptions,
  onOpenRigEditor,
}) => {
  const [showBonesList, setShowBonesList] = React.useState(false);

  if (!hasNormalizedModel) return null;

  const analysis = state.analysisResult?.data;
  const landmarks = state.landmarksResult?.data;
  const fit = state.skeletonFitResult?.data;

  const selectedPt =
    state.selectedLandmark && landmarks ? landmarks.points[state.selectedLandmark] : null;

  return (
    <div className="space-y-3 border-t border-slate-800 pt-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-sky-200">
          Phase 2 · Phân tích, Landmark & Skeleton Fit
        </span>
        <button
          type="button"
          disabled={state.busy}
          onClick={onRunPhase2}
          className="flex items-center gap-1 py-1 px-2 rounded bg-sky-500/20 hover:bg-sky-500/30 border border-sky-500/50 text-[11px] text-sky-200 disabled:opacity-40"
        >
          <RefreshCw className={`w-3 h-3 ${state.busy ? 'animate-spin' : ''}`} />
          Chạy S2→S5
        </button>
      </div>

      {/* S2 Full Analysis */}
      {analysis && (
        <section className="p-2.5 rounded bg-[#181c26] border border-slate-800 space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-200">S2 · Voxel 64³ & PCA Tay</span>
            <span className="font-mono-tabular text-[10px] text-slate-400">
              {state.analysisResult?.ms.toFixed(0)} ms
            </span>
          </div>

          <div className="grid grid-cols-4 gap-1 text-center text-[10px] bg-[#12151c] rounded p-1.5 border border-slate-800/80">
            <div>
              <div className="text-slate-400">Voxel</div>
              <div className="font-mono-tabular text-slate-100">
                {analysis.voxelGrid
                  ? `${analysis.voxelGrid.dims[0]}×${analysis.voxelGrid.dims[1]}×${analysis.voxelGrid.dims[2]}`
                  : '—'}
              </div>
            </div>
            <div>
              <div className="text-slate-400">Tỉ lệ đầu</div>
              <div className="font-mono-tabular text-sky-300">
                {(analysis.headRatio * 100).toFixed(1)}% ({analysis.proportion})
              </div>
            </div>
            <div>
              <div className="text-slate-400">Dáng</div>
              <div
                className={`font-mono-tabular ${
                  analysis.poseType === 'arms_down' ? 'text-orange-300 font-semibold' : 'text-slate-100'
                }`}
              >
                {analysis.poseType}
              </div>
            </div>
            <div>
              <div className="text-slate-400">Đối xứng</div>
              <div
                className={`font-mono-tabular ${
                  analysis.symmetryScore < 0.8 ? 'text-amber-300' : 'text-emerald-300'
                }`}
              >
                {Math.round(analysis.symmetryScore * 100)}%
              </div>
            </div>
          </div>

          {analysis.slices128 && (
            <div className="text-[10px] text-slate-400 font-mono-tabular flex items-center justify-between">
              <span>{analysis.slices128.length} lát cắt ngang</span>
              <span>
                {analysis.voxelGrid
                  ? `${analysis.voxelGrid.filledCount.toLocaleString('vi-VN')} voxel đặc`
                  : ''}
              </span>
            </div>
          )}

          {(state.analysisResult?.warnings?.length ?? 0) > 0 && (
            <div className="p-2 rounded bg-amber-500/10 border border-amber-500/40 text-[11px] text-amber-200 space-y-0.5">
              {state.analysisResult?.warnings.map((w, i) => (
                <div key={i}>• {w}</div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* S4 Landmarks */}
      {landmarks && (
        <section className="p-2.5 rounded bg-[#181c26] border border-slate-800 space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-200">
              S4 · Chỉnh landmark (16 điểm)
            </span>
            <span className="font-mono-tabular text-[10px] text-slate-400">
              {state.landmarksResult?.ms.toFixed(0)} ms
            </span>
          </div>

          {landmarks.needsArmsConfirmation && !landmarks.armsConfirmed && (
            <div className="p-2 rounded bg-orange-500/15 border border-orange-500/50 space-y-2">
              <div className="text-[11px] text-orange-200 flex items-start gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-orange-400" />
                <span>
                  Tay sát thân (<strong>{landmarks.poseType}</strong>) — không tự đoán mù. Bật{' '}
                  <strong>"Chỉnh landmark"</strong> để kéo các điểm màu cam (vai/khuỷu/cổ tay) trên mesh, rồi xác nhận.
                </span>
              </div>
              <button
                type="button"
                onClick={onConfirmArmsDown}
                className="w-full flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded bg-orange-500 hover:bg-orange-400 text-slate-950 font-semibold text-xs"
              >
                <Check className="w-3.5 h-3.5" />
                Xác nhận tay ({landmarks.poseType})
              </button>
            </div>
          )}

          {(state.landmarksResult?.warnings?.length ?? 0) > 0 && (
            <div className="p-2 rounded bg-amber-500/10 border border-amber-500/40 text-[11px] text-amber-200 space-y-0.5">
              {state.landmarksResult?.warnings.map((w, i) => (
                <div key={i}>• {w}</div>
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-200">
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={state.editLandmarksEnabled}
                onChange={(e) => onToggleOptions({ editLandmarksEnabled: e.target.checked })}
                className="accent-orange-400"
              />
              <Crosshair className="w-3 h-3 text-orange-400" />
              <span className="font-medium">Chỉnh landmark</span>
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={state.mirrorLandmarks}
                onChange={(e) => onToggleOptions({ mirrorLandmarks: e.target.checked })}
                className="accent-cyan-400"
              />
              <span>Đối xứng</span>
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={state.showLandmarks}
                onChange={(e) => onToggleOptions({ showLandmarks: e.target.checked })}
                className="accent-emerald-400"
              />
              <span>Hiện điểm</span>
            </label>
          </div>

          <div className="grid grid-cols-2 gap-1 max-h-40 overflow-y-auto p-1 rounded bg-[#12151c] border border-slate-800/80">
            {LANDMARK_ORDER.map((key) => {
              const pt = landmarks.points[key];
              if (!pt) return null;
              const lowConf = pt.confidence < 0.7;
              const selected = state.selectedLandmark === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => onSelectLandmark(selected ? null : key)}
                  className={`flex items-center justify-between px-1.5 py-1 rounded text-[10px] border text-left ${
                    selected
                      ? 'bg-amber-500/20 border-amber-400 text-amber-100'
                      : lowConf
                        ? 'bg-orange-500/15 border-orange-500/40 text-orange-200'
                        : 'bg-[#181c26] border-slate-800 text-slate-300 hover:border-slate-700'
                  }`}
                >
                  <span className="truncate flex items-center gap-1">
                    <span
                      className={`inline-block w-1.5 h-1.5 rounded-full shrink-0 ${
                        selected
                          ? 'bg-yellow-400'
                          : lowConf
                            ? 'bg-orange-500'
                            : pt.userEdited
                              ? 'bg-sky-400'
                              : 'bg-emerald-400'
                      }`}
                    />
                    <span className="truncate">{LANDMARK_LABELS[key]}</span>
                  </span>
                  <span className="font-mono-tabular text-[9px] ml-1 shrink-0">
                    {Math.round(pt.confidence * 100)}%
                  </span>
                </button>
              );
            })}
          </div>

          {state.selectedLandmark && selectedPt && (
            <div className="p-2 rounded bg-[#12151c] border border-slate-700/80 space-y-1.5">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-semibold text-amber-200">
                  {LANDMARK_LABELS[state.selectedLandmark]} ({state.selectedLandmark})
                </span>
                <span className="font-mono-tabular text-[10px] text-slate-400">
                  {selectedPt.userEdited ? 'Đã chỉnh tay' : 'Tự động'}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-1.5 text-[10px]">
                {(['X', 'Y', 'Z'] as const).map((axis, idx) => (
                  <label key={axis} className="space-y-0.5">
                    <span className="text-slate-400">{axis} (m)</span>
                    <input
                      type="number"
                      step={0.01}
                      value={Number(selectedPt.pos[idx].toFixed(3))}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        if (!Number.isFinite(val)) return;
                        const next: [number, number, number] = [...selectedPt.pos];
                        next[idx] = val;
                        onEditLandmarkCoord(state.selectedLandmark!, next);
                      }}
                      className="w-full bg-[#181c26] border border-slate-700 rounded px-1.5 py-0.5 font-mono-tabular text-slate-100"
                    />
                  </label>
                ))}
              </div>
            </div>
          )}

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={state.busy}
              onClick={onRebuildFromLandmarks}
              className="flex-1 flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold text-xs disabled:opacity-40"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Dựng lại từ landmark
            </button>
            <button
              type="button"
              disabled={state.busy}
              onClick={onResetLandmarks}
              title="Khôi phục landmark tự động"
              className="flex items-center gap-1 py-1.5 px-2 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] text-slate-200"
            >
              <RotateCcw className="w-3 h-3" />
              Đặt lại
            </button>
          </div>
        </section>
      )}

      {/* S5 Skeleton Fit + Sanity Checks */}
      {fit && (
        <section className="p-2.5 rounded bg-[#181c26] border border-slate-800 space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-200 flex items-center gap-1.5">
              <Bone className="w-3.5 h-3.5 text-cyan-400" />
              S5 · Skeleton Fit ({fit.bones.length} xương)
            </span>
            <span
              className={`px-1.5 py-0.5 rounded font-mono-tabular text-[10px] font-semibold border ${
                fit.sanityPassed
                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                  : 'bg-red-500/15 text-red-300 border-red-500/40'
              }`}
            >
              {fit.sanityPassed ? 'SANITY PASS' : 'SANITY FAIL'}
            </span>
          </div>

          <div className="grid grid-cols-3 gap-1.5 text-center text-[10px] bg-[#12151c] rounded p-1.5 border border-slate-800/80">
            <div>
              <div className="text-slate-400">Template</div>
              <div className="font-mono-tabular text-sky-300">{fit.templateId}</div>
            </div>
            <div>
              <div className="text-slate-400">Sai lệch ĐX</div>
              <div
                className={`font-mono-tabular ${
                  fit.symmetryError <= 0.015 ? 'text-emerald-300' : 'text-amber-300'
                }`}
              >
                {(fit.symmetryError * 100).toFixed(2)}%
              </div>
            </div>
            <div>
              <div className="text-slate-400">Thời gian</div>
              <div className="font-mono-tabular text-slate-100">
                {state.skeletonFitResult?.ms.toFixed(0)} ms
              </div>
            </div>
          </div>

          {/* Hard Sanity Rules Table */}
          <div className="space-y-1">
            {fit.sanityChecks.map((chk) => (
              <div
                key={chk.id}
                className={`flex items-start gap-1.5 p-1.5 rounded text-[10px] border ${
                  chk.status === 'PASS'
                    ? 'bg-emerald-500/5 border-emerald-500/25 text-emerald-200'
                    : 'bg-red-500/15 border-red-500/50 text-red-200'
                }`}
              >
                {chk.status === 'PASS' ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                ) : (
                  <XCircle className="w-3.5 h-3.5 text-red-400 shrink-0 mt-0.5" />
                )}
                <span>{chk.message}</span>
              </div>
            ))}
          </div>

          <div className="flex items-center justify-between gap-2 text-[11px]">
            <label className="flex items-center gap-1.5 text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={state.showSkeleton}
                onChange={(e) => onToggleOptions({ showSkeleton: e.target.checked })}
                className="accent-cyan-400"
              />
              <span>Hiện Skeleton Fit</span>
            </label>
            <button
              type="button"
              onClick={() => setShowBonesList((v) => !v)}
              className="text-slate-400 hover:text-slate-200 underline text-[10px]"
            >
              {showBonesList ? 'Ẩn danh sách xương' : `Xem ${fit.bones.length} xương & độ dài`}
            </button>
          </div>

          {showBonesList && (
            <div className="max-h-40 overflow-auto rounded bg-[#12151c] border border-slate-800">
              <table className="w-full text-[10px] font-mono-tabular text-left border-collapse">
                <thead className="bg-[#181c26] text-slate-400 sticky top-0">
                  <tr>
                    <th className="p-1.5">Xương</th>
                    <th className="p-1.5">Dài (cm)</th>
                    <th className="p-1.5">Roll</th>
                    <th className="p-1.5">Tin cậy</th>
                  </tr>
                </thead>
                <tbody>
                  {fit.bones.map((b) => (
                    <tr key={b.name} className="border-t border-slate-800/70 text-slate-200">
                      <td className="p-1.5">{b.name}</td>
                      <td className="p-1.5">{(b.length * 100).toFixed(1)}</td>
                      <td className="p-1.5 text-slate-400">{(b.roll * 57.3).toFixed(0)}°</td>
                      <td
                        className={`p-1.5 ${
                          b.confidence < 0.7 ? 'text-orange-300' : 'text-emerald-300'
                        }`}
                      >
                        {Math.round(b.confidence * 100)}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <button
            type="button"
            onClick={onOpenRigEditor}
            className="w-full flex items-center justify-center gap-1.5 py-2 px-3 rounded bg-slate-800 hover:bg-slate-700 border border-cyan-500/40 text-xs font-semibold text-cyan-200"
          >
            <Wrench className="w-3.5 h-3.5" />
            Mở Rig Editor
          </button>
        </section>
      )}
    </div>
  );
};
