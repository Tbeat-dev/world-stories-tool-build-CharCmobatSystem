import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Flame,
  Plus,
  Shield,
  Sword,
  Trash2,
  Upload,
} from 'lucide-react';
import { PROP_CATALOG } from '../../combat/RigBuilder';
import type {
  BoneNamingMode,
  CombatHitboxDef,
  CombatInputType,
  CombatMoveDef,
  PropWeaponId,
  SocketDef,
  ValidationResult,
} from '../../combat/types';
import type { VfxBinding, VfxPreset } from '../../vfx/VfxSystem';
import { InspectorPanel } from '../../combat-ui/InspectorPanel';
import type {
  AnimClip,
  AnimatorParam,
  Item,
  ItemType,
  Move,
  MoveHitbox,
  MoveVfxRef,
  ProjectState,
  Socket,
  SocketUsageSummary,
} from '../../store/projectTypes';
import { validateMoveReferences } from '../../store/projectValidation';
import { SafeDeleteModal } from './SafeDeleteModal';
import SpotlightCard from '../reactbits/SpotlightCard/SpotlightCard';

interface ItemMoveStagePanelProps {
  project: ProjectState;
  subTab: 'sockets' | 'moves' | 'vfx';
  onChangeSubTab: (tab: 'sockets' | 'moves' | 'vfx') => void;

  // Engine & 3D helpers
  modelRigValid: boolean;
  equippedProp: PropWeaponId;
  hasPropWarning: boolean;
  socketWarning: string | null;
  socketsDef: SocketDef[];
  selectedSocketName: string | null;
  gizmoMode: 'translate' | 'rotate';
  boneNames: string[];
  showSkeleton: boolean;
  showSocketGizmos: boolean;
  onEquipProp: (propId: PropWeaponId, socketName?: string) => void;
  onEquipCustomItemGlb: (file: File, socketName: string) => Promise<string>;
  onSelectSocket: (name: string | null) => void;
  onSetGizmoMode: (mode: 'translate' | 'rotate') => void;
  onRebindSocketBone: (socketName: string, boneName: string) => void;
  onUpdateSocketTransform: (
    socketName: string,
    pos: [number, number, number],
    rot: [number, number, number]
  ) => void;
  onCreateSocket: (name: string, boneName: string) => void;
  inspectSocketUsage: (socketId: string) => SocketUsageSummary;
  onDeleteSocketImmediate: (socketId: string) => void;
  onDeleteSocketWithResolution: (
    socketId: string,
    resolution: { mode: 'replace'; replacementSocketId: string } | { mode: 'detach' }
  ) => void;
  onToggleSkeleton: () => void;
  onToggleSocketGizmos: () => void;

  // Items
  onUpsertItem: (item: Item) => void;
  onDeleteItem: (itemId: string) => void;
  onSelectItem: (itemId: string) => void;

  // Moves (store-backed with strict save validation)
  onSelectMove: (moveId: string) => void;
  onSaveMove: (move: Move) => { ok: boolean; errors: string[] };
  onDeleteMove: (moveId: string) => void;

  // VFX Studio (Advanced)
  combatMoves: CombatMoveDef[];
  vfxPresets: VfxPreset[];
  vfxBindings: VfxBinding[];
  selectedPresetId: string;
  selectedBindingId: string | null;
  currentTime: number;
  onSelectPreset: (id: string) => void;
  onUpdatePreset: (p: VfxPreset) => void;
  onTestFirePreset: (p: VfxPreset) => void;
  onSelectBinding: (id: string | null) => void;
  onAddBinding: () => void;
  onUpdateBinding: (b: VfxBinding) => void;
  onDuplicateBinding: (id: string) => void;
  onDeleteBinding: (id: string) => void;

  onNotify: (msg: string) => void;
}

