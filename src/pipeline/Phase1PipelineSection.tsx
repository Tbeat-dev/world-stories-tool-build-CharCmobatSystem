import React from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpDown,
  Box,
  Check,
  CheckCircle2,
  FlaskConical,
  RefreshCw,
  RotateCw,
  Upload,
  XCircle,
} from 'lucide-react';
import { runPhase1SelfTests, type SelfTestSuiteResult } from './selftest/runPhase1SelfTests';
import type {
  AxisDirection,
  BodyAnalysis,
  CapsuleFit,
  CapsuleOverrides,
  CleanMesh,
  NormalizedMesh,
  NormalizeOptions,
  StageResult,
  UnitScaleGuess,
} from './types';

export interface Phase1PipelineState {
  busy: boolean;
  progressText: string | null;
  progressRatio: number;
  cleanResult: StageResult<CleanMesh> | null;
  normalizeResult: StageResult<NormalizedMesh> | null;
  capsuleResult: StageResult<{ analysis: BodyAnalysis; capsule: CapsuleFit }> | null;
  normalizeOptions: NormalizeOptions;
  capsuleOverrides: CapsuleOverrides;
  showFacingArrow: boolean;
  showCapsule: boolean;
  showOldBbox: boolean;
}

interface Phase1PipelineSectionProps {
  state: Phase1PipelineState;
  onCancelWork: () => void;
  onUpdateNormalize: (patch: Partial<NormalizeOptions>) => void;
  onConfirmOrientation: () => void;
  onUpdateCapsule: (overrides: CapsuleOverrides) => void;
  onRefitCapsule: () => void;
  onToggleOverlay: (patch: {
    showFacingArrow?: boolean;
    showCapsule?: boolean;
    showOldBbox?: boolean;
  }) => void;
  onUseExistingSkeleton: () => void;
  onRebuildRigInstead: () => void;
}

const UP_AXIS_CYCLE: AxisDirection[] = ['Y', 'Z', '-Z', 'X', '-X', '-Y'];

