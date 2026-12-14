import React, { useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  Flame,
  Plus,
  Trash2,
  Upload,
} from 'lucide-react';
import { PROP_CATALOG } from '../combat/RigBuilder';
import type {
  BoneNamingMode,
  CombatHitboxDef,
  CombatInputType,
  CombatMoveDef,
  PropWeaponId,
  SocketDef,
  StudioTab,
  ValidationResult,
} from '../combat/types';
import type { VfxBinding, VfxPreset, VfxTrigger, VfxType } from '../vfx/VfxSystem';

interface InspectorPanelProps {
  activeTab: StudioTab;
  modelRigValid: boolean;
  // Rig & Sockets
  equippedProp: PropWeaponId;
  hasPropWarning: boolean;
  socketWarning: string | null;
  sockets: SocketDef[];
  selectedSocketName: string | null;
  gizmoMode: 'translate' | 'rotate';
  boneNames: string[];
  showSkeleton: boolean;
  showSocketGizmos: boolean;
  onEquipProp: (propId: PropWeaponId) => void;
  onSelectSocket: (name: string | null) => void;
  onSetGizmoMode: (mode: 'translate' | 'rotate') => void;
  onRebindSocketBone: (socketName: string, boneName: string) => void;
  onUpdateSocketTransform: (
    socketName: string,
    pos: [number, number, number],
    rot: [number, number, number]
  ) => void;
  onToggleSkeleton: () => void;
  onToggleSocketGizmos: () => void;

  // Moves & Hitboxes
  moves: CombatMoveDef[];
  selectedMoveId: string;
  availableClips: { name: string; duration: number }[];
  onSelectMove: (moveId: string) => void;
  onAddMove: () => void;
  onDeleteMove: (moveId: string) => void;
  onUpdateMove: (move: CombatMoveDef) => void;
  onAddHitbox: (moveId: string) => void;
  onUpdateHitbox: (moveId: string, hb: CombatHitboxDef) => void;
  onDeleteHitbox: (moveId: string, hbId: string) => void;

  // VFX Studio
  vfxPresets: VfxPreset[];
  vfxBindings: VfxBinding[];
  selectedPresetId: string;
  selectedBindingId: string | null;
  currentTime: number;
  onSelectPreset: (id: string) => void;
  onUpdatePreset: (preset: VfxPreset) => void;
  onTestFirePreset: (preset: VfxPreset) => void;
  onSelectBinding: (id: string | null) => void;
  onAddBinding: () => void;
  onUpdateBinding: (binding: VfxBinding) => void;
  onDuplicateBinding: (id: string) => void;
  onDeleteBinding: (id: string) => void;

  // Export & Import
  characterName: string;
  boneNaming: BoneNamingMode;
  skeletonOnly: boolean;
  includeMirroredMoves: boolean;
  selectedExportClips: string[];
  exportFormat: 'glb' | 'fbx';
  exportValidation: ValidationResult | null;
  importReport: { errors: string[]; warnings: string[] } | null;
  embedSnippet: string;
  onSetCharacterName: (name: string) => void;
  onSetBoneNaming: (mode: BoneNamingMode) => void;
  onSetSkeletonOnly: (val: boolean) => void;
  onSetIncludeMirroredMoves: (val: boolean) => void;
  onToggleExportClip: (clipName: string) => void;
  onSetExportFormat: (fmt: 'glb' | 'fbx') => void;
  onExportGlb: () => void;
  onExportCombatJson: () => void;
  onExportStandaloneVfxJs: () => void;
  onImportCombatJson: (file: File) => void;
  onImportGlb: (file: File) => void;
  exportBlocked?: boolean;
}

