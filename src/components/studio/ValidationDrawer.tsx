import React from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, X } from 'lucide-react';
import AnimatedList from '../reactbits/AnimatedList/AnimatedList';
import { PIPELINE_STEPS, type PipelineStepId, type ValidationIssueItem } from '../../store/projectTypes';

interface ValidationDrawerProps {
  open: boolean;
  issues: ValidationIssueItem[];
  onClose: () => void;
  onJumpToIssue: (issue: ValidationIssueItem) => void;
}

/**
 * Global project validation drawer ("Kiểm tra toàn bộ") backed by React Bits AnimatedList.
 */
export const ValidationDrawer: React.FC<ValidationDrawerProps> = ({
  open,
  issues,
  onClose,
  onJumpToIssue,
}) => {
  if (!open) return null;

  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');

  const stepLabel = (id: PipelineStepId) =>
    PIPELINE_STEPS.find((s) => s.id === id)?.label ?? id;

  return (
    <div className="fixed top-14 right-4 z-40 w-[390px] max-w-[92vw] bg-[#12151c] border border-slate-700/90 rounded shadow-2xl overflow-hidden flex flex-col max-h-[70vh]">
      <div className="px-3.5 py-2.5 border-b border-slate-800 flex items-center justify-between bg-[#0f1218]">
        <div className="flex items-center gap-2">
          <span className="font-display text-xs font-semibold text-slate-100">
            Kiểm tra toàn bộ dự án
          </span>
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-red-500/15 text-red-300 border border-red-500/40 font-mono-tabular">
            {errors.length} lỗi
          </span>
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/40 font-mono-tabular">
            {warnings.length} cảnh báo
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1 text-slate-400 hover:text-white"
          title="Đóng"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="p-2.5 overflow-y-auto">
        {issues.length === 0 ? (
          <div className="flex items-center gap-2 p-3 rounded bg-emerald-500/10 border border-emerald-500/40 text-xs text-emerald-200">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>Tất cả 5 giai đoạn đều hợp lệ, không phát hiện liên kết đứt.</span>
          </div>
        ) : (
          <AnimatedList
            items={issues.map((issue) => ({
              id: issue.id,
              title: issue.message,
              description: stepLabel(issue.targetStep),
              meta: issue.severity === 'error' ? 'LỖI' : 'CẢNH BÁO',
            }))}
            frame={false}
            theme="dark"
            animation="fade"
            showGradients={false}
            maxHeight="52vh"
            width="100%"
            gap={6}
            onItemSelect={(_, idx) => {
              const issue = issues[idx];
              if (issue) onJumpToIssue(issue);
            }}
            renderItem={(_, idx) => {
              const issue = issues[idx];
              const isErr = issue.severity === 'error';
              return (
                <div
                  className={`w-full text-left p-2.5 rounded border cursor-pointer transition-colors flex items-start gap-2 ${
                    isErr
                      ? 'bg-red-500/10 border-red-500/40 hover:bg-red-500/15'
                      : 'bg-amber-500/10 border-amber-500/35 hover:bg-amber-500/15'
                  }`}
                >
                  {isErr ? (
                    <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  )}
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="text-xs text-slate-100 leading-snug">{issue.message}</div>
                    <div className="text-[10px] text-slate-400 flex items-center justify-between">
                      <span>{stepLabel(issue.targetStep)}</span>
                      <span className="text-emerald-300 font-medium">Đi tới sửa →</span>
                    </div>
                  </div>
                </div>
              );
            }}
          />
        )}
      </div>
    </div>
  );
};
