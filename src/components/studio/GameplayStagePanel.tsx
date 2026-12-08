import React from 'react';
import { FileDown, Keyboard, Plus, Swords, Trash2 } from 'lucide-react';
import type { PlaytestHudSnapshot } from '../../combat/PlaytestController';
import type { AnimatorParam, InputBinding, Move } from '../../store/projectTypes';

interface GameplayStagePanelProps {
  params: AnimatorParam[];
  moves: Move[];
  inputBindings: InputBinding[];
  lastPlaytestHud: PlaytestHudSnapshot;
  onUpdateBindings: (next: InputBinding[]) => void;
  onStartPlaytest: () => void;
  onOpenExportModal: () => void;
}

export const GameplayStagePanel: React.FC<GameplayStagePanelProps> = ({
  params,
  moves,
  inputBindings,
  lastPlaytestHud,
  onUpdateBindings,
  onStartPlaytest,
  onOpenExportModal,
}) => {
  return (
    <aside className="w-[380px] shrink-0 bg-[#12151c] border-l border-slate-800/90 flex flex-col h-full overflow-y-auto p-3.5 space-y-4">
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-sm font-semibold text-slate-100 flex items-center gap-1.5">
            <Keyboard className="w-4 h-4 text-emerald-400" />
            Bảng Phím → Tham số Animator
          </h2>
          <button
            type="button"
            disabled={params.length === 0}
            onClick={() => {
              const firstParam = params[0];
              if (!firstParam) return;
              onUpdateBindings([
                ...inputBindings,
                {
                  id: `bind_${Date.now().toString(36)}`,
                  key: 'Q',
                  paramId: firstParam.id,
                  kind: firstParam.type === 'float' ? 'axis' : 'press',
                },
              ]);
            }}
            className="flex items-center gap-1 px-2 py-1 rounded bg-emerald-500/20 hover:bg-emerald-500/30 disabled:opacity-40 border border-emerald-500/40 text-[11px] font-semibold text-emerald-200"
          >
            <Plus className="w-3 h-3" />
            Thêm phím
          </button>
        </div>

        <div className="space-y-1.5">
          {inputBindings.map((b) => {
            const linkedMove = moves.find((m) => m.triggerParamId === b.paramId);
            return (
              <div
                key={b.id}
                className="p-2 rounded bg-[#161a23] border border-slate-800 space-y-1.5"
              >
                <div className="grid grid-cols-12 gap-1.5 items-center">
                  <input
                    type="text"
                    value={b.key}
                    onChange={(e) =>
                      onUpdateBindings(
                        inputBindings.map((x) =>
                          x.id === b.id ? { ...x, key: e.target.value } : x
                        )
                      )
                    }
                    className="col-span-3 px-1.5 py-1 text-xs font-mono-tabular font-semibold text-emerald-300"
                    title="Tên phím (vd. J, K, Space, WASD, Q)"
                  />
                  <select
                    value={b.paramId}
                    onChange={(e) =>
                      onUpdateBindings(
                        inputBindings.map((x) =>
                          x.id === b.id ? { ...x, paramId: e.target.value } : x
                        )
                      )
                    }
                    className="col-span-5 px-1.5 py-1 text-[11px]"
                  >
                    {params.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.type})
                      </option>
                    ))}
                  </select>
                  <select
                    value={b.kind}
                    onChange={(e) =>
                      onUpdateBindings(
                        inputBindings.map((x) =>
                          x.id === b.id
                            ? { ...x, kind: e.target.value as InputBinding['kind'] }
                            : x
                        )
                      )
                    }
                    className="col-span-3 px-1 py-1 text-[11px]"
                  >
                    <option value="press">press</option>
                    <option value="hold">hold</option>
                    <option value="axis">axis</option>
                  </select>
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateBindings(inputBindings.filter((x) => x.id !== b.id))
                    }
                    className="col-span-1 flex justify-center text-red-400 hover:text-red-300"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
                {linkedMove && (
                  <div className="text-[10px] text-slate-400">
                    Kích hoạt Move: <span className="text-amber-300">{linkedMove.name}</span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Playtest Action & Pipeline Chain */}
      <div className="p-3 rounded bg-[#161a23] border border-slate-800 space-y-2.5">
        <div className="text-[11px] font-semibold text-emerald-300">
          Chuỗi thực thi Playtest
        </div>
        <div className="text-[10px] text-slate-400 leading-relaxed font-mono-tabular">
          Input → đặt param Animator → Transition → State mới → Move kích hoạt → frame Active → Hitbox bật → va chạm → sát thương + VFX
        </div>

        <button
          type="button"
          onClick={onStartPlaytest}
          className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs"
        >
          <Swords className="w-4 h-4" />
          Chạy Đánh thử (Playtest)
        </button>

        <button
          type="button"
          onClick={onOpenExportModal}
          className="w-full flex items-center justify-center gap-1.5 py-2 px-3 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-700 text-xs text-slate-200 font-medium"
        >
          <FileDown className="w-3.5 h-3.5" />
          Xuất / Nhập (.glb + .combat.json v2)
        </button>
      </div>

      {/* Last Playtest Trace Log */}
      <div className="space-y-1.5">
        <div className="text-xs font-semibold text-slate-300">
          Log sự kiện Playtest gần nhất
        </div>
        <div className="max-h-48 overflow-y-auto space-y-1 bg-[#0b0d12] border border-slate-800 rounded p-2">
          {!lastPlaytestHud.recentTraceLogs || lastPlaytestHud.recentTraceLogs.length === 0 ? (
            <div className="text-[11px] text-slate-500">
              Nhấn Chạy Đánh thử và dùng phím J / K / Space / WASD để xem log từng bước.
            </div>
          ) : (
            lastPlaytestHud.recentTraceLogs.map((line, i) => (
              <div key={i} className="text-[10px] font-mono-tabular text-slate-300 leading-snug">
                {line}
              </div>
            ))
          )}
        </div>
      </div>
    </aside>
  );
};
