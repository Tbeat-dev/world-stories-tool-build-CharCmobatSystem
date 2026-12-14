import React from 'react';
import {
  CheckCircle2,
  ClipboardCopy,
  Download,
  FileUp,
  FlaskConical,
  Play,
  Save,
  XCircle,
  AlertTriangle,
} from 'lucide-react';
import { triggerDownload } from '../combat/CombatExport';
import type { GoldenSnapshot, PipelineTestGroupId, VisualChecklistItem } from './types';
import {
  loadGoldenSnapshotFromStorage,
  saveGoldenSnapshotToStorage,
} from './tests/groupCMauTho';
import {
  DEFAULT_C3_VISUAL_CHECKLIST,
  fetchDefaultMauThoBuffer,
  formatTestReportJson,
  formatTestReportMarkdown,
  runFullTestSuite,
  type FullPipelineTestReport,
} from './tests/runFullTestSuite';

interface Phase6TestRunnerSectionProps {
  getRendererMemory?: () => { geometries: number; textures: number };
  onNotify?: (msg: string) => void;
}

const ALL_GROUPS: { id: PipelineTestGroupId; label: string }[] = [
  { id: 'A', label: 'A · Unit' },
  { id: 'B', label: 'B · 9 Model' },
  { id: 'C', label: 'C · mau_tho' },
  { id: 'D', label: 'D · 24 Hướng' },
  { id: 'E', label: 'E · 10 Đột biến' },
  { id: 'F', label: 'F · Lỗi' },
  { id: 'G', label: 'G · Bộ nhớ/Perf' },
  { id: 'H', label: 'H · Tích hợp' },
];

