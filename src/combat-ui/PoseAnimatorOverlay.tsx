import React, { useMemo, useRef, useState } from 'react';
import {
  Copy,
  Download,
  FlipHorizontal,
  KeyRound,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  AuthoredClip,
  IkLimbToggleState,
  KeyInterpolationMode,
  KeySelection,
} from '../animator/types';
import { isRootTranslatableBone } from '../animator/KeyframeStore';

interface BoneNodeInfo {
  name: string;
  parentName: string | null;
  depth: number;
}

interface PoseAnimatorOverlayProps {
  boneHierarchy: BoneNodeInfo[];
  selectedBoneName: string | null;
  skeletonType: string;
  clip: AuthoredClip;
  currentFrame: number;
  isPlaying: boolean;
  autoKey: boolean;
  symmetry: boolean;
  onionSkin: boolean;
  transformMode: 'rotate' | 'translate';
  ikToggles: IkLimbToggleState;
  selectedKeys: KeySelection[];
  hasCopiedPose: boolean;
  hasCopiedKeys: boolean;
  animReport: { errors: string[]; warnings: string[] } | null;

  onSelectBone: (boneName: string | null) => void;
  onSetTransformMode: (mode: 'rotate' | 'translate') => void;
  onSetFrame: (frame: number) => void;
  onTogglePlay: () => void;
  onToggleAutoKey: (v: boolean) => void;
  onToggleSymmetry: (v: boolean) => void;
  onToggleOnionSkin: (v: boolean) => void;
  onSetIkToggles: (next: IkLimbToggleState) => void;

  onSetClipName: (name: string) => void;
  onSetClipLength: (frames: number) => void;
  onSetInterpolation: (mode: KeyInterpolationMode) => void;
  onInsertEase: () => void;
  onSetKey: () => void;
  onDeleteSelectedKeys: () => void;
  onCopyKeys: () => void;
  onPasteKeys: () => void;
  onLoopMatch: () => void;
  onSelectKeys: (sels: KeySelection[]) => void;
  onMoveKeys: (sels: KeySelection[], deltaFrames: number) => void;
  onDuplicateKeys: (sels: KeySelection[], deltaFrames: number) => void;

  onResetBone: () => void;
  onResetWholePose: () => void;
  onCopyPose: () => void;
  onPastePose: () => void;
  onMirrorPose: () => void;

  onSaveToLibrary: () => void;
  onExportAnimJson: () => void;
  onImportAnimJson: (file: File) => void;

  aiPanel?: React.ReactNode;
  rightTab?: 'manual' | 'ai';
  onRightTabChange?: (tab: 'manual' | 'ai') => void;
}