export const Phase1PipelineSection: React.FC<Phase1PipelineSectionProps> = ({
  state,
  onCancelWork,
  onUpdateNormalize,
  onConfirmOrientation,
  onUpdateCapsule,
  onRefitCapsule,
  onToggleOverlay,
  onUseExistingSkeleton,
  onRebuildRigInstead,
}) => {
  const [selfTestOpen, setSelfTestOpen] = React.useState(false);
  const [selfTestRunning, setSelfTestRunning] = React.useState(false);
  const [selfTestStatusMsg, setSelfTestStatusMsg] = React.useState<string | null>(null);
  const [selfTestResult, setSelfTestResult] = React.useState<SelfTestSuiteResult | null>(null);
  const [extraRealFiles, setExtraRealFiles] = React.useState<{ name: string; buffer: ArrayBuffer }[]>([]);

  const clean = state.cleanResult?.data;
  const norm = state.normalizeResult?.data;
  const cap = state.capsuleResult?.data?.capsule;
  const analysis = state.capsuleResult?.data?.analysis;

  const handleRunSelfTests = async () => {
    setSelfTestOpen(true);
    setSelfTestRunning(true);
    setSelfTestStatusMsg('Đang khởi tạo bộ kiểm thử...');
    try {
      const res = await runPhase1SelfTests({
        includeMauTho: true,
        extraFiles: extraRealFiles,
        useWorker: true,
        onProgress: (msg) => setSelfTestStatusMsg(msg),
      });
      setSelfTestResult(res);
      setSelfTestStatusMsg(null);
    } catch (err) {
      setSelfTestStatusMsg(
        `Lỗi chạy kiểm thử: ${err instanceof Error ? err.message : 'Không xác định'}`
      );
    } finally {
      setSelfTestRunning(false);
    }
  };

  const handleAddRealTestFile = async (file: File) => {
    try {
      const buffer = await file.arrayBuffer();
      setExtraRealFiles((prev) => {
        const filtered = prev.filter((f) => f.name !== file.name);
        return [...filtered, { name: file.name, buffer }];
      });
      setSelfTestOpen(true);
    } catch (err) {
      setSelfTestStatusMsg(
        `Không đọc được file ${file.name}: ${err instanceof Error ? err.message : 'Lỗi file'}`
      );
    }
  };

  const radiusCm = Number(((state.capsuleOverrides.radiusMeters ?? cap?.radius ?? 0.25) * 100).toFixed(1));
  const heightCm = Number(((state.capsuleOverrides.heightMeters ?? cap?.height ?? 1.8) * 100).toFixed(1));
  const offsetYCm = Number(((state.capsuleOverrides.offsetYMeters ?? cap?.offsetY ?? 0) * 100).toFixed(1));

  return (
    <div className="space-y-3">
      {/* Worker Progress + Cancel */}
      {state.busy && (
        <section className="p-2.5 rounded bg-sky-500/10 border border-sky-500/40 space-y-2">
          <div className="flex items-center justify-between gap-2 text-xs text-sky-200">
            <span className="flex items-center gap-1.5 truncate">
              <Activity className="w-3.5 h-3.5 animate-pulse shrink-0" />
              <span className="truncate">{state.progressText || 'Đang xử lý trong Worker...'}</span>
            </span>
            <button
              type="button"
              onClick={onCancelWork}
              className="px-2 py-0.5 rounded bg-red-500/20 hover:bg-red-500/35 border border-red-500/50 text-[11px] text-red-200 shrink-0"
            >
              Huỷ
            </button>
          </div>
          <div className="h-1.5 rounded bg-slate-800 overflow-hidden">
            <div
              className="h-full bg-sky-400 transition-all duration-150"
              style={{ width: `${Math.max(12, Math.round(state.progressRatio * 100))}%` }}
            />
          </div>
        </section>
      )}

      {/* Stage errors (never uncaught) */}
      {state.cleanResult && !state.cleanResult.ok && (
        <div className="p-2.5 rounded bg-red-500/10 border border-red-500/50 text-xs text-red-200 space-y-1">
          <div className="font-semibold flex items-center gap-1.5">
            <XCircle className="w-3.5 h-3.5 shrink-0" />
            Lỗi làm sạch mô hình (S0)
          </div>
          {state.cleanResult.errors.map((e, i) => (
            <div key={i} className="text-[11px]">• {e}</div>
          ))}
        </div>
      )}

      {/* S0 Summary + Pre-rigged Choice */}
      {clean && (
        <section className="p-2.5 rounded bg-[#181c26] border border-slate-800 space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-200">S0 · Làm sạch & Tách khối</span>
            <span className="font-mono-tabular text-[10px] text-slate-400">
              {state.cleanResult?.ms.toFixed(0)} ms
            </span>
          </div>
          <div className="grid grid-cols-3 gap-1.5 text-center text-[11px] bg-[#12151c] rounded p-1.5 border border-slate-800/80">
            <div>
              <div className="text-[10px] text-slate-400">Tam giác</div>
              <div className="font-mono-tabular text-slate-100">
                {clean.triCount.toLocaleString('vi-VN')}
              </div>
            </div>
            <div>
              <div className="text-[10px] text-slate-400">Phụ kiện rời</div>
              <div className="font-mono-tabular text-slate-100">{clean.rigidParts.length}</div>
            </div>
            <div>
              <div className="text-[10px] text-slate-400">Xương sẵn</div>
              <div className="font-mono-tabular text-slate-100">
                {clean.hadSkeleton ? clean.existingBones?.length ?? 0 : 'Không'}
              </div>
            </div>
          </div>

          {clean.hadSkeleton && (
            <div className="p-2 rounded bg-emerald-500/10 border border-emerald-500/40 space-y-2">
              <div className="text-[11px] text-emerald-200">
                Model đã có skeleton ({clean.existingBones?.length ?? 0} xương, ánh xạ{' '}
                {Object.keys(clean.mappedBones ?? {}).length} role chuẩn). Không tự động rig đè.
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={onUseExistingSkeleton}
                  className="py-1.5 px-2 rounded bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-[11px]"
                >
                  Dùng rig có sẵn
                </button>
                <button
                  type="button"
                  onClick={onRebuildRigInstead}
                  className="py-1.5 px-2 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-[11px]"
                >
                  Gỡ rig và dựng lại
                </button>
              </div>
            </div>
          )}

          {clean.issues.length > 0 && (
            <div className="space-y-0.5 text-[11px] text-amber-200/90">
              {clean.issues.map((msg, i) => (
                <div key={i}>• {msg}</div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* S1 Normalize & Orientation Confirmation */}
      {norm && (
        <section className="p-2.5 rounded bg-[#181c26] border border-slate-800 space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-200">S1 · Chuẩn hoá & Hướng (+Z)</span>
            <span className="font-mono-tabular text-[10px] text-slate-400">
              {state.normalizeResult?.ms.toFixed(0)} ms
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1 text-[11px]">
              <span className="text-slate-400">
                Đơn vị (đoán: {norm.guessedUnit})
              </span>
              <select
                value={state.normalizeOptions.unitOverride ?? norm.unitApplied}
                onChange={(e) =>
                  onUpdateNormalize({ unitOverride: e.target.value as UnitScaleGuess })
                }
                className="w-full bg-[#12151c] border border-slate-700 rounded px-2 py-1 text-xs text-slate-100"
              >
                <option value="m">Mét (m)</option>
                <option value="cm">Centimet (cm)</option>
                <option value="mm">Milimet (mm)</option>
              </select>
            </label>
            <label className="space-y-1 text-[11px]">
              <span className="text-slate-400">Chiều cao mục tiêu (m)</span>
              <input
                type="number"
                step="0.05"
                min="0.3"
                max="5"
                value={state.normalizeOptions.targetHeightMeters ?? 1.8}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v) && v >= 0.2) {
                    onUpdateNormalize({ targetHeightMeters: v });
                  }
                }}
                className="w-full bg-[#12151c] border border-slate-700 rounded px-2 py-1 text-xs font-mono-tabular text-slate-100"
              />
            </label>
          </div>

          <div className="grid grid-cols-3 gap-1.5 text-center text-[10px] bg-[#12151c] rounded p-1.5 border border-slate-800/80">
            <div>
              <div className="text-slate-400">Trục lên gốc</div>
              <div className="font-mono-tabular text-slate-100">
                {norm.upAxisDetected} ({Math.round(norm.upConfidence * 100)}%)
              </div>
            </div>
            <div>
              <div className="text-slate-400">Tin cậy +Z</div>
              <div
                className={`font-mono-tabular ${
                  norm.facingConfidence < 0.7 ? 'text-amber-300 font-semibold' : 'text-emerald-300'
                }`}
              >
                {Math.round(norm.facingConfidence * 100)}%
              </div>
            </div>
            <div>
              <div className="text-slate-400">MinY / Tâm</div>
              <div className="font-mono-tabular text-slate-100">
                {(norm.minY * 1000).toFixed(1)}mm
              </div>
            </div>
          </div>

          {norm.needsOrientationConfirm && (
            <div className="p-2 rounded bg-amber-500/10 border border-amber-500/40 text-[11px] text-amber-200 flex items-start gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>
                Độ tin cậy hướng thấp. Kiểm tra mũi tên <strong>"Mặt trước (+Z)"</strong> trên model rồi chỉnh hoặc bấm Xác nhận.
              </span>
            </div>
          )}

          <div className="grid grid-cols-3 gap-1.5">
            <button
              type="button"
              onClick={() => {
                const cur = state.normalizeOptions.extraRotateYDeg ?? 0;
                const next = ((cur + 90) % 360) as 0 | 90 | 180 | 270;
                onUpdateNormalize({ extraRotateYDeg: next });
              }}
              className="flex items-center justify-center gap-1 py-1.5 px-2 rounded bg-[#12151c] hover:bg-slate-800 border border-slate-700 text-[11px] text-slate-200"
            >
              <RotateCw className="w-3 h-3" />
              Xoay 90°
            </button>
            <button
              type="button"
              onClick={() =>
                onUpdateNormalize({ flipFacing180: !state.normalizeOptions.flipFacing180 })
              }
              className="flex items-center justify-center gap-1 py-1.5 px-2 rounded bg-[#12151c] hover:bg-slate-800 border border-slate-700 text-[11px] text-slate-200"
            >
              <ArrowUpDown className="w-3 h-3" />
              Lật 180°
            </button>
            <button
              type="button"
              onClick={() => {
                const cur = state.normalizeOptions.upAxisOverride ?? norm.upAxisDetected;
                const idx = UP_AXIS_CYCLE.indexOf(cur);
                const next = UP_AXIS_CYCLE[(idx + 1) % UP_AXIS_CYCLE.length];
                onUpdateNormalize({ upAxisOverride: next });
              }}
              className="py-1.5 px-2 rounded bg-[#12151c] hover:bg-slate-800 border border-slate-700 text-[11px] text-slate-200"
            >
              Đổi trục lên
            </button>
          </div>

          <div className="flex items-center justify-between gap-2">
            <label className="flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={state.showFacingArrow}
                onChange={(e) => onToggleOverlay({ showFacingArrow: e.target.checked })}
                className="accent-cyan-400"
              />
              <span>Mũi tên +Z</span>
            </label>
            <button
              type="button"
              onClick={onConfirmOrientation}
              className={`flex items-center gap-1 py-1.5 px-3 rounded text-xs font-semibold ${
                norm.orientationConfirmed
                  ? 'bg-emerald-500/20 border border-emerald-500/40 text-emerald-200'
                  : 'bg-cyan-500 hover:bg-cyan-400 text-slate-950'
              }`}
            >
              <Check className="w-3.5 h-3.5" />
              {norm.orientationConfirmed ? 'Đã xác nhận hướng' : 'Xác nhận hướng'}
            </button>
          </div>
        </section>
      )}

      {/* S3 Robust Capsule */}
      {cap && analysis && (
        <section className="p-2.5 rounded bg-[#181c26] border border-slate-800 space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-200">S3 · Capsule bền vững</span>
            <span className="font-mono-tabular text-[10px] text-slate-400">
              {state.capsuleResult?.ms.toFixed(0)} ms
            </span>
          </div>

          <div className="grid grid-cols-4 gap-1 text-center text-[10px] bg-[#12151c] rounded p-1.5 border border-slate-800/80">
            <div>
              <div className="text-slate-400">Tỉ lệ</div>
              <div className="font-mono-tabular text-sky-300">{analysis.proportion}</div>
            </div>
            <div>
              <div className="text-slate-400">Dáng</div>
              <div className="font-mono-tabular text-slate-100">{analysis.poseType}</div>
            </div>
            <div>
              <div className="text-slate-400">Contained</div>
              <div
                className={`font-mono-tabular ${
                  cap.containedRatio >= 0.95 ? 'text-emerald-300' : 'text-amber-300'
                }`}
              >
                {(cap.containedRatio * 100).toFixed(1)}%
              </div>
            </div>
            <div>
              <div className="text-slate-400">Oversize</div>
              <div
                className={`font-mono-tabular ${
                  cap.oversizeRatio <= 1.3 ? 'text-emerald-300' : 'text-amber-300'
                }`}
              >
                {cap.oversizeRatio.toFixed(2)}x
              </div>
            </div>
          </div>

          {(state.capsuleResult?.warnings?.length ?? 0) > 0 && (
            <div className="p-2 rounded bg-amber-500/10 border border-amber-500/40 text-[11px] text-amber-200 space-y-0.5">
              {state.capsuleResult?.warnings.map((w, i) => (
                <div key={i}>• {w}</div>
              ))}
            </div>
          )}

          {/* Numeric cm inputs + sliders */}
          <div className="space-y-2 text-[11px]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-400 w-24 shrink-0">Bán kính (cm)</span>
              <input
                type="range"
                min={8}
                max={75}
                step={0.5}
                value={radiusCm}
                onChange={(e) =>
                  onUpdateCapsule({
                    ...state.capsuleOverrides,
                    radiusMeters: Number(e.target.value) / 100,
                  })
                }
                className="flex-1 accent-sky-400"
              />
              <input
                type="number"
                step={0.5}
                value={radiusCm}
                onChange={(e) =>
                  onUpdateCapsule({
                    ...state.capsuleOverrides,
                    radiusMeters: Math.max(0.04, Number(e.target.value) / 100),
                  })
                }
                className="w-14 bg-[#12151c] border border-slate-700 rounded px-1.5 py-0.5 text-right font-mono-tabular text-slate-100"
              />
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-400 w-24 shrink-0">Chiều cao (cm)</span>
              <input
                type="range"
                min={40}
                max={350}
                step={1}
                value={heightCm}
                onChange={(e) =>
                  onUpdateCapsule({
                    ...state.capsuleOverrides,
                    heightMeters: Number(e.target.value) / 100,
                  })
                }
                className="flex-1 accent-sky-400"
              />
              <input
                type="number"
                step={1}
                value={heightCm}
                onChange={(e) =>
                  onUpdateCapsule({
                    ...state.capsuleOverrides,
                    heightMeters: Math.max(0.2, Number(e.target.value) / 100),
                  })
                }
                className="w-14 bg-[#12151c] border border-slate-700 rounded px-1.5 py-0.5 text-right font-mono-tabular text-slate-100"
              />
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-400 w-24 shrink-0">Offset Y (cm)</span>
              <input
                type="range"
                min={-30}
                max={50}
                step={0.5}
                value={offsetYCm}
                onChange={(e) =>
                  onUpdateCapsule({
                    ...state.capsuleOverrides,
                    offsetYMeters: Number(e.target.value) / 100,
                  })
                }
                className="flex-1 accent-sky-400"
              />
              <input
                type="number"
                step={0.5}
                value={offsetYCm}
                onChange={(e) =>
                  onUpdateCapsule({
                    ...state.capsuleOverrides,
                    offsetYMeters: Number(e.target.value) / 100,
                  })
                }
                className="w-14 bg-[#12151c] border border-slate-700 rounded px-1.5 py-0.5 text-right font-mono-tabular text-slate-100"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex items-center gap-3 text-[11px] text-slate-300">
              <label className="flex items-center gap-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={state.showCapsule}
                  onChange={(e) => onToggleOverlay({ showCapsule: e.target.checked })}
                  className="accent-sky-400"
                />
                <span>Capsule</span>
              </label>
              <label className="flex items-center gap-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={state.showOldBbox}
                  onChange={(e) => onToggleOverlay({ showOldBbox: e.target.checked })}
                  className="accent-amber-400"
                />
                <span>So sánh BBox cũ</span>
              </label>
            </div>
            <button
              type="button"
              onClick={onRefitCapsule}
              className="flex items-center gap-1 py-1 px-2.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] text-slate-100"
            >
              <RefreshCw className="w-3 h-3" />
              Fit lại
            </button>
          </div>

          {state.showOldBbox && (
            <div className="text-[10px] text-amber-300/90 font-mono-tabular flex items-center gap-1.5">
              <Box className="w-3 h-3 shrink-0" />
              <span>
                BBox cũ: r={(cap.bboxComparison.radius * 100).toFixed(1)}cm vs Capsule chuẩn: r=
                {(cap.radius * 100).toFixed(1)}cm · Hurtbox: {cap.hurtboxes.length} vùng
              </span>
            </div>
          )}
        </section>
      )}

      {/* Self-Test Runner Panel */}
      <section className="border-t border-slate-800 pt-3 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            disabled={selfTestRunning}
            onClick={handleRunSelfTests}
            className="flex-1 flex items-center justify-center gap-1.5 py-2 px-2.5 rounded bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-500/50 text-indigo-200 font-semibold text-xs disabled:opacity-40"
          >
            <FlaskConical className="w-3.5 h-3.5" />
            {selfTestRunning ? 'Đang chạy kiểm thử...' : 'Chạy bộ kiểm thử pipeline'}
          </button>
          <label
            title="Thêm file GLB/OBJ/FBX thật vào bảng kiểm thử"
            className="flex items-center gap-1 py-2 px-2.5 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-700 text-xs text-slate-200 cursor-pointer shrink-0"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Thêm model thật</span>
            <input
              type="file"
              accept=".glb,.gltf,.obj,.fbx"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleAddRealTestFile(f);
                e.target.value = '';
              }}
            />
          </label>
        </div>

        {extraRealFiles.length > 0 && (
          <div className="text-[10px] text-slate-400">
            Model thật đã nạp thêm: {extraRealFiles.map((f) => f.name).join(', ')}
          </div>
        )}

        {selfTestStatusMsg && (
          <div className="text-[11px] text-sky-300 font-mono-tabular">{selfTestStatusMsg}</div>
        )}

        {(selfTestOpen || selfTestResult) && selfTestResult && (
          <div className="p-2 rounded bg-[#12151c] border border-slate-800 space-y-2">
            <div className="flex items-center justify-between text-[11px]">
              <span className="flex items-center gap-1 font-semibold text-slate-200">
                {selfTestResult.failedCount === 0 ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                ) : (
                  <AlertTriangle className="w-3.5 h-3.5 text-red-400" />
                )}
                PASS {selfTestResult.passedCount} / FAIL {selfTestResult.failedCount} / NOT RUN{' '}
                {selfTestResult.notRunCount}
              </span>
              <span className="font-mono-tabular text-[10px] text-slate-400">
                Max block: {selfTestResult.maxMainThreadBlockMs}ms
              </span>
            </div>

            <div className="max-h-60 overflow-auto border border-slate-800/80 rounded">
              <table className="w-full text-[10px] font-mono-tabular text-left border-collapse">
                <thead className="bg-[#181c26] text-slate-400 sticky top-0">
                  <tr>
                    <th className="p-1.5">Mẫu</th>
                    <th className="p-1.5">KQ</th>
                    <th className="p-1.5">Tris</th>
                    <th className="p-1.5">Cao / MinY</th>
                    <th className="p-1.5">LM% / ĐX%</th>
                    <th className="p-1.5">Xương</th>
                    <th className="p-1.5">P1/P2 ms</th>
                  </tr>
                </thead>
                <tbody>
                  {selfTestResult.rows.map((row) => (
                    <tr key={row.modelId} className="border-t border-slate-800/70">
                      <td className="p-1.5 text-slate-200 max-w-[100px] truncate" title={row.note}>
                        {row.modelId}
                      </td>
                      <td
                        className={`p-1.5 font-semibold ${
                          row.status === 'PASS'
                            ? 'text-emerald-400'
                            : row.status === 'NOT RUN'
                              ? 'text-amber-300'
                              : 'text-red-400'
                        }`}
                      >
                        {row.status}
                      </td>
                      <td className="p-1.5 text-slate-300">
                        {row.triCount > 0 ? row.triCount : '—'}
                      </td>
                      <td className="p-1.5 text-slate-300">
                        {row.heightMeters !== null
                          ? `${row.heightMeters.toFixed(2)}m/${row.minYMm?.toFixed(1)}mm`
                          : '—'}
                      </td>
                      <td className="p-1.5 text-slate-300">
                        {row.symmetryErrorPct !== null
                          ? `${row.landmarkErrorPct !== null ? `${row.landmarkErrorPct}%` : '—'}/${row.symmetryErrorPct}%`
                          : '—'}
                      </td>
                      <td className="p-1.5 text-slate-300">
                        {row.boneCount !== null
                          ? `${row.boneCount}${row.sanityPass ? '✓' : '✗'}`
                          : '—'}
                      </td>
                      <td className="p-1.5 text-slate-400">
                        {Math.round(row.stageMs.s0 + row.stageMs.s1 + row.stageMs.s3)}/
                        {Math.round(row.stageMs.s2 + row.stageMs.s4 + row.stageMs.s5)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