export const Phase6TestRunnerSection: React.FC<Phase6TestRunnerSectionProps> = ({
  getRendererMemory,
  onNotify,
}) => {
  const [selectedGroups, setSelectedGroups] = React.useState<PipelineTestGroupId[]>([
    'A',
    'B',
    'C',
    'D',
    'E',
    'F',
    'G',
    'H',
  ]);
  const [running, setRunning] = React.useState(false);
  const [progressText, setProgressText] = React.useState<string | null>(null);
  const [report, setReport] = React.useState<FullPipelineTestReport | null>(null);
  const [customMauThoBuffer, setCustomMauThoBuffer] = React.useState<ArrayBuffer | null>(null);
  const [customMauThoName, setCustomMauThoName] = React.useState<string | null>(null);
  const [golden, setGolden] = React.useState<GoldenSnapshot | null>(() =>
    loadGoldenSnapshotFromStorage()
  );
  const [visualChecklist, setVisualChecklist] = React.useState<VisualChecklistItem[]>(
    DEFAULT_C3_VISUAL_CHECKLIST
  );

  const toggleGroup = (id: PipelineTestGroupId) => {
    setSelectedGroups((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleRunSuite = async (groupsToRun: PipelineTestGroupId[]) => {
    if (running || groupsToRun.length === 0) return;
    setRunning(true);
    setProgressText('Đang chuẩn bị model kiểm thử...');
    try {
      const buf = customMauThoBuffer ?? (await fetchDefaultMauThoBuffer());
      const res = await runFullTestSuite({
        groups: groupsToRun,
        mauThoBuffer: buf,
        goldenBaseline: golden,
        visualChecklist,
        getRendererMemory,
        onProgress: (label) => setProgressText(label),
      });
      setReport(res);
      onNotify?.(
        `Kiểm thử hoàn tất: PASS ${res.summary.pass}, WARN ${res.summary.warn}, FAIL ${res.summary.fail}, NOT RUN ${res.summary.notRun}.`
      );
    } catch (err) {
      onNotify?.(`Lỗi bộ kiểm thử: ${(err as Error).message}`);
    } finally {
      setRunning(false);
      setProgressText(null);
    }
  };

  const handleSaveGolden = () => {
    if (!report?.mauThoSnapshot) return;
    if (saveGoldenSnapshotToStorage(report.mauThoSnapshot)) {
      setGolden(report.mauThoSnapshot);
      onNotify?.('Đã lưu Golden Snapshot cho mau_tho.glb (JSON <= 20KB, không lưu binary).');
    } else {
      onNotify?.('Không lưu được Golden Snapshot vào localStorage.');
    }
  };

  const handleCopyMarkdown = async () => {
    if (!report) return;
    const synced = { ...report, visualChecklist };
    const md = formatTestReportMarkdown(synced);
    try {
      await navigator.clipboard.writeText(md);
      onNotify?.('Đã sao chép báo cáo Markdown vào clipboard.');
    } catch {
      onNotify?.('Không truy cập được clipboard — hãy dùng nút xuất .md.');
    }
  };

  return (
    <div className="space-y-3 text-xs">
      <div className="p-2.5 rounded bg-[#181c26] border border-slate-800 space-y-2">
        <div className="flex items-center justify-between">
          <span className="font-semibold text-amber-200 flex items-center gap-1.5">
            <FlaskConical className="w-3.5 h-3.5 text-amber-400" />
            Bộ kiểm thử Pipeline (A–H)
          </span>
          <label className="flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[10px] text-slate-200 cursor-pointer">
            <FileUp className="w-3 h-3" />
            <span>{customMauThoName ? customMauThoName : 'Chọn file test'}</span>
            <input
              type="file"
              accept=".glb,.gltf"
              className="hidden"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (f) {
                  const buf = await f.arrayBuffer();
                  setCustomMauThoBuffer(buf);
                  setCustomMauThoName(f.name);
                  onNotify?.(`Đã nạp file test dự phòng: ${f.name}`);
                }
                e.target.value = '';
              }}
            />
          </label>
        </div>

        {/* Group filter */}
        <div className="grid grid-cols-4 gap-1">
          {ALL_GROUPS.map((g) => (
            <label
              key={g.id}
              className={`flex items-center gap-1 px-1.5 py-1 rounded border text-[10px] cursor-pointer ${
                selectedGroups.includes(g.id)
                  ? 'bg-sky-500/15 border-sky-500/40 text-sky-200'
                  : 'bg-[#12151c] border-slate-800 text-slate-400'
              }`}
            >
              <input
                type="checkbox"
                checked={selectedGroups.includes(g.id)}
                onChange={() => toggleGroup(g.id)}
                className="accent-sky-400"
              />
              <span className="truncate">{g.label}</span>
            </label>
          ))}
        </div>

        <button
          type="button"
          disabled={running || selectedGroups.length === 0}
          onClick={() => void handleRunSuite(selectedGroups)}
          className="w-full flex items-center justify-center gap-1.5 py-2 px-3 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 font-semibold text-xs"
        >
          <Play className="w-3.5 h-3.5" />
          {running ? progressText ?? 'Đang chạy kiểm thử...' : 'Chạy tất cả'}
        </button>
      </div>

      {/* Report Summary & Export */}
      {report && (
        <div className="space-y-2.5">
          <div className="grid grid-cols-4 gap-1.5 text-center bg-[#181c26] border border-slate-800 rounded p-2 text-[10px]">
            <div>
              <div className="text-slate-400">PASS</div>
              <div className="font-mono-tabular font-bold text-emerald-400">{report.summary.pass}</div>
            </div>
            <div>
              <div className="text-slate-400">WARN</div>
              <div className="font-mono-tabular font-bold text-amber-400">{report.summary.warn}</div>
            </div>
            <div>
              <div className="text-slate-400">FAIL</div>
              <div className="font-mono-tabular font-bold text-red-400">{report.summary.fail}</div>
            </div>
            <div>
              <div className="text-slate-400">NOT RUN</div>
              <div className="font-mono-tabular font-bold text-slate-300">{report.summary.notRun}</div>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            <button
              type="button"
              onClick={() =>
                triggerDownload(
                  new Blob([formatTestReportJson({ ...report, visualChecklist })], {
                    type: 'application/json',
                  }),
                  'pipeline-test-report.json'
                )
              }
              className="flex items-center justify-center gap-1 py-1.5 px-2 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-700 text-[10px] text-slate-200"
            >
              <Download className="w-3 h-3" />
              Xuất .json
            </button>
            <button
              type="button"
              onClick={() =>
                triggerDownload(
                  new Blob([formatTestReportMarkdown({ ...report, visualChecklist })], {
                    type: 'text/markdown',
                  }),
                  'pipeline-test-report.md'
                )
              }
              className="flex items-center justify-center gap-1 py-1.5 px-2 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-700 text-[10px] text-slate-200"
            >
              <Download className="w-3 h-3" />
              Xuất .md
            </button>
            <button
              type="button"
              onClick={() => void handleCopyMarkdown()}
              className="flex items-center justify-center gap-1 py-1.5 px-2 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-700 text-[10px] text-slate-200"
            >
              <ClipboardCopy className="w-3 h-3" />
              Sao chép
            </button>
          </div>

          {/* C1 + C4 Golden Snapshot */}
          {report.mauThoInspect && (
            <div className="p-2 rounded bg-[#181c26] border border-slate-800 space-y-1.5 text-[10px]">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-sky-300">C1 · Inspect mau_tho.glb</span>
                {report.mauThoSnapshot && (
                  <button
                    type="button"
                    onClick={handleSaveGolden}
                    className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-200"
                  >
                    <Save className="w-2.5 h-2.5" />
                    {golden ? 'Cập nhật chuẩn (C4)' : 'Lưu làm chuẩn (C4)'}
                  </button>
                )}
              </div>
              <div className="font-mono-tabular text-slate-300 leading-relaxed">
                Tris: {report.mauThoInspect.triangleCount.toLocaleString('vi-VN')} · Mesh:{' '}
                {report.mauThoInspect.meshCount} · Holes: {report.mauThoInspect.boundaryEdgeCount} ·
                Non-manifold: {report.mauThoInspect.nonManifoldEdgeCount} · Unit:{' '}
                {report.mauThoInspect.guessedUnit} ({report.mauThoInspect.upAxisDetected}) · Pose:{' '}
                {report.mauThoInspect.poseType} · HeadRatio: {report.mauThoInspect.headRatio}
              </div>
            </div>
          )}

          {/* Per-test list */}
          <div className="rounded bg-[#181c26] border border-slate-800 divide-y divide-slate-800/80 max-h-[260px] overflow-y-auto">
            {report.results.map((r) => (
              <div key={r.id} className="p-2 space-y-0.5 text-[10px]">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    {r.status === 'PASS' ? (
                      <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0" />
                    ) : r.status === 'WARN' ? (
                      <AlertTriangle className="w-3 h-3 text-amber-400 shrink-0" />
                    ) : r.status === 'FAIL' ? (
                      <XCircle className="w-3 h-3 text-red-400 shrink-0" />
                    ) : (
                      <span className="w-3 h-3 rounded-full bg-slate-600 shrink-0 inline-block" />
                    )}
                    <span className="text-slate-200 font-medium truncate">{r.name}</span>
                  </div>
                  <span className="font-mono-tabular text-slate-400 shrink-0">{r.ms}ms</span>
                </div>
                <div className="pl-4.5 font-mono-tabular text-slate-300">
                  Đo: {r.measured} · Mức: {r.limit}
                </div>
                {r.failureHint && (
                  <div className="pl-4.5 text-amber-300">
                    {r.targetStage ? `[${r.targetStage}] ` : ''}
                    {r.failureHint}
                  </div>
                )}
              </div>
            ))}
          </div>

          {/* C3 Visual Checklist */}
          <div className="p-2 rounded bg-[#181c26] border border-slate-800 space-y-1.5 text-[10px]">
            <div className="font-semibold text-slate-200">
              C3 · Checklist trực quan (tự đánh dấu trước khi xuất báo cáo)
            </div>
            <div className="space-y-1">
              {visualChecklist.map((item) => (
                <label key={item.id} className="flex items-center gap-1.5 text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={item.checked}
                    onChange={(e) =>
                      setVisualChecklist((prev) =>
                        prev.map((x) => (x.id === item.id ? { ...x, checked: e.target.checked } : x))
                      )
                    }
                    className="accent-emerald-500"
                  />
                  <span>{item.label}</span>
                </label>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
