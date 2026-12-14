import type {
  GoldenSnapshot,
  PipelineTestCaseResult,
  PipelineTestGroupId,
  VisualChecklistItem,
} from '../types';
import { runGroupAUnitTests } from './groupAUnit';
import { runGroupBE2ETests } from './groupBE2E';
import { runGroupCMauThoTests, type MauThoInspectSummary } from './groupCMauTho';
import { runGroupDInvarianceTests } from './groupDInvariance';
import { runGroupEMutationTests } from './groupEMutations';
import { runGroupFFailureTests } from './groupFFailures';
import {
  runGroupGDeterminismPerfMemTests,
  type StageTimingBreakdown,
} from './groupGDeterminismPerfMem';
import { runGroupHDownstreamTests } from './groupHDownstream';

export const DEFAULT_C3_VISUAL_CHECKLIST: VisualChecklistItem[] = [
  { id: 'c3_orient_arrow', label: '1. Mũi tên hướng mặt (+Z) nằm đúng phía ngực/mặt', checked: false },
  { id: 'c3_capsule_hug', label: '2. Capsule ôm sát thân (không phình bởi kiếm/tay)', checked: false },
  { id: 'c3_skeleton_inside', label: '3. Bộ xương 20 đốt nằm gọn bên trong khối cơ thể', checked: false },
  { id: 'c3_joints_match', label: '4. Khuỷu tay & đầu gối nằm đúng khớp gập thật', checked: false },
  { id: 'c3_arm_raise_hand', label: '5. Giơ tay 90°: bàn tay & ngón tay đi theo mượt không rách', checked: false },
  { id: 'c3_hip_leg_lift', label: '6. Nhấc chân: hông/pelvis không kéo theo bụng dưới quá mức', checked: false },
  { id: 'c3_head_yaw', label: '7. Xoay cổ/đầu: vai không bị xoắn theo', checked: false },
  { id: 'c3_idle_walk_proof', label: '8. Proof 3s Idle + Walk + Slash không giật/nổ/chỉa đỉnh', checked: false },
];

export interface FullPipelineTestReport {
  generatedAt: string;
  userAgent: string;
  seed: number;
  selectedGroups: PipelineTestGroupId[];
  summary: {
    pass: number;
    warn: number;
    fail: number;
    notRun: number;
    total: number;
    totalMs: number;
  };
  results: PipelineTestCaseResult[];
  mauThoInspect: MauThoInspectSummary | null;
  mauThoSnapshot: GoldenSnapshot | null;
  timings: StageTimingBreakdown[];
  visualChecklist: VisualChecklistItem[];
}

export async function fetchDefaultMauThoBuffer(): Promise<ArrayBuffer | null> {
  if (typeof fetch === 'undefined') return null;
  try {
    const res = await fetch('/testdata/mau_tho.glb');
    if (!res.ok) return null;
    const ct = res.headers.get('content-type') || '';
    if (ct.includes('text/html')) return null;
    const buf = await res.arrayBuffer();
    return buf.byteLength > 128 ? buf : null;
  } catch {
    return null;
  }
}

export async function runFullTestSuite(params: {
  groups?: PipelineTestGroupId[];
  mauThoBuffer?: ArrayBuffer | null;
  goldenBaseline?: GoldenSnapshot | null;
  visualChecklist?: VisualChecklistItem[];
  getRendererMemory?: () => { geometries: number; textures: number };
  onProgress?: (label: string, ratio: number) => void;
}): Promise<FullPipelineTestReport> {
  const tStart = performance.now();
  const seed = 20261209;
  const groups = params.groups ?? ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
  const allResults: PipelineTestCaseResult[] = [];
  let mauThoInspect: MauThoInspectSummary | null = null;
  let mauThoSnapshot: GoldenSnapshot | null = null;
  let timings: StageTimingBreakdown[] = [];

  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    params.onProgress?.(`Đang chạy Nhóm ${g}...`, i / groups.length);
    if (g === 'A') allResults.push(...(await runGroupAUnitTests()));
    else if (g === 'B') allResults.push(...(await runGroupBE2ETests()));
    else if (g === 'C') {
      const c = await runGroupCMauThoTests(params.mauThoBuffer, params.goldenBaseline);
      allResults.push(...c.results);
      mauThoInspect = c.inspect;
      mauThoSnapshot = c.currentSnapshot;
    } else if (g === 'D') allResults.push(...(await runGroupDInvarianceTests(seed)));
    else if (g === 'E') allResults.push(...(await runGroupEMutationTests(params.mauThoBuffer, seed)));
    else if (g === 'F') allResults.push(...(await runGroupFFailureTests()));
    else if (g === 'G') {
      const gRes = await runGroupGDeterminismPerfMemTests({
        mauThoBuffer: params.mauThoBuffer,
        getRendererMemory: params.getRendererMemory,
      });
      allResults.push(...gRes.results);
      timings = gRes.timings;
    } else if (g === 'H') allResults.push(...(await runGroupHDownstreamTests()));
  }

  params.onProgress?.('Hoàn tất bộ kiểm thử.', 1);

  return {
    generatedAt: new Date().toISOString(),
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : 'Node/Vitest',
    seed,
    selectedGroups: groups,
    summary: {
      pass: allResults.filter((r) => r.status === 'PASS').length,
      warn: allResults.filter((r) => r.status === 'WARN').length,
      fail: allResults.filter((r) => r.status === 'FAIL').length,
      notRun: allResults.filter((r) => r.status === 'NOT RUN').length,
      total: allResults.length,
      totalMs: Number((performance.now() - tStart).toFixed(2)),
    },
    results: allResults,
    mauThoInspect,
    mauThoSnapshot,
    timings,
    visualChecklist: params.visualChecklist ?? DEFAULT_C3_VISUAL_CHECKLIST,
  };
}

export function formatTestReportJson(report: FullPipelineTestReport): string {
  return JSON.stringify(report, null, 2);
}

export function formatTestReportMarkdown(report: FullPipelineTestReport): string {
  const lines: string[] = [
    `# BladeForge Pipeline Test Report`,
    `- **Thời gian**: ${report.generatedAt}`,
    `- **Môi trường**: ${report.userAgent}`,
    `- **Seed**: ${report.seed}`,
    `- **Tổng kết**: PASS=${report.summary.pass} | WARN=${report.summary.warn} | FAIL=${report.summary.fail} | NOT RUN=${report.summary.notRun} (${report.summary.totalMs} ms)`,
    ``,
    `## Kết quả từng test (A–H)`,
    `| Nhóm | ID | Tên | Trạng thái | Đo được | Giới hạn | Thời gian (ms) |`,
    `|---|---|---|---|---|---|---|`,
  ];

  for (const r of report.results) {
    lines.push(
      `| ${r.group} | \`${r.id}\` | ${r.name} | **${r.status}** | ${r.measured} | ${r.limit} | ${r.ms} |`
    );
  }

  if (report.timings.length > 0) {
    lines.push('', '## Thời gian từng Stage (Group G)', '| Stage | ms |', '|---|---|');
    for (const t of report.timings) {
      lines.push(`| ${t.stage} | ${t.ms} |`);
    }
  }

  if (report.mauThoInspect) {
    lines.push('', '## C1. Inspect mau_tho.glb', '```json', JSON.stringify(report.mauThoInspect, null, 2), '```');
  }

  if (report.visualChecklist.length > 0) {
    lines.push('', '## C3. Checklist trực quan (User)');
    for (const item of report.visualChecklist) {
      lines.push(`- [${item.checked ? 'x' : ' '}] ${item.label}`);
    }
  }

  return lines.join('\n');
}
