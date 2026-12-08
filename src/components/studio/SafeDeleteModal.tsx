import React, { useState } from 'react';
import { AlertTriangle, Trash2, X } from 'lucide-react';

export interface SafeDeleteUsageLine {
  category: string;
  items: string[];
}

export interface SafeDeleteReplacementOption {
  id: string;
  label: string;
}

interface SafeDeleteModalProps {
  open: boolean;
  entityLabel: string;
  entityName: string;
  usages: SafeDeleteUsageLine[];
  replacementOptions: SafeDeleteReplacementOption[];
  onCancel: () => void;
  onConfirmReplace: (replacementId: string) => void;
  onConfirmDetach: () => void;
}

/**
 * Referential-integrity deletion guard (Section 3).
 * Never silently deletes a Clip or Socket that is currently referenced.
 */
export const SafeDeleteModal: React.FC<SafeDeleteModalProps> = ({
  open,
  entityLabel,
  entityName,
  usages,
  replacementOptions,
  onCancel,
  onConfirmReplace,
  onConfirmDetach,
}) => {
  const [replacementId, setReplacementId] = useState<string>(replacementOptions[0]?.id ?? '');

  if (!open) return null;

  const effectiveReplacement = replacementOptions.some((o) => o.id === replacementId)
    ? replacementId
    : replacementOptions[0]?.id ?? '';

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
      <div className="w-[440px] max-w-full bg-[#12151c] border border-red-500/40 rounded shadow-2xl overflow-hidden">
        <div className="px-4 py-3 bg-[#0f1218] border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2 text-xs font-semibold text-red-300">
            <AlertTriangle className="w-4 h-4 text-red-400" />
            <span>
              {entityLabel} "{entityName}" đang được sử dụng
            </span>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="p-1 text-slate-400 hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3 text-xs">
          <p className="text-slate-300">
            Không thể xóa âm thầm. Các vị trí sau đang tham chiếu tới{' '}
            <strong className="text-white">{entityName}</strong>:
          </p>

          <div className="max-h-40 overflow-y-auto space-y-2 bg-[#0e1116] border border-slate-800 rounded p-2.5">
            {usages
              .filter((u) => u.items.length > 0)
              .map((u) => (
                <div key={u.category} className="space-y-0.5">
                  <div className="text-[11px] font-semibold text-amber-300">{u.category}</div>
                  {u.items.map((item, idx) => (
                    <div key={idx} className="text-[11px] text-slate-300 pl-2">
                      • {item}
                    </div>
                  ))}
                </div>
              ))}
          </div>

          {replacementOptions.length > 0 && (
            <div className="p-2.5 rounded bg-[#181c26] border border-slate-800 space-y-2">
              <label className="block space-y-1">
                <span className="text-[11px] text-emerald-300 font-semibold">
                  Chọn {entityLabel.toLowerCase()} thay thế:
                </span>
                <select
                  value={effectiveReplacement}
                  onChange={(e) => setReplacementId(e.target.value)}
                  className="w-full bg-[#0e1114] border border-slate-700 rounded px-2 py-1.5 text-xs text-slate-100"
                >
                  {replacementOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                disabled={!effectiveReplacement}
                onClick={() => onConfirmReplace(effectiveReplacement)}
                className="w-full py-1.5 px-3 rounded bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs disabled:opacity-40"
              >
                Thay thế và xóa "{entityName}"
              </button>
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-1">
            <button
              type="button"
              onClick={onCancel}
              className="px-3 py-1.5 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-700 text-xs text-slate-200"
            >
              Huỷ bỏ
            </button>
            <button
              type="button"
              onClick={onConfirmDetach}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-red-500/20 hover:bg-red-500/30 border border-red-500/50 text-xs font-semibold text-red-200"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Xóa kèm gỡ khỏi các nơi đó
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