export const PoseAnimatorOverlay: React.FC<PoseAnimatorOverlayProps> = (props) => {
  const [boneSearch, setBoneSearch] = useState('');
  const [localRightTab, setLocalRightTab] = useState<'manual' | 'ai'>('manual');
  const activeRightTab = props.rightTab ?? localRightTab;
  const setRightTab = (tab: 'manual' | 'ai') => {
    setLocalRightTab(tab);
    props.onRightTabChange?.(tab);
  };
  const [dragInfo, setDragInfo] = useState<{
    sels: KeySelection[];
    startX: number;
    altDuplicate: boolean;
  } | null>(null);
  const trackContainerRef = useRef<HTMLDivElement | null>(null);

  const filteredBones = useMemo(() => {
    const q = boneSearch.trim().toLowerCase();
    if (!q) return props.boneHierarchy;
    return props.boneHierarchy.filter((b) => b.name.toLowerCase().includes(q));
  }, [props.boneHierarchy, boneSearch]);

  const keyedBones = useMemo(() => {
    return Object.entries(props.clip.bones)
      .filter(([, ch]) => ch.rot.length > 0 || (ch.pos && ch.pos.length > 0))
      .map(([name]) => name);
  }, [props.clip.bones]);

  const totalFrames = Math.max(1, props.clip.lengthFrames);

  const handleTrackScrub = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    props.onSetFrame(Math.round(ratio * totalFrames));
  };

  const handleTrackPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragInfo || !trackContainerRef.current) {
      setDragInfo(null);
      return;
    }
    const width = trackContainerRef.current.getBoundingClientRect().width || 600;
    const dx = e.clientX - dragInfo.startX;
    const deltaFrames = Math.round((dx / width) * totalFrames);
    if (deltaFrames !== 0) {
      if (dragInfo.altDuplicate) {
        props.onDuplicateKeys(dragInfo.sels, deltaFrames);
      } else {
        props.onMoveKeys(dragInfo.sels, deltaFrames);
      }
    }
    setDragInfo(null);
  };

  const canTranslateSelected =
    props.selectedBoneName !== null && isRootTranslatableBone(props.selectedBoneName);

  return (
    <>
      {/* Left Docked Bone Tree & Search */}
      <aside className="absolute top-3 left-3 bottom-[206px] w-56 z-10 bg-[#12151c]/95 border border-slate-800 rounded flex flex-col overflow-hidden">
        <div className="p-2.5 border-b border-slate-800 space-y-2">
          <div className="text-xs font-display font-semibold text-slate-100">
            Cây xương ({props.boneHierarchy.length})
          </div>
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Tìm xương..."
              value={boneSearch}
              onChange={(e) => setBoneSearch(e.target.value)}
              className="w-full bg-[#181c26] border border-slate-700 rounded pl-7 pr-2 py-1 text-xs text-slate-200 focus:outline-none focus:border-amber-500"
            />
          </div>
        </div>
        <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
          {filteredBones.map((b) => {
            const active = b.name === props.selectedBoneName;
            return (
              <button
                key={b.name}
                type="button"
                onClick={() => props.onSelectBone(active ? null : b.name)}
                style={{ paddingLeft: `${8 + Math.min(4, b.depth) * 10}px` }}
                className={`w-full text-left py-1 pr-2 rounded text-[11px] font-mono-tabular truncate transition-colors ${
                  active
                    ? 'bg-amber-500/20 text-amber-200 border border-amber-500/50'
                    : 'text-slate-300 hover:bg-slate-800/70'
                }`}
              >
                {b.name}
              </button>
            );
          })}
        </div>
      </aside>

      {/* Right Docked Pose, Keyframe, IK, AI & Export Panel */}
      <aside className="absolute top-3 right-3 bottom-[206px] w-[320px] z-10 bg-[#12151c]/95 border border-slate-800 rounded flex flex-col overflow-hidden">
        {props.aiPanel && (
          <div className="grid grid-cols-2 border-b border-slate-800 bg-[#0f1218] shrink-0">
            <button
              type="button"
              onClick={() => setRightTab('manual')}
              className={`py-2 text-xs font-medium border-b-2 transition-colors ${
                activeRightTab === 'manual'
                  ? 'border-amber-500 text-amber-300 bg-[#12151c]'
                  : 'border-transparent text-slate-400 hover:text-slate-100'
              }`}
            >
              Thủ công
            </button>
            <button
              type="button"
              onClick={() => setRightTab('ai')}
              className={`py-2 text-xs font-medium border-b-2 flex items-center justify-center gap-1 transition-colors ${
                activeRightTab === 'ai'
                  ? 'border-amber-500 text-amber-300 bg-[#12151c]'
                  : 'border-transparent text-slate-400 hover:text-slate-100'
              }`}
            >
              <Sparkles className="w-3 h-3" />
              AI
            </button>
          </div>
        )}
        <div className="flex-1 overflow-y-auto p-3.5 space-y-3.5">
          {props.aiPanel && (
            <div className={activeRightTab === 'ai' ? 'block' : 'hidden'}>
              {props.aiPanel}
            </div>
          )}
          {activeRightTab !== 'ai' && (
            <>
          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-sm font-semibold text-slate-100">
                Tạo Animation (30 FPS)
              </h2>
              <span className="text-[11px] font-mono-tabular text-amber-300">
                Frame {props.currentFrame}/{totalFrames}
              </span>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <label className="col-span-2 block space-y-1">
                <span className="text-[10px] text-slate-400">Tên Clip</span>
                <input
                  type="text"
                  value={props.clip.name}
                  onChange={(e) => props.onSetClipName(e.target.value)}
                  className="w-full bg-[#181c26] border border-slate-700 rounded px-2 py-1 text-xs text-slate-100"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[10px] text-slate-400">Số Frame</span>
                <input
                  type="number"
                  min={1}
                  max={600}
                  value={props.clip.lengthFrames}
                  onChange={(e) =>
                    props.onSetClipLength(
                      Math.max(1, Math.min(600, Number(e.target.value) || 60))
                    )
                  }
                  className="w-full bg-[#181c26] border border-slate-700 rounded px-2 py-1 text-xs font-mono-tabular text-slate-100"
                />
              </label>
            </div>

            {/* Gizmo Mode + Toggles */}
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => props.onSetTransformMode('rotate')}
                className={`py-1 px-2 rounded text-xs border ${
                  props.transformMode === 'rotate'
                    ? 'bg-amber-500 text-slate-950 font-semibold border-amber-500'
                    : 'bg-[#181c26] border-slate-700 text-slate-300'
                }`}
              >
                Xoay (R)
              </button>
              <button
                type="button"
                disabled={!canTranslateSelected}
                onClick={() => props.onSetTransformMode('translate')}
                title="Chỉ khả dụng cho xương root / hips"
                className={`py-1 px-2 rounded text-xs border disabled:opacity-35 ${
                  props.transformMode === 'translate'
                    ? 'bg-amber-500 text-slate-950 font-semibold border-amber-500'
                    : 'bg-[#181c26] border-slate-700 text-slate-300'
                }`}
              >
                Dịch chuyển Root (G)
              </button>
            </div>

            <div className="space-y-1.5 text-xs text-slate-300 pt-1">
              <label className="flex items-center justify-between cursor-pointer">
                <span>Auto-Key khi kéo xương</span>
                <input
                  type="checkbox"
                  checked={props.autoKey}
                  onChange={(e) => props.onToggleAutoKey(e.target.checked)}
                  className="accent-amber-500"
                />
              </label>
              <label className="flex items-center justify-between cursor-pointer">
                <span>Đối xứng Trái / Phải (Symmetry)</span>
                <input
                  type="checkbox"
                  checked={props.symmetry}
                  onChange={(e) => props.onToggleSymmetry(e.target.checked)}
                  className="accent-amber-500"
                />
              </label>
              <label className="flex items-center justify-between cursor-pointer">
                <span>Onion Skin (Pose trước / sau)</span>
                <input
                  type="checkbox"
                  checked={props.onionSkin}
                  onChange={(e) => props.onToggleOnionSkin(e.target.checked)}
                  className="accent-amber-500"
                />
              </label>
            </div>
          </section>

          {/* Interpolation & Keying */}
          <section className="border-t border-slate-800 pt-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <select
                value={props.clip.interpolation}
                onChange={(e) =>
                  props.onSetInterpolation(e.target.value as KeyInterpolationMode)
                }
                className="flex-1 bg-[#181c26] border border-slate-700 rounded px-2 py-1 text-xs"
              >
                <option value="linear">Nội suy Slerp (Linear)</option>
                <option value="stepped">Nhảy bậc (Stepped)</option>
              </select>
              <button
                type="button"
                onClick={props.onInsertEase}
                title="Chèn thêm key mượt (Ease) do QuaternionKeyframeTrack chỉ hỗ trợ slerp tuyến tính"
                className="flex items-center gap-1 px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-sky-300"
              >
                <Sparkles className="w-3 h-3" />
                Ease
              </button>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={props.onSetKey}
                className="flex items-center justify-center gap-1.5 py-1.5 px-2 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs"
              >
                <KeyRound className="w-3.5 h-3.5" />
                Đặt key (I)
              </button>
              <button
                type="button"
                onClick={props.onLoopMatch}
                className="flex items-center justify-center gap-1.5 py-1.5 px-2 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200"
              >
                <Repeat className="w-3.5 h-3.5" />
                Khớp vòng lặp
              </button>
            </div>
          </section>

          {/* Pose Tools */}
          <section className="border-t border-slate-800 pt-3 space-y-2">
            <div className="text-[11px] font-semibold text-slate-400">Công cụ Pose</div>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                disabled={!props.selectedBoneName}
                onClick={props.onResetBone}
                className="py-1 px-2 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-700 text-xs text-slate-200 disabled:opacity-40"
              >
                Reset xương chọn
              </button>
              <button
                type="button"
                onClick={props.onResetWholePose}
                className="flex items-center justify-center gap-1 py-1 px-2 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-700 text-xs text-slate-200"
              >
                <RotateCcw className="w-3 h-3" />
                Reset toàn bộ
              </button>
              <button
                type="button"
                onClick={props.onCopyPose}
                className="flex items-center justify-center gap-1 py-1 px-2 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-700 text-xs text-slate-200"
              >
                <Copy className="w-3 h-3" />
                Chép Pose
              </button>
              <button
                type="button"
                disabled={!props.hasCopiedPose}
                onClick={props.onPastePose}
                className="py-1 px-2 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-700 text-xs text-slate-200 disabled:opacity-40"
              >
                Dán Pose
              </button>
            </div>
            <button
              type="button"
              onClick={props.onMirrorPose}
              className="w-full flex items-center justify-center gap-1.5 py-1.5 px-2 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-700 text-xs text-slate-200"
            >
              <FlipHorizontal className="w-3.5 h-3.5" />
              Đảo gương Pose (Trái ↔ Phải)
            </button>
          </section>

          {/* Phase K+: Human Limb IK */}
          {props.skeletonType === 'human' && (
            <section className="border-t border-slate-800 pt-3 space-y-2">
              <div className="text-[11px] font-semibold text-emerald-300">
                Kéo tay / chân IK (Phase K+)
              </div>
              <div className="grid grid-cols-2 gap-1.5 text-xs">
                {(
                  [
                    ['arm_l', 'IK Tay Trái'],
                    ['arm_r', 'IK Tay Phải'],
                    ['leg_l', 'IK Chân Trái'],
                    ['leg_r', 'IK Chân Phải'],
                  ] as const
                ).map(([id, label]) => (
                  <label
                    key={id}
                    className="flex items-center gap-1.5 px-2 py-1 rounded bg-[#181c26] border border-slate-800 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={props.ikToggles[id]}
                      onChange={(e) =>
                        props.onSetIkToggles({ ...props.ikToggles, [id]: e.target.checked })
                      }
                      className="accent-emerald-500"
                    />
                    <span className="text-[11px]">{label}</span>
                  </label>
                ))}
              </div>
              <label className="flex items-center justify-between text-xs text-slate-300 cursor-pointer">
                <span>Pin chân xuống đất</span>
                <input
                  type="checkbox"
                  checked={props.ikToggles.pinFeet}
                  onChange={(e) =>
                    props.onSetIkToggles({ ...props.ikToggles, pinFeet: e.target.checked })
                  }
                  className="accent-emerald-500"
                />
              </label>
            </section>
          )}

          {/* Save & JSON Export/Import */}
          <section className="border-t border-slate-800 pt-3 space-y-2">
            <button
              type="button"
              onClick={props.onSaveToLibrary}
              className="w-full flex items-center justify-center gap-1.5 py-2 px-3 rounded bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs"
            >
              <Save className="w-3.5 h-3.5" />
              Lưu vào thư viện Clip
            </button>

            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={props.onExportAnimJson}
                className="flex items-center justify-center gap-1 py-1.5 px-2 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200"
              >
                <Download className="w-3 h-3" />
                Xuất JSON
              </button>
              <label className="flex items-center justify-center gap-1 py-1.5 px-2 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 cursor-pointer">
                <Upload className="w-3 h-3" />
                Nhập JSON
                <input
                  type="file"
                  accept=".json"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) props.onImportAnimJson(f);
                    e.target.value = '';
                  }}
                />
              </label>
            </div>

            {props.animReport && (
              <div className="space-y-1">
                {props.animReport.errors.map((err, i) => (
                  <div
                    key={i}
                    className="p-2 rounded bg-red-500/10 border border-red-500/40 text-[11px] text-red-200"
                  >
                    {err}
                  </div>
                ))}
                {props.animReport.warnings.map((w, i) => (
                  <div
                    key={i}
                    className="p-2 rounded bg-amber-500/10 border border-amber-500/40 text-[11px] text-amber-200"
                  >
                    {w}
                  </div>
                ))}
              </div>
            )}
          </section>
            </>
          )}
        </div>
      </aside>

      {/* Bottom Keyframe Dopesheet Timeline */}
      <section className="absolute left-0 right-0 bottom-0 h-[194px] z-20 bg-[#12151c] border-t border-slate-800 flex flex-col select-none">
        <div className="h-9 px-3 border-b border-slate-800/80 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={props.onTogglePlay}
              className="flex items-center gap-1 px-2.5 py-1 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs"
            >
              {props.isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              {props.isPlaying ? 'Dừng' : 'Phát Clip'}
            </button>
            <span className="text-xs font-mono-tabular text-slate-300">
              Frame {props.currentFrame} / {totalFrames} ({(props.currentFrame / 30).toFixed(2)}s)
            </span>
          </div>

          <div className="flex items-center gap-1.5 text-xs">
            <button
              type="button"
              disabled={props.selectedKeys.length === 0}
              onClick={props.onCopyKeys}
              className="px-2 py-1 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-700 text-slate-200 disabled:opacity-40"
            >
              Chép Key (Ctrl+C)
            </button>
            <button
              type="button"
              disabled={!props.hasCopiedKeys}
              onClick={props.onPasteKeys}
              className="px-2 py-1 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-700 text-slate-200 disabled:opacity-40"
            >
              Dán Key (Ctrl+V)
            </button>
            <button
              type="button"
              disabled={props.selectedKeys.length === 0}
              onClick={props.onDeleteSelectedKeys}
              className="flex items-center gap-1 px-2 py-1 rounded bg-red-500/15 hover:bg-red-500/25 border border-red-500/40 text-red-200 disabled:opacity-40"
            >
              <Trash2 className="w-3 h-3" />
              Xoá Key (Del)
            </button>
          </div>
        </div>

        <div className="flex-1 flex min-h-0 overflow-hidden">
          {/* Bone Labels Column */}
          <div className="w-40 shrink-0 border-r border-slate-800 overflow-y-auto bg-[#0f1218]">
            <div className="h-6 px-2 flex items-center text-[10px] text-slate-500 border-b border-slate-800/70">
              Xương có Key ({keyedBones.length})
            </div>
            {keyedBones.map((bn) => (
              <button
                key={bn}
                type="button"
                onClick={() => props.onSelectBone(bn)}
                className={`w-full h-6 px-2 text-left text-[11px] font-mono-tabular truncate border-b border-slate-800/40 ${
                  bn === props.selectedBoneName
                    ? 'bg-amber-500/15 text-amber-200'
                    : 'text-slate-300 hover:bg-slate-800/50'
                }`}
              >
                {bn}
              </button>
            ))}
          </div>

          {/* Diamond Keyframe Grid */}
          <div
            ref={trackContainerRef}
            onPointerUp={handleTrackPointerUp}
            className="flex-1 overflow-y-auto relative bg-[#10131a]"
          >
            {/* Scrubber Ruler Header */}
            <div
              onPointerDown={handleTrackScrub}
              onPointerMove={(e) => {
                if (e.buttons === 1 && !dragInfo) handleTrackScrub(e);
              }}
              className="h-6 border-b border-slate-800/80 relative cursor-ew-resize bg-[#141821]"
            >
              {[0, 0.25, 0.5, 0.75, 1].map((r) => (
                <span
                  key={r}
                  style={{ left: `${r * 100}%` }}
                  className="absolute top-1 -translate-x-1/2 text-[10px] font-mono-tabular text-slate-500"
                >
                  {Math.round(r * totalFrames)}
                </span>
              ))}
            </div>

            {/* Playhead Line */}
            <div
              style={{ left: `${(props.currentFrame / totalFrames) * 100}%` }}
              className="absolute top-0 bottom-0 w-0.5 bg-amber-400 z-10 pointer-events-none"
            />

            {/* Rows */}
            {keyedBones.map((bn) => {
              const ch = props.clip.bones[bn];
              const frameSet = new Set<number>();
              ch?.rot.forEach((k) => frameSet.add(k.frame));
              ch?.pos?.forEach((k) => frameSet.add(k.frame));
              const frames = Array.from(frameSet).sort((a, b) => a - b);

              return (
                <div
                  key={bn}
                  className="h-6 border-b border-slate-800/40 relative"
                >
                  {frames.map((f) => {
                    const isSelected = props.selectedKeys.some(
                      (s) => s.boneName === bn && s.frame === f
                    );
                    const leftPct = (f / totalFrames) * 100;
                    return (
                      <button
                        key={f}
                        type="button"
                        title={`${bn} @ Frame ${f} (Shift+Click chọn nhiều, Kéo để dời, Alt+Kéo nhân bản)`}
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          const clicked: KeySelection = { boneName: bn, frame: f };
                          let activeSel: KeySelection[];
                          if (e.shiftKey) {
                            activeSel = isSelected
                              ? props.selectedKeys.filter(
                                  (s) => !(s.boneName === bn && s.frame === f)
                                )
                              : [...props.selectedKeys, clicked];
                          } else {
                            activeSel = isSelected ? props.selectedKeys : [clicked];
                          }
                          props.onSelectKeys(activeSel);
                          props.onSetFrame(f);
                          setDragInfo({
                            sels: activeSel,
                            startX: e.clientX,
                            altDuplicate: e.altKey,
                          });
                        }}
                        style={{ left: `${leftPct}%` }}
                        className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2 w-2.5 h-2.5 rotate-45 transition-transform ${
                          isSelected
                            ? 'bg-white ring-2 ring-amber-400 scale-125'
                            : f === 0
                              ? 'bg-sky-400 hover:scale-125'
                              : 'bg-amber-500 hover:scale-125'
                        }`}
                      />
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      </section>
    </>
  );
};
