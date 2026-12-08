import React from 'react';
import { Pause, Play, RotateCcw, SkipBack, Sparkles } from 'lucide-react';
import type { CombatMoveDef } from '../combat/types';
import type { VfxBinding, VfxPreset } from '../vfx/VfxSystem';
import type { CombatAnnotationDraft } from '../ai-anim/types';
import { normalizeClipName } from '../combat/combatMath';

interface TimelineBarProps {
  clipName: string;
  availableClips: { name: string; duration: number }[];
  currentTime: number;
  duration: number;
  isPlaying: boolean;
  canPlay?: boolean;
  playbackSpeed: number;
  activeMove: CombatMoveDef | null;
  vfxBindings: VfxBinding[];
  vfxPresets: VfxPreset[];
  selectedBindingId: string | null;
  onSelectClip: (clipName: string) => void;
  onTogglePlay: () => void;
  onSeek: (timeSec: number) => void;
  onSpeedChange: (speed: number) => void;
  onSelectBinding: (bindingId: string) => void;
  onQuickAttachVfx: () => void;
  combatDraft?: CombatAnnotationDraft | null;
  onApplyCombatDraft?: (mode: 'all' | 'move_only' | 'vfx_only') => void;
  onDismissCombatDraft?: () => void;
}

export const TimelineBar: React.FC<TimelineBarProps> = ({
  clipName,
  availableClips,
  currentTime,
  duration,
  isPlaying,
  canPlay = true,
  playbackSpeed,
  activeMove,
  vfxBindings,
  vfxPresets,
  selectedBindingId,
  onSelectClip,
  onTogglePlay,
  onSeek,
  onSpeedChange,
  onSelectBinding,
  onQuickAttachVfx,
  combatDraft,
  onApplyCombatDraft,
  onDismissCombatDraft,
}) => {
  const safeDur = Math.max(0.05, duration);
  const fps = 30;
  const totalFrames = Math.max(1, Math.round(safeDur * fps));
  const currentFrame = Math.min(totalFrames, Math.round(currentTime * fps));

  const startupPct = activeMove ? Math.min(100, (activeMove.startupEnd / safeDur) * 100) : 0;
  const activePct = activeMove
    ? Math.max(0, Math.min(100 - startupPct, ((activeMove.activeEnd - activeMove.startupEnd) / safeDur) * 100))
    : 0;
  const recoveryPct = Math.max(0, 100 - startupPct - activePct);
  const cancelPct = activeMove ? Math.min(100, (activeMove.cancelStart / safeDur) * 100) : 0;
  const cursorPct = Math.min(100, (currentTime / safeDur) * 100);

  const moveBindings = activeMove
    ? vfxBindings.filter((b) => b.moveId === activeMove.id && b.trigger === 'timeline')
    : [];

  const matchingDraft =
    combatDraft &&
    combatDraft.found &&
    combatDraft.moveDraft &&
    normalizeClipName(combatDraft.moveDraft.animationName) === normalizeClipName(clipName)
      ? combatDraft
      : null;

  const draftStartupPct = matchingDraft ? Math.min(100, (matchingDraft.startupEnd / safeDur) * 100) : 0;
  const draftActivePct = matchingDraft
    ? Math.max(
        0,
        Math.min(100 - draftStartupPct, ((matchingDraft.activeEnd - matchingDraft.startupEnd) / safeDur) * 100)
      )
    : 0;
  const draftCancelPct = matchingDraft ? Math.min(100, (matchingDraft.cancelStart / safeDur) * 100) : 0;

  const handleTrackPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    onSeek(ratio * safeDur);
  };

  return (
    <div className="bg-[#12151c] border-t border-slate-800/90 px-4 py-2.5 select-none">
      {/* Transport Row */}
      <div className="flex items-center justify-between gap-4 mb-2">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => onSeek(0)}
            title="Về đầu clip"
            className="p-1.5 rounded bg-slate-800/80 hover:bg-slate-700 text-slate-300 transition-colors"
          >
            <SkipBack className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onTogglePlay}
            disabled={!canPlay}
            className="flex items-center gap-1.5 px-3 py-1 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs transition-colors whitespace-nowrap shrink-0 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            {isPlaying ? 'Tạm dừng' : 'Phát'}
          </button>

          <select
            aria-label="Clip animation"
            title="Clip animation"
            value={clipName}
            onChange={(e) => onSelectClip(e.target.value)}
            className="bg-[#181c26] border border-slate-700/80 rounded px-2.5 py-1 text-xs text-slate-200 focus:outline-none focus:border-amber-500"
          >
            {availableClips.map((c) => (
              <option key={c.name} value={c.name}>
                {c.name} ({c.duration.toFixed(2)}s)
              </option>
            ))}
          </select>

          <div className="hidden sm:flex items-center gap-1.5 text-xs text-slate-400 font-mono-tabular pl-2">
            <span className="text-slate-100">{currentTime.toFixed(2)}s</span>
            <span>/</span>
            <span>{safeDur.toFixed(2)}s</span>
            <span aria-hidden="true">·</span>
            <span>
              Frame {currentFrame}/{totalFrames} (30 FPS)
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div aria-label="Tốc độ phát" className="flex items-center gap-1 bg-[#181c26] border border-slate-800 rounded p-0.5">
            {[0.25, 0.5, 1, 1.5].map((spd) => (
              <button
                key={spd}
                type="button"
                onClick={() => onSpeedChange(spd)}
                className={`px-2 py-0.5 rounded text-[11px] font-mono-tabular transition-colors ${
                  playbackSpeed === spd
                    ? 'bg-slate-700 text-amber-300'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {spd}x
              </button>
            ))}
          </div>

          {activeMove && (
            <button
              type="button"
              onClick={onQuickAttachVfx}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-amber-300 transition-colors whitespace-nowrap shrink-0"
            >
              <Sparkles className="w-3.5 h-3.5" />
              Gắn VFX tại {currentTime.toFixed(2)}s
            </button>
          )}
        </div>
      </div>

      {/* Phase Bands + Scrubber Track */}
      <div className="space-y-1.5">
        <div
          onPointerDown={handleTrackPointer}
          onPointerMove={(e) => {
            if (e.buttons === 1) handleTrackPointer(e);
          }}
          className="relative h-6 rounded bg-[#1a1f2b] border border-slate-800 overflow-hidden cursor-ew-resize"
        >
          {activeMove ? (
            <div className="absolute inset-0 flex">
              <div
                style={{ width: `${startupPct}%` }}
                className="h-full bg-amber-500/35 border-r border-amber-400/50 flex items-center justify-center text-[10px] font-medium text-amber-200 truncate px-1"
              >
                Startup
              </div>
              <div
                style={{ width: `${activePct}%` }}
                className="h-full bg-red-500/45 border-r border-red-400/60 flex items-center justify-center text-[10px] font-medium text-red-100 truncate px-1"
              >
                Active
              </div>
              <div
                style={{ width: `${recoveryPct}%` }}
                className="h-full bg-slate-700/40 flex items-center justify-center text-[10px] font-medium text-slate-400 truncate px-1"
              >
                Recovery
              </div>
            </div>
          ) : (
            <div className="absolute inset-0 flex items-center justify-center text-[11px] text-slate-500">
              Clip không gắn move chiến đấu (đang phát xem trước)
            </div>
          )}

          {/* Cancel Marker (Cyan) */}
          {activeMove && (
            <div
              style={{ left: `${cancelPct}%` }}
              title={`Cancel Window: ${activeMove.cancelStart.toFixed(2)}s`}
              className="absolute top-0 bottom-0 w-0.5 bg-cyan-400 z-10 pointer-events-none"
            />
          )}

          {/* Dashed AI Combat Draft Overlay (Mode D) */}
          {matchingDraft && (
            <div className="absolute inset-0 flex pointer-events-none z-10">
              <div
                style={{ width: `${draftStartupPct}%` }}
                className="h-full border border-dashed border-amber-300/90 bg-amber-400/10 flex items-center justify-center text-[9px] text-amber-200 truncate px-1"
              >
                đề xuất
              </div>
              <div
                style={{ width: `${draftActivePct}%` }}
                className="h-full border border-dashed border-emerald-400 bg-emerald-500/20 flex items-center justify-center text-[9px] text-emerald-100 truncate px-1"
              >
                đề xuất Active
              </div>
              <div
                style={{ left: `${draftCancelPct}%` }}
                className="absolute top-0 bottom-0 w-0.5 border-l border-dashed border-cyan-300"
              />
            </div>
          )}

          {/* Playhead Cursor */}
          <div
            style={{ left: `${cursorPct}%` }}
            className="absolute top-0 bottom-0 w-0.5 bg-white z-20 pointer-events-none"
          />
        </div>

        {/* Combat Suggestion Banner (never auto-applied) */}
        {matchingDraft && matchingDraft.moveDraft && (
          <div className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-emerald-500/10 border border-dashed border-emerald-500/50 text-[11px]">
            <span className="text-emerald-200 truncate">
              Đề xuất AI: <strong>{matchingDraft.moveDraft.name}</strong> (Startup 0–
              {matchingDraft.startupEnd.toFixed(2)}s · Active {matchingDraft.startupEnd.toFixed(2)}–
              {matchingDraft.activeEnd.toFixed(2)}s · {matchingDraft.vfxBindingsDraft.length} VFX)
            </span>
            <div className="flex items-center gap-1 shrink-0">
              {onApplyCombatDraft && (
                <>
                  <button
                    type="button"
                    onClick={() => onApplyCombatDraft('all')}
                    className="px-2 py-0.5 rounded bg-emerald-500 text-slate-950 font-semibold"
                  >
                    Áp dụng tất cả
                  </button>
                  <button
                    type="button"
                    onClick={() => onApplyCombatDraft('move_only')}
                    className="px-2 py-0.5 rounded bg-[#181c26] border border-slate-700 text-slate-200"
                  >
                    Chỉ Move
                  </button>
                  <button
                    type="button"
                    onClick={() => onApplyCombatDraft('vfx_only')}
                    className="px-2 py-0.5 rounded bg-[#181c26] border border-slate-700 text-slate-200"
                  >
                    Chỉ VFX
                  </button>
                </>
              )}
              {onDismissCombatDraft && (
                <button
                  type="button"
                  onClick={onDismissCombatDraft}
                  className="px-2 py-0.5 rounded bg-red-500/15 border border-red-500/40 text-red-200"
                >
                  Bỏ
                </button>
              )}
            </div>
          </div>
        )}

        {/* VFX Marker Track */}
        <div className="relative h-5 rounded bg-[#0f1218] border border-slate-800/80 flex items-center px-2">
          <span className="text-[10px] text-slate-500 font-medium mr-2 shrink-0">VFX Track</span>
          <div className="relative flex-1 h-full">
            {moveBindings.map((b) => {
              const preset = vfxPresets.find((p) => p.id === b.presetId);
              const leftPct = Math.max(0, Math.min(100, (b.time / safeDur) * 100));
              const isSelected = b.id === selectedBindingId;
              return (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => onSelectBinding(b.id)}
                  title={`${preset?.name ?? b.presetId} @ ${b.time.toFixed(2)}s`}
                  style={{ left: `${leftPct}%`, backgroundColor: preset?.colorStart ?? '#f59e0b' }}
                  className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2 w-2.5 h-2.5 rotate-45 transition-transform ${
                    isSelected ? 'ring-2 ring-white scale-125' : 'hover:scale-125'
                  }`}
                />
              );
            })}
          </div>
          <button
            type="button"
            onClick={() => onSeek(0)}
            title="Reset vòng lặp"
            className="text-slate-500 hover:text-slate-300 ml-2"
          >
            <RotateCcw className="w-3 h-3" />
          </button>
        </div>
      </div>
    </div>
  );
};