export const InspectorPanel: React.FC<InspectorPanelProps> = (props) => {
  const [copiedSnippet, setCopiedSnippet] = useState(false);
  const [manualHandBone, setManualHandBone] = useState('');

  const selectedMove = props.moves.find((m) => m.id === props.selectedMoveId) ?? props.moves[0];
  const selectedMoveDuration =
    props.availableClips.find((c) => c.name === selectedMove?.animationName)?.duration ?? 1;
  const selectedSocket = props.sockets.find((s) => s.name === props.selectedSocketName) ?? null;
  const selectedPreset =
    props.vfxPresets.find((p) => p.id === props.selectedPresetId) ?? props.vfxPresets[0];
  const selectedBinding =
    props.vfxBindings.find((b) => b.id === props.selectedBindingId) ?? null;

  const handleCopySnippet = async () => {
    try {
      await navigator.clipboard.writeText(props.embedSnippet);
      setCopiedSnippet(true);
      setTimeout(() => setCopiedSnippet(false), 1800);
    } catch {
      // Ignore clipboard failures in restricted frames
    }
  };

  return (
    <aside className="w-[360px] shrink-0 bg-[#12151c] border-l border-slate-800/90 flex flex-col h-full overflow-hidden">
      <div className="flex-1 overflow-y-auto p-4 space-y-5">
        {props.activeTab === 'sockets' && (
          <>
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-sm font-semibold text-slate-100">Vũ khí & Props</h2>
              </div>
              <label className="block space-y-1" style={{ display: props.modelRigValid ? undefined : 'none' }}>
                <span className="field-label text-[10px]">Vũ khí</span>
                <select
                  aria-label="Vũ khí"
                  value={props.equippedProp}
                  onChange={(e) => props.onEquipProp(e.target.value as PropWeaponId)}
                  className="w-full bg-[#181c26] border border-slate-700/80 rounded px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-amber-500"
                >
                  {PROP_CATALOG.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </label>
              {!props.modelRigValid && (
                <div className="p-2 rounded bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200">
                  Model chưa có rig. Hãy chạy Auto-Rig hoặc Rig Editor.
                </div>
              )}

              {props.hasPropWarning && (
                <div className="flex items-start gap-2 p-2.5 rounded bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200">
                  <AlertTriangle className="w-4 h-4 shrink-0 text-amber-400 mt-0.5" />
                  <span>{props.socketWarning ?? 'Chưa gắn vũ khí: socket đòn đánh đang dùng vị trí mặc định trên tay phải.'}</span>
                </div>
              )}

              {props.modelRigValid &&
                !props.sockets.some((socket) => socket.name === 'socket_hand_r') &&
                props.boneNames.length > 0 && (
                  <div className="space-y-2 p-2.5 rounded bg-sky-500/10 border border-sky-500/30 text-xs text-sky-100">
                    <span>Không tìm thấy xương tay phải. Chọn xương thủ công để gắn vũ khí.</span>
                    <select
                      aria-label="Xương tay phải thủ công"
                      value={props.boneNames.includes(manualHandBone) ? manualHandBone : props.boneNames[0]}
                      onChange={(event) => setManualHandBone(event.target.value)}
                      className="w-full bg-[#181c26] border border-slate-700 rounded px-2 py-1 text-xs"
                    >
                      {props.boneNames.map((boneName) => <option key={boneName} value={boneName}>{boneName}</option>)}
                    </select>
                    <button
                      type="button"
                      onClick={() => props.onRebindSocketBone(
                        'socket_hand_r',
                        props.boneNames.includes(manualHandBone) ? manualHandBone : props.boneNames[0]
                      )}
                      className="w-full px-2 py-1 rounded bg-sky-500/20 border border-sky-400/40"
                    >
                      Gắn socket vào xương đã chọn
                    </button>
                  </div>
                )}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={props.onToggleSkeleton}
                  className={`flex-1 py-1.5 px-2.5 rounded text-xs font-medium border transition-colors ${
                    props.showSkeleton
                      ? 'bg-amber-500/15 border-amber-500/50 text-amber-300'
                      : 'bg-[#181c26] border-slate-700/80 text-slate-300 hover:text-white'
                  }`}
                >
                  {props.showSkeleton ? 'Ẩn Xương' : 'Hiện Xương'}
                </button>
                <button
                  type="button"
                  onClick={props.onToggleSocketGizmos}
                  className={`flex-1 py-1.5 px-2.5 rounded text-xs font-medium border transition-colors ${
                    props.showSocketGizmos
                      ? 'bg-sky-500/15 border-sky-500/50 text-sky-300'
                      : 'bg-[#181c26] border-slate-700/80 text-slate-300 hover:text-white'
                  }`}
                >
                  {props.showSocketGizmos ? 'Ẩn Gizmo Socket' : 'Hiện Gizmo Socket'}
                </button>
              </div>
            </section>

            <div className="border-t border-slate-800 pt-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-sm font-semibold text-slate-100">
                  Danh sách Socket ({props.sockets.length})
                </h3>
                <div className="flex items-center gap-1 bg-[#181c26] p-0.5 rounded border border-slate-800">
                  <button
                    type="button"
                    onClick={() => props.onSetGizmoMode('translate')}
                    className={`px-2 py-0.5 rounded text-[11px] ${
                      props.gizmoMode === 'translate'
                        ? 'bg-amber-500 text-slate-950 font-semibold'
                        : 'text-slate-400'
                    }`}
                  >
                    Dịch chuyển
                  </button>
                  <button
                    type="button"
                    onClick={() => props.onSetGizmoMode('rotate')}
                    className={`px-2 py-0.5 rounded text-[11px] ${
                      props.gizmoMode === 'rotate'
                        ? 'bg-amber-500 text-slate-950 font-semibold'
                        : 'text-slate-400'
                    }`}
                  >
                    Xoay
                  </button>
                </div>
              </div>

              <div className="space-y-1">
                {props.sockets.map((s) => {
                  const active = s.name === props.selectedSocketName;
                  return (
                    <button
                      key={s.name}
                      type="button"
                      onClick={() => props.onSelectSocket(active ? null : s.name)}
                      className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded text-xs border transition-colors ${
                        active
                          ? 'bg-amber-500/15 border-amber-500/60 text-amber-200'
                          : 'bg-[#181c26] border-slate-800 text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <span className="font-mono-tabular truncate">{s.name}</span>
                      <span className="text-[11px] text-slate-500 font-mono-tabular">{s.bone}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {selectedSocket && (
              <section className="border-t border-slate-800 pt-4 space-y-3">
                <h4 className="text-xs font-semibold text-amber-300">
                  Chỉnh sửa: {selectedSocket.name}
                </h4>

                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-400">Gắn vào xương (Parent Bone)</span>
                  <select
                    value={selectedSocket.bone}
                    onChange={(e) => props.onRebindSocketBone(selectedSocket.name, e.target.value)}
                    className="w-full bg-[#181c26] border border-slate-700 rounded px-2 py-1 text-xs text-slate-200"
                  >
                    {props.boneNames.map((b) => (
                      <option key={b} value={b}>
                        {b}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="space-y-1.5">
                  <span className="text-[11px] text-slate-400">Vị trí Offset (m)</span>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(['X', 'Y', 'Z'] as const).map((axis, idx) => (
                      <label key={axis} className="block">
                        <span className="text-[10px] text-slate-500">{axis}</span>
                        <input
                          type="number"
                          step={0.02}
                          value={selectedSocket.position[idx]}
                          onChange={(e) => {
                            const nextPos: [number, number, number] = [...selectedSocket.position];
                            nextPos[idx] = Number(e.target.value) || 0;
                            props.onUpdateSocketTransform(
                              selectedSocket.name,
                              nextPos,
                              selectedSocket.rotation
                            );
                          }}
                          className="w-full bg-[#181c26] border border-slate-700 rounded px-1.5 py-1 text-xs font-mono-tabular text-slate-100"
                        />
                      </label>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <span className="text-[11px] text-slate-400">Xoay Euler (rad)</span>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(['RX', 'RY', 'RZ'] as const).map((axis, idx) => (
                      <label key={axis} className="block">
                        <span className="text-[10px] text-slate-500">{axis}</span>
                        <input
                          type="number"
                          step={0.05}
                          value={selectedSocket.rotation[idx]}
                          onChange={(e) => {
                            const nextRot: [number, number, number] = [...selectedSocket.rotation];
                            nextRot[idx] = Number(e.target.value) || 0;
                            props.onUpdateSocketTransform(
                              selectedSocket.name,
                              selectedSocket.position,
                              nextRot
                            );
                          }}
                          className="w-full bg-[#181c26] border border-slate-700 rounded px-1.5 py-1 text-xs font-mono-tabular text-slate-100"
                        />
                      </label>
                    ))}
                  </div>
                </div>
              </section>
            )}
          </>
        )}

        {props.activeTab === 'moves' && (
          <>
            <section className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-sm font-semibold text-slate-100">
                  Đòn đánh (Moves)
                </h2>
                <button
                  type="button"
                  onClick={props.onAddMove}
                  className="flex items-center gap-1 px-2 py-1 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Thêm đòn
                </button>
              </div>

              <div className="space-y-1">
                {props.moves.map((m) => {
                  const active = m.id === selectedMove?.id;
                  return (
                    <div
                      key={m.id}
                      onClick={() => props.onSelectMove(m.id)}
                      className={`flex items-center justify-between px-2.5 py-1.5 rounded text-xs border cursor-pointer transition-colors ${
                        active
                          ? 'bg-amber-500/15 border-amber-500/60 text-amber-200'
                          : 'bg-[#181c26] border-slate-800 text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="font-medium truncate">{m.name}</div>
                        <div className="text-[11px] text-slate-500 font-mono-tabular truncate">
                          {m.input} · {m.animationName}
                        </div>
                      </div>
                      {props.moves.length > 1 && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            props.onDeleteMove(m.id);
                          }}
                          className="p-1 text-slate-500 hover:text-red-400"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>

            {selectedMove && (
              <section className="border-t border-slate-800 pt-4 space-y-3">
                <h3 className="text-xs font-semibold text-amber-300">
                  Cấu hình đòn: {selectedMove.name}
                </h3>

                <div className="grid grid-cols-2 gap-2">
                  <label className="block space-y-1">
                    <span className="text-[11px] text-slate-400">Tên đòn</span>
                    <input
                      type="text"
                      value={selectedMove.name}
                      onChange={(e) =>
                        props.onUpdateMove({ ...selectedMove, name: e.target.value })
                      }
                      className="w-full bg-[#181c26] border border-slate-700 rounded px-2 py-1 text-xs text-slate-100"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-[11px] text-slate-400">Loại nút (Input)</span>
                    <select
                      value={selectedMove.input}
                      onChange={(e) =>
                        props.onUpdateMove({
                          ...selectedMove,
                          input: e.target.value as CombatInputType,
                        })
                      }
                      className="w-full bg-[#181c26] border border-slate-700 rounded px-2 py-1 text-xs text-slate-100"
                    >
                      <option value="light">Light (Chuột trái / J)</option>
                      <option value="heavy">Heavy (Chuột phải / K)</option>
                      <option value="dash">Dash (Space)</option>
                    </select>
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <label className="block space-y-1">
                    <span className="text-[11px] text-slate-400">Animation Clip</span>
                    <select
                      value={selectedMove.animationName}
                      onChange={(e) =>
                        props.onUpdateMove({ ...selectedMove, animationName: e.target.value })
                      }
                      className="w-full bg-[#181c26] border border-slate-700 rounded px-2 py-1 text-xs text-slate-100"
                    >
                      {props.availableClips.map((c) => (
                        <option key={c.name} value={c.name}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block space-y-1">
                    <span className="text-[11px] text-slate-400">Đòn nối Combo</span>
                    <select
                      value={selectedMove.nextComboMoveId ?? ''}
                      onChange={(e) =>
                        props.onUpdateMove({
                          ...selectedMove,
                          nextComboMoveId: e.target.value || null,
                        })
                      }
                      className="w-full bg-[#181c26] border border-slate-700 rounded px-2 py-1 text-xs text-slate-100"
                    >
                      <option value="">Không có (Kết thúc)</option>
                      {props.moves
                        .filter((m) => m.id !== selectedMove.id)
                        .map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name}
                          </option>
                        ))}
                    </select>
                  </label>
                </div>

                <div className="grid grid-cols-4 gap-1.5">
                  <label className="block space-y-0.5">
                    <span className="text-[10px] text-amber-300">Startup (s)</span>
                    <input
                      type="number"
                      step={0.02}
                      min={0}
                      max={selectedMoveDuration}
                      value={selectedMove.startupEnd}
                      onChange={(e) =>
                        props.onUpdateMove({
                          ...selectedMove,
                          startupEnd: Math.max(
                            0,
                            Math.min(selectedMoveDuration, Number(e.target.value) || 0)
                          ),
                        })
                      }
                      className="w-full bg-[#181c26] border border-slate-700 rounded px-1.5 py-1 text-xs font-mono-tabular"
                    />
                  </label>
                  <label className="block space-y-0.5">
                    <span className="text-[10px] text-red-400">Active (s)</span>
                    <input
                      type="number"
                      step={0.02}
                      min={selectedMove.startupEnd}
                      max={selectedMoveDuration}
                      value={selectedMove.activeEnd}
                      onChange={(e) =>
                        props.onUpdateMove({
                          ...selectedMove,
                          activeEnd: Math.max(
                            selectedMove.startupEnd,
                            Math.min(selectedMoveDuration, Number(e.target.value) || 0)
                          ),
                        })
                      }
                      className="w-full bg-[#181c26] border border-slate-700 rounded px-1.5 py-1 text-xs font-mono-tabular"
                    />
                  </label>
                  <label className="block space-y-0.5">
                    <span className="text-[10px] text-cyan-300">Cancel (s)</span>
                    <input
                      type="number"
                      step={0.02}
                      min={0}
                      max={selectedMoveDuration}
                      value={selectedMove.cancelStart}
                      onChange={(e) =>
                        props.onUpdateMove({
                          ...selectedMove,
                          cancelStart: Math.max(
                            0,
                            Math.min(selectedMoveDuration, Number(e.target.value) || 0)
                          ),
                        })
                      }
                      className="w-full bg-[#181c26] border border-slate-700 rounded px-1.5 py-1 text-xs font-mono-tabular"
                    />
                  </label>
                  <label className="block space-y-0.5">
                    <span className="text-[10px] text-slate-400">Lướt (m)</span>
                    <input
                      type="number"
                      step={0.05}
                      min={0}
                      max={4}
                      value={selectedMove.lungeDistance ?? 0}
                      onChange={(e) =>
                        props.onUpdateMove({
                          ...selectedMove,
                          lungeDistance: Math.max(0, Number(e.target.value) || 0),
                        })
                      }
                      className="w-full bg-[#181c26] border border-slate-700 rounded px-1.5 py-1 text-xs font-mono-tabular"
                    />
                  </label>
                </div>

                {/* Hitboxes */}
                <div className="border-t border-slate-800 pt-3 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-semibold text-slate-200">
                      Hitboxes ({selectedMove.hitboxes.length})
                    </h4>
                    <button
                      type="button"
                      onClick={() => props.onAddHitbox(selectedMove.id)}
                      className="flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-xs text-amber-300 border border-slate-700"
                    >
                      <Plus className="w-3 h-3" />
                      Thêm Hitbox
                    </button>
                  </div>

                  {selectedMove.hitboxes.map((hb) => {
                    const outOfRange =
                      hb.startTime < 0 ||
                      hb.endTime > selectedMoveDuration + 1e-4 ||
                      hb.startTime >= hb.endTime;
                    return (
                      <div
                        key={hb.id}
                        className={`p-2.5 rounded border space-y-2 ${
                          outOfRange
                            ? 'bg-red-500/10 border-red-500/60'
                            : 'bg-[#181c26] border-slate-800'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-mono-tabular font-semibold text-slate-200">
                            {hb.id}
                          </span>
                          <button
                            type="button"
                            onClick={() => props.onDeleteHitbox(selectedMove.id, hb.id)}
                            className="text-slate-500 hover:text-red-400"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        {outOfRange && (
                          <div className="text-[11px] text-red-300">
                            Lỗi thời gian hitbox vượt quá thời lượng clip ({selectedMoveDuration.toFixed(2)}s).
                          </div>
                        )}

                        <div className="grid grid-cols-2 gap-1.5">
                          <select
                            value={hb.socket}
                            onChange={(e) =>
                              props.onUpdateHitbox(selectedMove.id, {
                                ...hb,
                                socket: e.target.value,
                              })
                            }
                            className="bg-[#12151c] border border-slate-700 rounded px-1.5 py-1 text-[11px]"
                          >
                            {props.sockets.map((s) => (
                              <option key={s.name} value={s.name}>
                                {s.name}
                              </option>
                            ))}
                          </select>
                          <select
                            value={hb.shape}
                            onChange={(e) =>
                              props.onUpdateHitbox(selectedMove.id, {
                                ...hb,
                                shape: e.target.value as 'sphere' | 'capsule',
                              })
                            }
                            className="bg-[#12151c] border border-slate-700 rounded px-1.5 py-1 text-[11px]"
                          >
                            <option value="capsule">Capsule</option>
                            <option value="sphere">Sphere</option>
                          </select>
                        </div>

                        <div className="grid grid-cols-4 gap-1.5">
                          <label className="block">
                            <span className="text-[10px] text-slate-400">Bắt đầu</span>
                            <input
                              type="number"
                              step={0.02}
                              value={hb.startTime}
                              onChange={(e) =>
                                props.onUpdateHitbox(selectedMove.id, {
                                  ...hb,
                                  startTime: Math.max(0, Number(e.target.value) || 0),
                                })
                              }
                              className="w-full bg-[#12151c] border border-slate-700 rounded px-1 py-0.5 text-[11px] font-mono-tabular"
                            />
                          </label>
                          <label className="block">
                            <span className="text-[10px] text-slate-400">Kết thúc</span>
                            <input
                              type="number"
                              step={0.02}
                              value={hb.endTime}
                              onChange={(e) =>
                                props.onUpdateHitbox(selectedMove.id, {
                                  ...hb,
                                  endTime: Math.min(
                                    selectedMoveDuration,
                                    Math.max(0.02, Number(e.target.value) || 0)
                                  ),
                                })
                              }
                              className="w-full bg-[#12151c] border border-slate-700 rounded px-1 py-0.5 text-[11px] font-mono-tabular"
                            />
                          </label>
                          <label className="block">
                            <span className="text-[10px] text-slate-400">Radius</span>
                            <input
                              type="number"
                              step={0.02}
                              min={0.05}
                              value={hb.radius}
                              onChange={(e) =>
                                props.onUpdateHitbox(selectedMove.id, {
                                  ...hb,
                                  radius: Math.max(0.05, Number(e.target.value) || 0.1),
                                })
                              }
                              className="w-full bg-[#12151c] border border-slate-700 rounded px-1 py-0.5 text-[11px] font-mono-tabular"
                            />
                          </label>
                          <label className="block">
                            <span className="text-[10px] text-slate-400">Length</span>
                            <input
                              type="number"
                              step={0.05}
                              min={0.1}
                              value={hb.length}
                              onChange={(e) =>
                                props.onUpdateHitbox(selectedMove.id, {
                                  ...hb,
                                  length: Math.max(0.1, Number(e.target.value) || 0.2),
                                })
                              }
                              className="w-full bg-[#12151c] border border-slate-700 rounded px-1 py-0.5 text-[11px] font-mono-tabular"
                            />
                          </label>
                        </div>

                        <div className="grid grid-cols-3 gap-1.5">
                          <label className="block">
                            <span className="text-[10px] text-slate-400">Damage</span>
                            <input
                              type="number"
                              value={hb.damage}
                              onChange={(e) =>
                                props.onUpdateHitbox(selectedMove.id, {
                                  ...hb,
                                  damage: Number(e.target.value) || 0,
                                })
                              }
                              className="w-full bg-[#12151c] border border-slate-700 rounded px-1 py-0.5 text-[11px] font-mono-tabular"
                            />
                          </label>
                          <label className="block">
                            <span className="text-[10px] text-slate-400">Knockback</span>
                            <input
                              type="number"
                              step={0.2}
                              value={hb.knockback}
                              onChange={(e) =>
                                props.onUpdateHitbox(selectedMove.id, {
                                  ...hb,
                                  knockback: Number(e.target.value) || 0,
                                })
                              }
                              className="w-full bg-[#12151c] border border-slate-700 rounded px-1 py-0.5 text-[11px] font-mono-tabular"
                            />
                          </label>
                          <label className="block">
                            <span className="text-[10px] text-slate-400">HitStop (ms)</span>
                            <input
                              type="number"
                              step={10}
                              value={hb.hitStopMs}
                              onChange={(e) =>
                                props.onUpdateHitbox(selectedMove.id, {
                                  ...hb,
                                  hitStopMs: Math.max(0, Number(e.target.value) || 0),
                                })
                              }
                              className="w-full bg-[#12151c] border border-slate-700 rounded px-1 py-0.5 text-[11px] font-mono-tabular"
                            />
                          </label>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}
          </>
        )}

        {props.activeTab === 'vfx' && (
          <>
            <section className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-sm font-semibold text-slate-100">
                  VFX Presets (5 mẫu chuẩn)
                </h2>
                {selectedPreset && (
                  <button
                    type="button"
                    onClick={() => props.onTestFirePreset(selectedPreset)}
                    className="flex items-center gap-1 px-2.5 py-1 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs"
                  >
                    <Flame className="w-3.5 h-3.5" />
                    Bắn thử
                  </button>
                )}
              </div>

              <div className="space-y-1">
                {props.vfxPresets.map((p) => {
                  const active = p.id === selectedPreset?.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => props.onSelectPreset(p.id)}
                      className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded text-xs border transition-colors ${
                        active
                          ? 'bg-amber-500/15 border-amber-500/60 text-amber-200'
                          : 'bg-[#181c26] border-slate-800 text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <span className="font-medium truncate">{p.name}</span>
                      <span className="text-[11px] text-slate-400 font-mono-tabular">{p.type}</span>
                    </button>
                  );
                })}
              </div>
            </section>

            {selectedPreset && (
              <section className="border-t border-slate-800 pt-3 space-y-2.5">
                <h3 className="text-xs font-semibold text-amber-300">
                  Thông số: {selectedPreset.name}
                </h3>

                <div className="grid grid-cols-2 gap-2">
                  <label className="block space-y-1">
                    <span className="text-[11px] text-slate-400">Loại hiệu ứng</span>
                    <select
                      value={selectedPreset.type}
                      onChange={(e) =>
                        props.onUpdatePreset({
                          ...selectedPreset,
                          type: e.target.value as VfxType,
                        })
                      }
                      className="w-full bg-[#181c26] border border-slate-700 rounded px-2 py-1 text-xs"
                    >
                      <option value="weapon_ribbon">weapon_ribbon</option>
                      <option value="burst">burst</option>
                      <option value="shockwave_ring">shockwave_ring</option>
                      <option value="aura">aura</option>
                      <option value="trail_particles">trail_particles</option>
                    </select>
                  </label>
                  <div className="grid grid-cols-2 gap-1.5">
                    <label className="block space-y-1">
                      <span className="text-[11px] text-slate-400">Màu đầu</span>
                      <input
                        type="color"
                        value={selectedPreset.colorStart}
                        onChange={(e) =>
                          props.onUpdatePreset({ ...selectedPreset, colorStart: e.target.value })
                        }
                        className="w-full h-7 bg-[#181c26] border border-slate-700 rounded cursor-pointer"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[11px] text-slate-400">Màu cuối</span>
                      <input
                        type="color"
                        value={selectedPreset.colorEnd}
                        onChange={(e) =>
                          props.onUpdatePreset({ ...selectedPreset, colorEnd: e.target.value })
                        }
                        className="w-full h-7 bg-[#181c26] border border-slate-700 rounded cursor-pointer"
                      />
                    </label>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-1.5">
                  <label className="block">
                    <span className="text-[10px] text-slate-400">Số lượng</span>
                    <input
                      type="number"
                      min={1}
                      max={200}
                      value={selectedPreset.count}
                      onChange={(e) =>
                        props.onUpdatePreset({
                          ...selectedPreset,
                          count: Math.max(1, Number(e.target.value) || 1),
                        })
                      }
                      className="w-full bg-[#181c26] border border-slate-700 rounded px-1.5 py-1 text-xs font-mono-tabular"
                    />
                  </label>
                  <label className="block">
                    <span className="text-[10px] text-slate-400">Tốc độ</span>
                    <input
                      type="number"
                      step={0.2}
                      value={selectedPreset.speed}
                      onChange={(e) =>
                        props.onUpdatePreset({
                          ...selectedPreset,
                          speed: Number(e.target.value) || 0,
                        })
                      }
                      className="w-full bg-[#181c26] border border-slate-700 rounded px-1.5 py-1 text-xs font-mono-tabular"
                    />
                  </label>
                  <label className="block">
                    <span className="text-[10px] text-slate-400">Độ tỏa</span>
                    <input
                      type="number"
                      step={0.1}
                      value={selectedPreset.spread}
                      onChange={(e) =>
                        props.onUpdatePreset({
                          ...selectedPreset,
                          spread: Number(e.target.value) || 0,
                        })
                      }
                      className="w-full bg-[#181c26] border border-slate-700 rounded px-1.5 py-1 text-xs font-mono-tabular"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-4 gap-1.5">
                  <label className="block">
                    <span className="text-[10px] text-slate-400">Size 1</span>
                    <input
                      type="number"
                      step={0.02}
                      value={selectedPreset.sizeStart}
                      onChange={(e) =>
                        props.onUpdatePreset({
                          ...selectedPreset,
                          sizeStart: Number(e.target.value) || 0.05,
                        })
                      }
                      className="w-full bg-[#181c26] border border-slate-700 rounded px-1.5 py-1 text-xs font-mono-tabular"
                    />
                  </label>
                  <label className="block">
                    <span className="text-[10px] text-slate-400">Size 2</span>
                    <input
                      type="number"
                      step={0.05}
                      value={selectedPreset.sizeEnd}
                      onChange={(e) =>
                        props.onUpdatePreset({
                          ...selectedPreset,
                          sizeEnd: Number(e.target.value) || 0.01,
                        })
                      }
                      className="w-full bg-[#181c26] border border-slate-700 rounded px-1.5 py-1 text-xs font-mono-tabular"
                    />
                  </label>
                  <label className="block">
                    <span className="text-[10px] text-slate-400">Life (s)</span>
                    <input
                      type="number"
                      step={0.05}
                      min={0.05}
                      value={selectedPreset.lifetime}
                      onChange={(e) =>
                        props.onUpdatePreset({
                          ...selectedPreset,
                          lifetime: Math.max(0.05, Number(e.target.value) || 0.2),
                        })
                      }
                      className="w-full bg-[#181c26] border border-slate-700 rounded px-1.5 py-1 text-xs font-mono-tabular"
                    />
                  </label>
                  <label className="block">
                    <span className="text-[10px] text-slate-400">Phát (s)</span>
                    <input
                      type="number"
                      step={0.05}
                      min={0.05}
                      value={selectedPreset.duration}
                      onChange={(e) =>
                        props.onUpdatePreset({
                          ...selectedPreset,
                          duration: Math.max(0.05, Number(e.target.value) || 0.2),
                        })
                      }
                      className="w-full bg-[#181c26] border border-slate-700 rounded px-1.5 py-1 text-xs font-mono-tabular"
                    />
                  </label>
                </div>
              </section>
            )}

            {/* VFX Timeline Bindings */}
            <section className="border-t border-slate-800 pt-3 space-y-2.5">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-semibold text-slate-200">
                  Gắn kết VFX trên {selectedMove?.name}
                </h4>
                <button
                  type="button"
                  onClick={props.onAddBinding}
                  className="flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-xs text-amber-300 border border-slate-700"
                >
                  <Plus className="w-3 h-3" />
                  Gắn mới
                </button>
              </div>

              <div className="space-y-1">
                {props.vfxBindings
                  .filter((b) => b.moveId === selectedMove?.id)
                  .map((b) => {
                    const p = props.vfxPresets.find((x) => x.id === b.presetId);
                    const active = b.id === selectedBinding?.id;
                    return (
                      <div
                        key={b.id}
                        onClick={() => props.onSelectBinding(b.id)}
                        className={`flex items-center justify-between px-2.5 py-1.5 rounded text-xs border cursor-pointer ${
                          active
                            ? 'bg-amber-500/15 border-amber-500/60 text-amber-200'
                            : 'bg-[#181c26] border-slate-800 text-slate-300'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="truncate font-medium">{p?.name ?? b.presetId}</div>
                          <div className="text-[10px] text-slate-500 font-mono-tabular">
                            {b.trigger === 'on_hit_impact'
                              ? 'Khi trúng đòn (on_hit_impact)'
                              : `Timeline @ ${b.time.toFixed(2)}s · ${b.socket}`}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            props.onDeleteBinding(b.id);
                          }}
                          className="text-slate-500 hover:text-red-400 p-1"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })}
              </div>

              {selectedBinding && (
                <div className="p-2.5 rounded bg-[#181c26] border border-slate-800 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-amber-300">
                      Sửa Marker VFX
                    </span>
                    <button
                      type="button"
                      onClick={() => props.onDuplicateBinding(selectedBinding.id)}
                      className="text-[11px] text-sky-400 hover:text-sky-300"
                    >
                      Nhân bản
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5">
                    <select
                      aria-label="VFX preset"
                      value={selectedBinding.presetId}
                      onChange={(e) =>
                        props.onUpdateBinding({ ...selectedBinding, presetId: e.target.value })
                      }
                      className="bg-[#12151c] border border-slate-700 rounded px-1.5 py-1 text-[11px]"
                    >
                      {props.vfxPresets.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label="Thời điểm kích hoạt VFX"
                      value={selectedBinding.trigger}
                      onChange={(e) =>
                        props.onUpdateBinding({
                          ...selectedBinding,
                          trigger: e.target.value as VfxTrigger,
                        })
                      }
                      className="bg-[#12151c] border border-slate-700 rounded px-1.5 py-1 text-[11px]"
                    >
                      <option value="timeline">Timeline</option>
                      <option value="on_hit_impact">Khi trúng đòn</option>
                    </select>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5">
                    <select
                      aria-label="Socket VFX"
                      value={selectedBinding.socket}
                      onChange={(e) =>
                        props.onUpdateBinding({ ...selectedBinding, socket: e.target.value })
                      }
                      className="bg-[#12151c] border border-slate-700 rounded px-1.5 py-1 text-[11px]"
                    >
                      {props.sockets.map((s) => (
                        <option key={s.name} value={s.name}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                    <input
                      aria-label="Thời điểm VFX (giây)"
                      type="number"
                      step={0.02}
                      min={0}
                      disabled={selectedBinding.trigger === 'on_hit_impact'}
                      value={selectedBinding.time}
                      onChange={(e) =>
                        props.onUpdateBinding({
                          ...selectedBinding,
                          time: Math.max(0, Number(e.target.value) || 0),
                        })
                      }
                      className="bg-[#12151c] border border-slate-700 rounded px-1.5 py-1 text-[11px] font-mono-tabular disabled:opacity-40"
                    />
                  </div>
                </div>
              )}
            </section>
          </>
        )}

        {props.activeTab === 'export' && (
          <>
            <section className="space-y-3">
              <h2 className="font-display text-sm font-semibold text-slate-100">
                Xuất Game & Nhập lại Rig
              </h2>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Tên nhân vật</span>
                <input
                  type="text"
                  value={props.characterName}
                  onChange={(e) => props.onSetCharacterName(e.target.value)}
                  className="w-full bg-[#181c26] border border-slate-700 rounded px-2.5 py-1.5 text-xs text-slate-100"
                />
              </label>

              <div className="grid grid-cols-2 gap-2">
                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-400">Định dạng 3D</span>
                  <select
                    value={props.exportFormat}
                    onChange={(e) => props.onSetExportFormat(e.target.value as 'glb' | 'fbx')}
                    className="w-full bg-[#181c26] border border-slate-700 rounded px-2 py-1.5 text-xs"
                  >
                    <option value="glb">GLB (Hỗ trợ Socket)</option>
                    <option value="fbx">FBX (Ngoài phạm vi)</option>
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-400">Chuẩn tên xương</span>
                  <select
                    value={props.boneNaming}
                    onChange={(e) => props.onSetBoneNaming(e.target.value as BoneNamingMode)}
                    className="w-full bg-[#181c26] border border-slate-700 rounded px-2 py-1.5 text-xs"
                  >
                    <option value="default">Default (Mesh2Motion)</option>
                    <option value="mixamo">Mixamo (mixamorig*)</option>
                  </select>
                </label>
              </div>

              {props.exportFormat === 'fbx' && (
                <div className="p-2.5 rounded bg-amber-500/10 border border-amber-500/40 text-xs text-amber-200">
                  FBX hiện ngoài phạm vi hỗ trợ. Nhập mô hình và xuất nhân vật dùng GLB/glTF; xuất combat kèm socket dùng GLB.
                </div>
              )}

              <div className="space-y-1.5 text-xs text-slate-300">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={props.skeletonOnly}
                    onChange={(e) => props.onSetSkeletonOnly(e.target.checked)}
                    className="accent-amber-500"
                  />
                  <span>Skeleton Only (gỡ vũ khí prop, vẫn giữ socket_*)</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={props.includeMirroredMoves}
                    onChange={(e) => props.onSetIncludeMirroredMoves(e.target.checked)}
                    className="accent-amber-500"
                  />
                  <span>Tự tạo move *_mirror (đảo socket L/R & trục X)</span>
                </label>
              </div>

              <div className="space-y-1">
                <span className="text-[11px] text-slate-400">
                  Chọn clip để xuất ({props.selectedExportClips.length}/{props.availableClips.length})
                </span>
                <div className="max-h-32 overflow-y-auto space-y-1 p-2 rounded bg-[#181c26] border border-slate-800">
                  {props.availableClips.map((c) => {
                    const checked = props.selectedExportClips.includes(c.name);
                    return (
                      <label
                        key={c.name}
                        className="flex items-center justify-between text-xs text-slate-300 cursor-pointer"
                      >
                        <span className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => props.onToggleExportClip(c.name)}
                            className="accent-amber-500"
                          />
                          <span className="font-mono-tabular">{c.name}</span>
                        </span>
                        <span className="text-[10px] text-slate-500 font-mono-tabular">
                          {c.duration.toFixed(2)}s
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {props.exportValidation && !props.exportValidation.valid && (
                <div className="p-2.5 rounded bg-red-500/10 border border-red-500/50 space-y-1">
                  <div className="text-xs font-semibold text-red-300">
                    Không thể xuất Combat do lỗi kiểm tra:
                  </div>
                  {props.exportValidation.errors.map((err, i) => (
                    <div key={i} className="text-[11px] text-red-200">
                      • {err.message}
                    </div>
                  ))}
                </div>
              )}

              <div className="space-y-2 pt-1">
                <button
                  type="button"
                  disabled={props.exportFormat === 'fbx' || Boolean(props.exportBlocked)}
                  onClick={props.onExportGlb}
                  className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-40 disabled:cursor-not-allowed text-slate-950 font-semibold text-xs transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  Xuất {props.characterName || 'character'}.glb (kèm Socket)
                </button>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={props.exportFormat === 'fbx'}
                    onClick={props.onExportCombatJson}
                    className="flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-xs text-slate-100 border border-slate-700"
                  >
                    <Download className="w-3.5 h-3.5" />
                    .combat.json
                  </button>
                  <button
                    type="button"
                    onClick={props.onExportStandaloneVfxJs}
                    className="flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded bg-slate-800 hover:bg-slate-700 text-xs text-slate-100 border border-slate-700"
                  >
                    <Download className="w-3.5 h-3.5" />
                    VfxSystem.js
                  </button>
                </div>
              </div>
            </section>

            {/* Import Section */}
            <section className="border-t border-slate-800 pt-4 space-y-2.5">
              <h3 className="text-xs font-semibold text-slate-200">
                Nhập dữ liệu (Import & Re-bind)
              </h3>
              <div className="grid grid-cols-2 gap-2">
                <label className="flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-700 text-xs text-slate-200 cursor-pointer">
                  <Upload className="w-3.5 h-3.5" />
                  Nạp .combat.json
                  <input
                    type="file"
                    accept=".json"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) props.onImportCombatJson(f);
                      e.target.value = '';
                    }}
                  />
                </label>
                <label className="flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-700 text-xs text-slate-200 cursor-pointer">
                  <Upload className="w-3.5 h-3.5" />
                  Nạp Rig .glb
                  <input
                    type="file"
                    accept=".glb,.gltf"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) props.onImportGlb(f);
                      e.target.value = '';
                    }}
                  />
                </label>
              </div>

              {props.importReport && (
                <div className="space-y-1.5">
                  {props.importReport.errors.length > 0 && (
                    <div className="p-2.5 rounded bg-red-500/10 border border-red-500/50 space-y-1">
                      <div className="text-xs font-semibold text-red-300">
                        Nhập tệp thất bại (không áp dụng dữ liệu):
                      </div>
                      {props.importReport.errors.map((err, i) => (
                        <div key={i} className="text-[11px] text-red-200">
                          • {err}
                        </div>
                      ))}
                    </div>
                  )}
                  {props.importReport.warnings.length > 0 && (
                    <div className="p-2.5 rounded bg-amber-500/10 border border-amber-500/40 space-y-1">
                      <div className="text-xs font-semibold text-amber-300">
                        Cảnh báo khớp xương (Re-bind):
                      </div>
                      {props.importReport.warnings.map((w, i) => (
                        <div key={i} className="text-[11px] text-amber-200">
                          • {w}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div className="pt-2 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-slate-400">Mã nhúng Three.js Game</span>
                  <button
                    type="button"
                    onClick={handleCopySnippet}
                    className="flex items-center gap-1 text-[11px] text-amber-400 hover:text-amber-300"
                  >
                    {copiedSnippet ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    {copiedSnippet ? 'Đã chép' : 'Copy Embed Snippet'}
                  </button>
                </div>
                <pre className="p-2 rounded bg-[#0a0c10] border border-slate-800 text-[10px] font-mono-tabular text-slate-300 whitespace-pre-wrap break-all leading-relaxed">
                  {props.embedSnippet}
                </pre>
              </div>
            </section>
          </>
        )}
      </div>
    </aside>
  );
};