export const ItemMoveStagePanel: React.FC<ItemMoveStagePanelProps> = (props) => {
  const { project } = props;
  const sockets = project.character.sockets;
  const clips = project.clips.filter((c) => c.characterId === project.character.id);
  const triggerParams: AnimatorParam[] = project.animator.params.filter(
    (p) => p.type === 'trigger'
  );

  // Socket creation & safe-delete state
  const [newSocketName, setNewSocketName] = useState('socket_custom');
  const [newSocketBone, setNewSocketBone] = useState(props.boneNames[0] ?? 'hand_r');
  const [socketDeleteUsage, setSocketDeleteUsage] = useState<SocketUsageSummary | null>(null);

  // Item creation/editing
  const selectedItem =
    project.items.find((it) => it.id === project.selectedItemId) ?? project.items[0] ?? null;

  // Move draft editing with strict reference validation before committing to store
  const storeSelectedMove =
    project.moves.find((m) => m.id === project.selectedMoveId) ?? project.moves[0] ?? null;
  const [moveDraft, setMoveDraft] = useState<Move | null>(storeSelectedMove);
  const [showAdvancedHitbox, setShowAdvancedHitbox] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  React.useEffect(() => {
    setMoveDraft(storeSelectedMove);
    setSaveError(null);
  }, [storeSelectedMove?.id, storeSelectedMove]);

  const draftValidationIssues = useMemo(() => {
    if (!moveDraft) return [];
    return validateMoveReferences(moveDraft, project);
  }, [moveDraft, project]);

  const canSaveMove = moveDraft !== null && draftValidationIssues.length === 0;

  const selectedSocketObj: Socket | null =
    sockets.find((s) => s.name === props.selectedSocketName || s.id === props.selectedSocketName) ??
    null;

  const handleRequestDeleteSocket = (sock: Socket) => {
    const usage = props.inspectSocketUsage(sock.id);
    if (usage.totalRefs > 0) {
      setSocketDeleteUsage(usage);
      return;
    }
    props.onDeleteSocketImmediate(sock.id);
  };

  const handleSaveDraftMove = () => {
    if (!moveDraft) return;
    const res = props.onSaveMove(moveDraft);
    if (!res.ok) {
      setSaveError(res.errors.join(' '));
      return;
    }
    setSaveError(null);
    props.onNotify(`Đã lưu Move "${moveDraft.name}".`);
  };

  return (
    <div className="w-[380px] shrink-0 bg-[#12151c] border-l border-slate-800/90 flex flex-col h-full overflow-hidden">
      <div className="grid grid-cols-3 border-b border-slate-800 bg-[#0f1218] shrink-0">
        {(
          [
            ['sockets', 'Vật phẩm & Socket'],
            ['moves', 'Moves & Hitbox'],
            ['vfx', 'Nâng cao: VFX'],
          ] as const
        ).map(([tab, label]) => (
          <button
            key={tab}
            type="button"
            onClick={() => props.onChangeSubTab(tab)}
            className={`py-2 text-[11px] font-medium border-b-2 transition-colors ${
              props.subTab === tab
                ? 'border-emerald-500 text-emerald-300 bg-[#12151c]'
                : 'border-transparent text-slate-400 hover:text-slate-100'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {props.subTab === 'sockets' && (
        <div className="flex-1 overflow-y-auto p-3.5 space-y-4">
          {/* Items Section */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-sm font-semibold text-slate-100 flex items-center gap-1.5">
                <Sword className="w-4 h-4 text-emerald-400" />
                Vật phẩm (Items)
              </h2>
              <button
                type="button"
                disabled={sockets.length === 0}
                title={sockets.length === 0 ? 'Chưa có socket để gắn vật phẩm.' : undefined}
                onClick={() => {
                  if (sockets.length === 0) return;
                  const id = `item_${Date.now().toString(36)}`;
                  const newItem: Item = {
                    id,
                    name: `Vũ khí ${project.items.length + 1}`,
                    type: 'weapon',
                    modelRef: 'longsword',
                    socketId: sockets[0].id,
                    stats: { damageMultiplier: 1 },
                    hitboxIds: [],
                  };
                  props.onUpsertItem(newItem);
                  props.onSelectItem(id);
                }}
                className="flex items-center gap-1 px-2 py-1 rounded bg-emerald-500/20 hover:bg-emerald-500/30 disabled:opacity-40 border border-emerald-500/40 text-[11px] font-semibold text-emerald-200"
              >
                <Plus className="w-3 h-3" />
                Thêm Item
              </button>
            </div>

            {sockets.length === 0 && (
              <div className="p-2.5 rounded bg-red-500/10 border border-red-500/40 text-xs text-red-200">
                Chưa có socket nào trên nhân vật. Không thể gắn vật phẩm cho tới khi có ít nhất 1 socket.
              </div>
            )}

            <div className="space-y-1.5">
              {project.items.map((it) => {
                const sock = sockets.find((s) => s.id === it.socketId || s.name === it.socketId);
                const isSel = it.id === selectedItem?.id;
                return (
                  <SpotlightCard
                    key={it.id}
                    spotlightColor="#10b981"
                    intensity={0.1}
                    onClick={() => props.onSelectItem(it.id)}
                    className={`!rounded !p-2 cursor-pointer border space-y-1 ${
                      isSel
                        ? '!bg-emerald-500/15 border-emerald-500/60'
                        : '!bg-[#161a23] border-slate-800'
                    }`}
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-slate-100 truncate">{it.name}</span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          props.onDeleteItem(it.id);
                        }}
                        className="text-slate-500 hover:text-red-400"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="flex items-center justify-between text-[10px] text-slate-400 font-mono-tabular">
                      <span>
                        {it.type} · {it.modelRef}
                      </span>
                      <span className={sock ? 'text-emerald-300' : 'text-red-300'}>
                        {sock ? `${sock.name} (${sock.boneName})` : 'Chưa gắn socket!'}
                      </span>
                    </div>
                  </SpotlightCard>
                );
              })}
            </div>

            {selectedItem && (
              <div className="p-2.5 rounded bg-[#161a23] border border-slate-800 space-y-2.5 text-xs">
                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-0.5">
                    <span className="text-[11px] text-slate-400">Tên Item</span>
                    <input
                      type="text"
                      value={selectedItem.name}
                      onChange={(e) =>
                        props.onUpsertItem({ ...selectedItem, name: e.target.value })
                      }
                      className="w-full px-2 py-1 text-xs"
                    />
                  </label>
                  <label className="space-y-0.5">
                    <span className="text-[11px] text-slate-400">Loại</span>
                    <select
                      value={selectedItem.type}
                      onChange={(e) =>
                        props.onUpsertItem({ ...selectedItem, type: e.target.value as ItemType })
                      }
                      className="w-full px-2 py-1 text-xs"
                    >
                      <option value="weapon">Vũ khí</option>
                      <option value="shield">Khiên</option>
                      <option value="accessory">Phụ kiện</option>
                    </select>
                  </label>
                </div>

                <label className="block space-y-0.5">
                  <span className="text-[11px] text-slate-400">Gắn vào Socket (nhìn thấy ngay trên nhân vật)</span>
                  <select
                    disabled={sockets.length === 0}
                    value={selectedItem.socketId}
                    onChange={(e) =>
                      props.onUpsertItem({ ...selectedItem, socketId: e.target.value })
                    }
                    className="w-full px-2 py-1 text-xs disabled:opacity-40"
                  >
                    <option value="">-- Chọn socket --</option>
                    {sockets.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} ({s.boneName})
                      </option>
                    ))}
                  </select>
                </label>

                <div className="grid grid-cols-2 gap-2 items-end">
                  <label className="space-y-0.5">
                    <span className="text-[11px] text-slate-400">Mẫu vũ khí có sẵn</span>
                    <select
                      value={
                        PROP_CATALOG.some((p) => p.id === selectedItem.modelRef)
                          ? selectedItem.modelRef
                          : props.equippedProp
                      }
                      onChange={(e) => {
                        const propId = e.target.value as PropWeaponId;
                        props.onEquipProp(propId, selectedItem.socketId);
                        props.onUpsertItem({ ...selectedItem, modelRef: propId });
                      }}
                      className="w-full px-2 py-1 text-xs"
                    >
                      {PROP_CATALOG.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex items-center justify-center gap-1 py-1.5 px-2 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-700 text-[11px] text-sky-300 cursor-pointer">
                    <Upload className="w-3.5 h-3.5" />
                    <span>Nhập .glb vũ khí</span>
                    <input
                      type="file"
                      accept=".glb,.gltf"
                      className="hidden"
                      onChange={async (e) => {
                        const f = e.target.files?.[0];
                        e.target.value = '';
                        if (!f) return;
                        if (!selectedItem.socketId) {
                          props.onNotify('Chọn socket trước khi gắn model vũ khí.');
                          return;
                        }
                        try {
                          const modelName = await props.onEquipCustomItemGlb(
                            f,
                            selectedItem.socketId
                          );
                          props.onUpsertItem({ ...selectedItem, modelRef: modelName });
                          props.onNotify(`Đã gắn "${modelName}" vào ${selectedItem.socketId}.`);
                        } catch (err) {
                          props.onNotify((err as Error).message);
                        }
                      }}
                    />
                  </label>
                </div>
              </div>
            )}
          </section>

          {/* Sockets Management + Safe Delete */}
          <section className="border-t border-slate-800 pt-3 space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-xs font-semibold text-slate-200">
                Sockets ({sockets.length})
              </h3>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={props.onToggleSkeleton}
                  className={`px-2 py-0.5 rounded text-[10px] border ${
                    props.showSkeleton
                      ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-300'
                      : 'bg-[#181c26] border-slate-700 text-slate-300'
                  }`}
                >
                  {props.showSkeleton ? 'Ẩn Xương' : 'Hiện Xương'}
                </button>
                <button
                  type="button"
                  onClick={props.onToggleSocketGizmos}
                  className={`px-2 py-0.5 rounded text-[10px] border ${
                    props.showSocketGizmos
                      ? 'bg-sky-500/20 border-sky-500/50 text-sky-300'
                      : 'bg-[#181c26] border-slate-700 text-slate-300'
                  }`}
                >
                  Gizmo
                </button>
              </div>
            </div>

            {/* Add Custom Socket */}
            <div className="grid grid-cols-12 gap-1">
              <input
                type="text"
                value={newSocketName}
                onChange={(e) => setNewSocketName(e.target.value)}
                placeholder="socket_..."
                className="col-span-5 px-1.5 py-1 text-[11px]"
              />
              <select
                value={props.boneNames.includes(newSocketBone) ? newSocketBone : props.boneNames[0] ?? ''}
                onChange={(e) => setNewSocketBone(e.target.value)}
                className="col-span-5 px-1 py-1 text-[11px]"
              >
                {props.boneNames.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => props.onCreateSocket(newSocketName, newSocketBone)}
                className="col-span-2 flex items-center justify-center rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-200"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="space-y-1 max-h-40 overflow-y-auto">
              {sockets.map((s) => {
                const active = s.name === props.selectedSocketName;
                return (
                  <div
                    key={s.id}
                    onClick={() => props.onSelectSocket(active ? null : s.name)}
                    className={`flex items-center justify-between px-2 py-1.5 rounded text-xs border cursor-pointer ${
                      active
                        ? 'bg-emerald-500/15 border-emerald-500/60 text-emerald-200'
                        : 'bg-[#161a23] border-slate-800 text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    <span className="font-mono-tabular truncate">{s.name}</span>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-[10px] text-slate-500 font-mono-tabular">
                        {s.boneName}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleRequestDeleteSocket(s);
                        }}
                        className="text-slate-500 hover:text-red-400"
                        title="Xóa socket"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {selectedSocketObj && (
              <div className="p-2.5 rounded bg-[#161a23] border border-slate-800 space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-emerald-300">{selectedSocketObj.name}</span>
                  <div className="flex gap-1">
                    <button
                      type="button"
                      onClick={() => props.onSetGizmoMode('translate')}
                      className={`px-2 py-0.5 rounded text-[10px] ${
                        props.gizmoMode === 'translate'
                          ? 'bg-amber-500 text-slate-950 font-semibold'
                          : 'bg-slate-800 text-slate-300'
                      }`}
                    >
                      Dịch
                    </button>
                    <button
                      type="button"
                      onClick={() => props.onSetGizmoMode('rotate')}
                      className={`px-2 py-0.5 rounded text-[10px] ${
                        props.gizmoMode === 'rotate'
                          ? 'bg-amber-500 text-slate-950 font-semibold'
                          : 'bg-slate-800 text-slate-300'
                      }`}
                    >
                      Xoay
                    </button>
                  </div>
                </div>
                <select
                  value={selectedSocketObj.boneName}
                  onChange={(e) =>
                    props.onRebindSocketBone(selectedSocketObj.name, e.target.value)
                  }
                  className="w-full px-2 py-1 text-xs"
                >
                  {props.boneNames.map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
                <div className="grid grid-cols-3 gap-1">
                  {(['X', 'Y', 'Z'] as const).map((axis, idx) => (
                    <input
                      key={axis}
                      type="number"
                      step={0.02}
                      value={selectedSocketObj.offset[idx]}
                      onChange={(e) => {
                        const nextPos: [number, number, number] = [...selectedSocketObj.offset];
                        nextPos[idx] = Number(e.target.value) || 0;
                        props.onUpdateSocketTransform(
                          selectedSocketObj.name,
                          nextPos,
                          selectedSocketObj.rotation
                        );
                      }}
                      className="px-1.5 py-1 text-[11px] font-mono-tabular"
                    />
                  ))}
                </div>
              </div>
            )}
          </section>
        </div>
      )}

      {props.subTab === 'moves' && (
        <div className="flex-1 overflow-y-auto p-3.5 space-y-3.5">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-slate-100">
              Đòn đánh (Moves)
            </h2>
            <button
              type="button"
              onClick={() => {
                const newMove: Move = {
                  id: `move_${Date.now().toString(36)}`,
                  name: `Đòn mới ${project.moves.length + 1}`,
                  characterId: project.character.id,
                  clipId: clips[0]?.id ?? '',
                  triggerParamId: triggerParams[0]?.id ?? '',
                  inputKind: 'light',
                  requiredItemId: project.items[0]?.id,
                  frames: { startup: 5, active: 8, recovery: 9 },
                  cancelStartFrame: 12,
                  nextComboMoveId: null,
                  mirrorOf: null,
                  lungeDistance: 0.4,
                  hitboxes: [],
                  vfx: [],
                };
                setMoveDraft(newMove);
                setSaveError(null);
              }}
              className="flex items-center gap-1 px-2 py-1 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs"
            >
              <Plus className="w-3.5 h-3.5" />
              Soạn Move mới
            </button>
          </div>

          <div className="space-y-1 max-h-36 overflow-y-auto">
            {project.moves.map((m) => {
              const clip = clips.find((c) => c.id === m.clipId);
              const active = m.id === moveDraft?.id;
              return (
                <div
                  key={m.id}
                  onClick={() => props.onSelectMove(m.id)}
                  className={`flex items-center justify-between px-2.5 py-1.5 rounded text-xs border cursor-pointer ${
                    active
                      ? 'bg-emerald-500/15 border-emerald-500/60 text-emerald-200'
                      : 'bg-[#161a23] border-slate-800 text-slate-300 hover:border-slate-700'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="font-semibold truncate flex items-center gap-1.5">
                      <span>{m.name}</span>
                      {m.needsCheck && (
                        <span className="px-1 rounded bg-amber-500/20 text-amber-300 text-[9px]">
                          Cần kiểm tra
                        </span>
                      )}
                    </div>
                    <div className="text-[10px] text-slate-400 font-mono-tabular truncate">
                      {clip?.name ?? 'Thiếu clip'} · S{m.frames.startup}/A{m.frames.active}/R{m.frames.recovery}
                    </div>
                  </div>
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
                </div>
              );
            })}
          </div>

          {moveDraft && (
            <div className="border-t border-slate-800 pt-3 space-y-2.5 text-xs">
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-0.5">
                  <span className="text-[11px] text-slate-400">Tên Move</span>
                  <input
                    type="text"
                    value={moveDraft.name}
                    onChange={(e) => setMoveDraft({ ...moveDraft, name: e.target.value })}
                    className="w-full px-2 py-1 text-xs"
                  />
                </label>
                <label className="space-y-0.5">
                  <span className="text-[11px] text-slate-400">Loại nút</span>
                  <select
                    value={moveDraft.inputKind}
                    onChange={(e) =>
                      setMoveDraft({ ...moveDraft, inputKind: e.target.value as CombatInputType })
                    }
                    className="w-full px-2 py-1 text-xs"
                  >
                    <option value="light">Light (J / Chuột trái)</option>
                    <option value="heavy">Heavy (K / Chuột phải)</option>
                    <option value="dash">Dash (Space)</option>
                  </select>
                </label>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-0.5">
                  <span className="text-[11px] text-slate-400">Clip (bắt buộc)</span>
                  <select
                    value={moveDraft.clipId}
                    onChange={(e) => setMoveDraft({ ...moveDraft, clipId: e.target.value })}
                    className="w-full px-2 py-1 text-xs"
                  >
                    <option value="">-- Chọn clip --</option>
                    {clips.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="space-y-0.5">
                  <span className="text-[11px] text-slate-400">Trigger Animator (bắt buộc)</span>
                  <select
                    value={moveDraft.triggerParamId}
                    onChange={(e) =>
                      setMoveDraft({ ...moveDraft, triggerParamId: e.target.value })
                    }
                    className="w-full px-2 py-1 text-xs"
                  >
                    <option value="">-- Chọn trigger --</option>
                    {triggerParams.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <label className="block space-y-0.5">
                <span className="text-[11px] text-slate-400">Vật phẩm yêu cầu (tùy chọn)</span>
                <select
                  value={moveDraft.requiredItemId ?? ''}
                  onChange={(e) =>
                    setMoveDraft({
                      ...moveDraft,
                      requiredItemId: e.target.value || undefined,
                    })
                  }
                  className="w-full px-2 py-1 text-xs"
                >
                  <option value="">Không yêu cầu vũ khí</option>
                  {project.items.map((it) => (
                    <option key={it.id} value={it.id}>
                      {it.name}
                    </option>
                  ))}
                </select>
              </label>

              {/* Startup / Active / Recovery Frames */}
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    ['startup', 'Startup (f)'],
                    ['active', 'Active (f)'],
                    ['recovery', 'Recovery (f)'],
                  ] as const
                ).map(([key, label]) => (
                  <label key={key} className="space-y-0.5">
                    <span className="text-[10px] text-slate-400">{label}</span>
                    <input
                      type="number"
                      min={0}
                      value={moveDraft.frames[key]}
                      onChange={(e) =>
                        setMoveDraft({
                          ...moveDraft,
                          frames: {
                            ...moveDraft.frames,
                            [key]: Math.max(0, Number(e.target.value) || 0),
                          },
                        })
                      }
                      className="w-full px-1.5 py-1 text-xs font-mono-tabular"
                    />
                  </label>
                ))}
              </div>

              {/* Hitboxes */}
              <div className="p-2 rounded bg-[#161a23] border border-slate-800 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-slate-300">
                    Hitbox ({moveDraft.hitboxes.length})
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setShowAdvancedHitbox((v) => !v)}
                      className="text-[10px] text-slate-400 hover:text-slate-200"
                    >
                      {showAdvancedHitbox ? 'Ẩn nâng cao' : 'Nâng cao'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const defaultSock =
                          sockets.find((s) => s.name === 'socket_weapon_tip') ?? sockets[0];
                        const hb: MoveHitbox = {
                          id: `hb_${Date.now().toString(36)}`,
                          attach: {
                            socketId: defaultSock?.id,
                            boneName: defaultSock?.boneName ?? 'hand_r',
                          },
                          shape: 'capsule',
                          offset: [0, 0, -0.2],
                          radius: 0.25,
                          length: 0.8,
                          activeFrom: moveDraft.frames.startup,
                          activeTo: moveDraft.frames.startup + moveDraft.frames.active,
                          damage: 25,
                          knockback: 2,
                          hitStopMs: 60,
                        };
                        setMoveDraft({ ...moveDraft, hitboxes: [...moveDraft.hitboxes, hb] });
                      }}
                      className="px-2 py-0.5 rounded bg-emerald-500/20 border border-emerald-500/40 text-[10px] text-emerald-200"
                    >
                      + Hitbox
                    </button>
                  </div>
                </div>

                {moveDraft.hitboxes.map((hb, idx) => (
                  <div key={hb.id} className="p-2 rounded bg-[#0e1116] border border-slate-800 space-y-1.5">
                    <div className="grid grid-cols-12 gap-1 items-center">
                      <select
                        value={hb.attach.socketId ?? ''}
                        onChange={(e) => {
                          const sock = sockets.find((s) => s.id === e.target.value);
                          const nextHbs = moveDraft.hitboxes.map((x, i) =>
                            i === idx
                              ? {
                                  ...x,
                                  attach: {
                                    socketId: e.target.value || undefined,
                                    boneName: sock?.boneName ?? x.attach.boneName,
                                  },
                                }
                              : x
                          );
                          setMoveDraft({ ...moveDraft, hitboxes: nextHbs });
                        }}
                        className="col-span-6 px-1 py-0.5 text-[11px]"
                      >
                        {sockets.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                      <input
                        type="number"
                        value={hb.damage}
                        title="Damage"
                        onChange={(e) => {
                          const nextHbs = moveDraft.hitboxes.map((x, i) =>
                            i === idx ? { ...x, damage: Math.max(0, Number(e.target.value) || 0) } : x
                          );
                          setMoveDraft({ ...moveDraft, hitboxes: nextHbs });
                        }}
                        className="col-span-3 px-1 py-0.5 text-[11px] font-mono-tabular"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setMoveDraft({
                            ...moveDraft,
                            hitboxes: moveDraft.hitboxes.filter((_, i) => i !== idx),
                          })
                        }
                        className="col-span-3 flex justify-end text-red-400 hover:text-red-300"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>

                    {showAdvancedHitbox && (
                      <div className="grid grid-cols-4 gap-1 text-[10px]">
                        <input
                          type="number"
                          value={hb.activeFrom}
                          title="Active from frame"
                          onChange={(e) => {
                            const nextHbs = moveDraft.hitboxes.map((x, i) =>
                              i === idx ? { ...x, activeFrom: Number(e.target.value) || 0 } : x
                            );
                            setMoveDraft({ ...moveDraft, hitboxes: nextHbs });
                          }}
                          className="px-1 py-0.5 font-mono-tabular"
                        />
                        <input
                          type="number"
                          value={hb.activeTo}
                          title="Active to frame"
                          onChange={(e) => {
                            const nextHbs = moveDraft.hitboxes.map((x, i) =>
                              i === idx ? { ...x, activeTo: Number(e.target.value) || 0 } : x
                            );
                            setMoveDraft({ ...moveDraft, hitboxes: nextHbs });
                          }}
                          className="px-1 py-0.5 font-mono-tabular"
                        />
                        <input
                          type="number"
                          step={0.05}
                          value={hb.radius}
                          title="Radius"
                          onChange={(e) => {
                            const nextHbs = moveDraft.hitboxes.map((x, i) =>
                              i === idx ? { ...x, radius: Math.max(0.05, Number(e.target.value) || 0.2) } : x
                            );
                            setMoveDraft({ ...moveDraft, hitboxes: nextHbs });
                          }}
                          className="px-1 py-0.5 font-mono-tabular"
                        />
                        <input
                          type="number"
                          step={0.05}
                          value={hb.length}
                          title="Length"
                          onChange={(e) => {
                            const nextHbs = moveDraft.hitboxes.map((x, i) =>
                              i === idx ? { ...x, length: Math.max(0.05, Number(e.target.value) || 0.5) } : x
                            );
                            setMoveDraft({ ...moveDraft, hitboxes: nextHbs });
                          }}
                          className="px-1 py-0.5 font-mono-tabular"
                        />
                      </div>
                    )}
                  </div>
                ))}
              </div>

              {/* VFX on Move */}
              <div className="p-2 rounded bg-[#161a23] border border-slate-800 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-slate-300 flex items-center gap-1">
                    <Flame className="w-3 h-3 text-amber-400" />
                    VFX theo frame ({moveDraft.vfx.length})
                  </span>
                  <button
                    type="button"
                    disabled={props.vfxPresets.length === 0}
                    onClick={() => {
                      const preset = props.vfxPresets[0];
                      if (!preset) return;
                      const ref: MoveVfxRef = {
                        id: `mvfx_${Date.now().toString(36)}`,
                        vfxId: preset.id,
                        atFrame: moveDraft.frames.startup,
                        socketId: sockets[0]?.id,
                        trigger: 'timeline',
                      };
                      setMoveDraft({ ...moveDraft, vfx: [...moveDraft.vfx, ref] });
                    }}
                    className="px-2 py-0.5 rounded bg-amber-500/20 border border-amber-500/40 text-[10px] text-amber-200"
                  >
                    + VFX
                  </button>
                </div>
                {moveDraft.vfx.map((vr, idx) => (
                  <div key={vr.id} className="grid grid-cols-12 gap-1 items-center">
                    <select
                      value={vr.vfxId}
                      onChange={(e) => {
                        const nextVfx = moveDraft.vfx.map((x, i) =>
                          i === idx ? { ...x, vfxId: e.target.value } : x
                        );
                        setMoveDraft({ ...moveDraft, vfx: nextVfx });
                      }}
                      className="col-span-6 px-1 py-0.5 text-[11px]"
                    >
                      {props.vfxPresets.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                    <input
                      type="number"
                      min={0}
                      value={vr.atFrame}
                      onChange={(e) => {
                        const nextVfx = moveDraft.vfx.map((x, i) =>
                          i === idx ? { ...x, atFrame: Math.max(0, Number(e.target.value) || 0) } : x
                        );
                        setMoveDraft({ ...moveDraft, vfx: nextVfx });
                      }}
                      className="col-span-4 px-1 py-0.5 text-[11px] font-mono-tabular"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setMoveDraft({
                          ...moveDraft,
                          vfx: moveDraft.vfx.filter((_, i) => i !== idx),
                        })
                      }
                      className="col-span-2 flex justify-end text-red-400"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>

              {/* Validation & Save Gate */}
              {draftValidationIssues.length > 0 && (
                <div className="p-2 rounded bg-red-500/10 border border-red-500/40 space-y-1">
                  {draftValidationIssues.map((iss) => (
                    <div key={iss.id} className="flex items-start gap-1.5 text-[11px] text-red-200">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>{iss.message}</span>
                    </div>
                  ))}
                </div>
              )}

              {saveError && (
                <div className="p-2 rounded bg-red-500/15 border border-red-500/50 text-[11px] text-red-200">
                  {saveError}
                </div>
              )}

              <button
                type="button"
                disabled={!canSaveMove}
                onClick={handleSaveDraftMove}
                className="w-full flex items-center justify-center gap-1.5 py-2 px-3 rounded bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 disabled:cursor-not-allowed text-slate-950 font-semibold text-xs"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                Lưu Move vào dự án
              </button>
            </div>
          )}
        </div>
      )}

      {props.subTab === 'vfx' && (
        <div className="flex-1 min-h-0 overflow-hidden [&>aside]:!w-full [&>aside]:!border-l-0">
          <InspectorPanel
            activeTab="vfx"
            modelRigValid={props.modelRigValid}
            equippedProp={props.equippedProp}
            hasPropWarning={props.hasPropWarning}
            socketWarning={props.socketWarning}
            sockets={props.socketsDef}
            selectedSocketName={props.selectedSocketName}
            gizmoMode={props.gizmoMode}
            boneNames={props.boneNames}
            showSkeleton={props.showSkeleton}
            showSocketGizmos={props.showSocketGizmos}
            onEquipProp={(p) => props.onEquipProp(p)}
            onSelectSocket={props.onSelectSocket}
            onSetGizmoMode={props.onSetGizmoMode}
            onRebindSocketBone={props.onRebindSocketBone}
            onUpdateSocketTransform={props.onUpdateSocketTransform}
            onToggleSkeleton={props.onToggleSkeleton}
            onToggleSocketGizmos={props.onToggleSocketGizmos}
            moves={props.combatMoves}
            selectedMoveId={moveDraft?.id ?? ''}
            availableClips={clips.map((c) => ({ name: c.name, duration: c.duration }))}
            onSelectMove={props.onSelectMove}
            onAddMove={() => {}}
            onDeleteMove={props.onDeleteMove}
            onUpdateMove={() => {}}
            onAddHitbox={() => {}}
            onUpdateHitbox={() => {}}
            onDeleteHitbox={() => {}}
            vfxPresets={props.vfxPresets}
            vfxBindings={props.vfxBindings}
            selectedPresetId={props.selectedPresetId}
            selectedBindingId={props.selectedBindingId}
            currentTime={props.currentTime}
            onSelectPreset={props.onSelectPreset}
            onUpdatePreset={props.onUpdatePreset}
            onTestFirePreset={props.onTestFirePreset}
            onSelectBinding={props.onSelectBinding}
            onAddBinding={props.onAddBinding}
            onUpdateBinding={props.onUpdateBinding}
            onDuplicateBinding={props.onDuplicateBinding}
            onDeleteBinding={props.onDeleteBinding}
            characterName={project.character.name}
            boneNaming={project.boneNaming}
            skeletonOnly={false}
            includeMirroredMoves={false}
            selectedExportClips={[]}
            exportFormat="glb"
            exportValidation={null}
            importReport={null}
            embedSnippet=""
            onSetCharacterName={() => {}}
            onSetBoneNaming={() => {}}
            onSetSkeletonOnly={() => {}}
            onSetIncludeMirroredMoves={() => {}}
            onToggleExportClip={() => {}}
            onSetExportFormat={() => {}}
            onExportGlb={() => {}}
            onExportCombatJson={() => {}}
            onExportStandaloneVfxJs={() => {}}
            onImportCombatJson={() => {}}
            onImportGlb={() => {}}
          />
        </div>
      )}

      {/* Safe Delete Socket Modal */}
      <SafeDeleteModal
        open={socketDeleteUsage !== null}
        entityLabel="Socket"
        entityName={socketDeleteUsage?.socketName ?? ''}
        usages={[
          { category: 'Vật phẩm (Items)', items: socketDeleteUsage?.itemNames ?? [] },
          {
            category: 'Hitbox & VFX trong Move',
            items: [
              ...(socketDeleteUsage?.moveHitboxCount
                ? [`${socketDeleteUsage.moveHitboxCount} hitbox đang gắn vào socket này`]
                : []),
              ...(socketDeleteUsage?.moveVfxCount
                ? [`${socketDeleteUsage.moveVfxCount} VFX đang gắn vào socket này`]
                : []),
            ],
          },
        ]}
        replacementOptions={sockets
          .filter((s) => s.id !== socketDeleteUsage?.socketId)
          .map((s) => ({ id: s.id, label: `${s.name} (${s.boneName})` }))}
        onCancel={() => setSocketDeleteUsage(null)}
        onConfirmReplace={(replacementSocketId) => {
          if (socketDeleteUsage) {
            props.onDeleteSocketWithResolution(socketDeleteUsage.socketId, {
              mode: 'replace',
              replacementSocketId,
            });
          }
          setSocketDeleteUsage(null);
        }}
        onConfirmDetach={() => {
          if (socketDeleteUsage) {
            props.onDeleteSocketWithResolution(socketDeleteUsage.socketId, { mode: 'detach' });
          }
          setSocketDeleteUsage(null);
        }}
      />
    </div>
  );
};
