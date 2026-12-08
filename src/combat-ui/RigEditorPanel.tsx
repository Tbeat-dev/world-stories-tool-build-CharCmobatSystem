import React, { useEffect, useMemo, useState } from 'react';
import { ArrowDownToLine, Eye, GitBranch, Move3D, Rotate3D, RotateCcw, ScanLine, Trash2, Undo2, Redo2, Plus, Check } from 'lucide-react';
import type { StudioEngine } from '../combat/StudioEngine';
import type { RigVisibilityGroup } from '../rigging/RigEditorController';

export interface RigBoneNode {
  name: string;
  parentName: string | null;
  depth: number;
}

interface RigEditorPanelProps {
  engine: StudioEngine | null;
  bones: RigBoneNode[];
  selectedBone: string | null;
  onSelectBone: (name: string | null) => void;
  onStructureChanged: () => void;
}

const GROUPS: Array<{ id: RigVisibilityGroup; label: string }> = [
  { id: 'head', label: 'Đầu' },
  { id: 'torso', label: 'Thân' },
  { id: 'arms', label: 'Tay' },
  { id: 'legs', label: 'Chân' },
  { id: 'accessories', label: 'Phụ kiện' },
];

const isStandardBone = (name: string | null) => Boolean(name && /^(root|hips|spine|chest|neck|head|shoulder_[lr]|upper_arm_[lr]|forearm_[lr]|hand_[lr]|thigh_[lr]|shin_[lr]|foot_[lr])$/.test(name));

export const RigEditorPanel: React.FC<RigEditorPanelProps> = ({
  engine,
  bones,
  selectedBone,
  onSelectBone,
  onStructureChanged,
}) => {
  const [enabled, setEnabled] = useState(false);
  const [transformMode, setTransformMode] = useState<'translate' | 'rotate'>('translate');
  const [mirror, setMirror] = useState(false);
  const [onlySelected, setOnlySelected] = useState(false);
  const [xray, setXray] = useState(false);
  const [displayScale, setDisplayScale] = useState(1);
  const [heatmap, setHeatmap] = useState(false);
  const [meshIsolation, setMeshIsolation] = useState('');
  const [groupVisibility, setGroupVisibility] = useState<Record<RigVisibilityGroup, boolean>>({
    head: true, torso: true, arms: true, legs: true, accessories: true,
  });
  const [renameDraft, setRenameDraft] = useState('');
  const [newBoneName, setNewBoneName] = useState('bone_extra');
  const [newBoneParent, setNewBoneParent] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const meshNames = useMemo(() => engine?.getRigMeshNames() ?? [], [engine, bones.length, enabled]);
  const selectedNode = bones.find((bone) => bone.name === selectedBone) ?? null;
  const distances = selectedBone ? engine?.getRigBoneDistances(selectedBone) : null;

  useEffect(() => {
    engine?.setRigEditorEnabled(enabled);
    if (enabled) {
      const preferred = selectedBone ?? bones.find((bone) => bone.name === 'root')?.name ?? bones[0]?.name ?? null;
      if (preferred) {
        onSelectBone(preferred);
        engine?.selectRigBone(preferred);
      }
    } else {
      onSelectBone(null);
    }
    return () => engine?.setRigEditorEnabled(false);
  }, [engine, enabled]);

  useEffect(() => {
    setRenameDraft(selectedBone ?? '');
    setNewBoneParent((previous) => bones.some((bone) => bone.name === previous) ? previous : selectedBone ?? bones[0]?.name ?? '');
  }, [selectedBone, bones]);

  const run = (action: () => void, success?: string) => {
    try {
      action();
      onStructureChanged();
      setMessage(success ?? null);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Không thực hiện được thao tác.');
    }
  };

  const selectBone = (name: string) => {
    onSelectBone(name);
    engine?.selectRigBone(name);
    if (heatmap) engine?.setRigHeatmapBone(name);
  };

  const toggleHeatmap = (value: boolean) => {
    setHeatmap(value);
    engine?.setRigHeatmapBone(value ? selectedBone : null);
  };

  const dropBone = (event: React.DragEvent<HTMLButtonElement>, parentName: string) => {
    event.preventDefault();
    const boneName = event.dataTransfer.getData('text/rig-bone');
    if (!boneName || boneName === parentName) return;
    run(() => engine?.reparentRigBone(boneName, parentName), `Đã chuyển ${boneName} vào ${parentName}.`);
  };

  const undo = () => run(() => engine?.undoRigEdit());
  const redo = () => run(() => engine?.redoRigEdit());
  const undoState = engine?.getRigUndoState() ?? { undo: 0, redo: 0 };
  const closeEditor = () => {
    setMirror(false); engine?.setRigMirror(false);
    setOnlySelected(false); engine?.setRigOnlySelectedBone(false);
    setXray(false); engine?.setRigXray(false);
    setHeatmap(false); engine?.setRigHeatmapBone(null);
    setMeshIsolation(''); engine?.setRigIsolatedMesh(null);
    setDisplayScale(1); engine?.setRigDisplayScale(1);
    const defaults: Record<RigVisibilityGroup, boolean> = { head: true, torso: true, arms: true, legs: true, accessories: true };
    setGroupVisibility(defaults);
    for (const group of GROUPS) engine?.setRigVisibilityGroup(group.id, true);
    setEnabled(false);
  };

  return (
    <section className="border-t border-slate-800 pt-3 space-y-2.5">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-xs font-semibold text-slate-100">Rig Editor</h3>
          <p className="text-[10px] text-slate-500">Căn bone trực tiếp trong viewport</p>
        </div>
        <button
          type="button"
          onClick={() => enabled ? closeEditor() : setEnabled(true)}
          className={`rounded px-2.5 py-1.5 text-[11px] font-semibold border ${enabled ? 'bg-emerald-500/20 text-emerald-200 border-emerald-400/50' : 'bg-[#181c26] text-slate-300 border-slate-700'}`}
        >
          {enabled ? 'Đang bật' : 'Mở editor'}
        </button>
      </div>

      {enabled && (
        <>
          <div className="flex gap-1">
            <button type="button" onClick={() => { setTransformMode('translate'); engine?.setRigTransformMode('translate'); }} className={`flex-1 rounded border px-2 py-1 text-[10px] ${transformMode === 'translate' ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-200' : 'border-slate-800 bg-[#181c26] text-slate-400'}`}>
              <Move3D className="inline w-3 h-3 mr-1" />Di chuyển
            </button>
            <button type="button" onClick={() => { setTransformMode('rotate'); engine?.setRigTransformMode('rotate'); }} className={`flex-1 rounded border px-2 py-1 text-[10px] ${transformMode === 'rotate' ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-200' : 'border-slate-800 bg-[#181c26] text-slate-400'}`}>
              <Rotate3D className="inline w-3 h-3 mr-1" />Xoay
            </button>
            <button type="button" title="Undo" disabled={undoState.undo === 0} onClick={undo} className="rounded border border-slate-800 px-2 py-1 text-slate-300 disabled:opacity-40"><Undo2 className="w-3 h-3" /></button>
            <button type="button" title="Redo" disabled={undoState.redo === 0} onClick={redo} className="rounded border border-slate-800 px-2 py-1 text-slate-300 disabled:opacity-40"><Redo2 className="w-3 h-3" /></button>
          </div>

          <div className="grid grid-cols-2 gap-1 text-[10px]">
            <label className="flex items-center gap-1 rounded bg-[#181c26] border border-slate-800 p-1.5"><input type="checkbox" checked={mirror} onChange={(event) => { setMirror(event.target.checked); engine?.setRigMirror(event.target.checked); }} />Mirror L/R</label>
            <label className="flex items-center gap-1 rounded bg-[#181c26] border border-slate-800 p-1.5"><input type="checkbox" checked={onlySelected} onChange={(event) => { setOnlySelected(event.target.checked); engine?.setRigOnlySelectedBone(event.target.checked); }} />Chỉ bone này</label>
            <label className="flex items-center gap-1 rounded bg-[#181c26] border border-slate-800 p-1.5"><input type="checkbox" checked={xray} onChange={(event) => { setXray(event.target.checked); engine?.setRigXray(event.target.checked); }} />X-ray</label>
            <label className="flex items-center gap-1 rounded bg-[#181c26] border border-slate-800 p-1.5"><input type="checkbox" checked={heatmap} onChange={(event) => toggleHeatmap(event.target.checked)} />Heatmap weight</label>
          </div>

          <label className="block text-[10px] text-slate-400">
            Cỡ hiển thị xương
            <input type="range" min="0.45" max="2.5" step="0.05" value={displayScale} onChange={(event) => { const value = Number(event.target.value); setDisplayScale(value); engine?.setRigDisplayScale(value); }} className="w-full accent-emerald-500" />
          </label>

          <div className="grid grid-cols-5 gap-1">
            {GROUPS.map((group) => (
              <label key={group.id} title={`Hiện/ẩn ${group.label.toLowerCase()}`} className="flex flex-col items-center gap-0.5 rounded bg-[#181c26] border border-slate-800 py-1 text-[9px] text-slate-400">
                <input type="checkbox" checked={groupVisibility[group.id]} onChange={(event) => {
                  const value = event.target.checked;
                  setGroupVisibility((previous) => ({ ...previous, [group.id]: value }));
                  engine?.setRigVisibilityGroup(group.id, value);
                }} />{group.label}
              </label>
            ))}
          </div>

          <label className="block text-[10px] text-slate-400">Cô lập mesh
            <select value={meshIsolation} onChange={(event) => { setMeshIsolation(event.target.value); engine?.setRigIsolatedMesh(event.target.value || null); }} className="mt-1 w-full bg-[#181c26] border border-slate-700 rounded px-2 py-1.5 text-[10px] text-slate-200">
              <option value="">Tất cả mesh</option>
              {meshNames.map((name, index) => <option key={`${name}-${index}`} value={name}>{name}</option>)}
            </select>
          </label>

          <div className="max-h-40 overflow-y-auto rounded border border-slate-800 bg-[#0d1016] p-1 space-y-0.5">
            {bones.map((bone) => (
              <button
                key={bone.name}
                type="button"
                draggable
                onDragStart={(event) => event.dataTransfer.setData('text/rig-bone', bone.name)}
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => dropBone(event, bone.name)}
                onClick={() => selectBone(bone.name)}
                style={{ paddingLeft: `${6 + bone.depth * 10}px` }}
                className={`w-full rounded px-1.5 py-1 text-left text-[10px] font-mono-tabular truncate ${selectedBone === bone.name ? 'bg-emerald-500/20 text-emerald-200' : 'text-slate-300 hover:bg-slate-800'}`}
              >
                {bone.name}{bone.parentName ? <span className="ml-1 text-[8px] text-slate-600">↳ {bone.parentName}</span> : null}
              </button>
            ))}
          </div>

          {selectedNode && (
            <div className="space-y-1.5 rounded border border-slate-800 bg-[#181c26] p-2">
              <div className="flex items-center justify-between text-[10px]">
                <span className="text-emerald-200">{selectedNode.name}</span>
                {isStandardBone(selectedBone) && <span className="text-amber-300">Bone chuẩn</span>}
              </div>
              <div className="text-[9px] text-slate-500">
                Cha {distances?.parent == null ? '—' : `${distances.parent.toFixed(3)}m`}
                {' · '}Con {distances?.child == null ? '—' : `${distances.child.toFixed(3)}m`}
              </div>
              {((distances?.parent ?? Infinity) < (distances?.threshold ?? 0.001) || (distances?.child ?? Infinity) < (distances?.threshold ?? 0.001)) && <div className="text-[9px] text-red-300">Bone gần trùng vị trí với parent/child.</div>}
              {isStandardBone(selectedBone) && <div className="text-[9px] text-amber-200">Đổi tên/xóa bone chuẩn có thể làm clip cũ không tìm thấy bone.</div>}
              <div className="flex gap-1">
                <input value={renameDraft} onChange={(event) => setRenameDraft(event.target.value)} className="min-w-0 flex-1 rounded border border-slate-700 bg-[#10141b] px-1.5 py-1 text-[10px] text-slate-200" />
                <button type="button" title="Đổi tên" onClick={() => {
                  if (renameDraft === selectedBone) return;
                  if (isStandardBone(selectedBone) && !window.confirm('Đổi tên bone chuẩn có thể ảnh hưởng clip và skill. Tiếp tục?')) return;
                  run(() => engine?.renameRigBone(selectedBone!, renameDraft), 'Đã đổi tên bone.');
                }} className="rounded bg-slate-700 px-1.5 text-slate-100"><Check className="w-3 h-3" /></button>
                <button type="button" title="Đặt bone vào tâm mesh gần nhất" onClick={() => run(() => engine?.snapRigBone(selectedBone!), 'Đã snap bone vào tâm mesh gần nhất.')} className="rounded bg-slate-700 px-1.5 text-slate-100"><ScanLine className="w-3 h-3" /></button>
                <button type="button" title="Khôi phục bone" onClick={() => run(() => engine?.resetRigBone(selectedBone!), 'Đã khôi phục bone theo template.')} className="rounded bg-slate-700 px-1.5 text-slate-100"><RotateCcw className="w-3 h-3" /></button>
                <button type="button" title="Xóa bone phụ" onClick={() => run(() => engine?.deleteRigBone(selectedBone!), 'Đã xóa bone.')} className="rounded bg-red-950 px-1.5 text-red-200"><Trash2 className="w-3 h-3" /></button>
              </div>
              <button type="button" onClick={() => {
                let count = 0;
                run(() => { count = engine?.reskinRigBoneRegion(selectedBone!) ?? 0; });
                engine?.setRigHeatmapBone(heatmap ? selectedBone : null);
                setMessage(`Đã gán lại skin cho ${count} vertex ở vùng bone và xương kề.`);
              }} className="w-full rounded border border-emerald-500/40 bg-emerald-500/10 py-1.5 text-[10px] text-emerald-200">
                <ArrowDownToLine className="inline w-3 h-3 mr-1" />Gán lại skin vùng bone
              </button>
            </div>
          )}

          <div className="flex gap-1">
            <input value={newBoneName} onChange={(event) => setNewBoneName(event.target.value)} placeholder="Tên bone phụ" className="min-w-0 flex-1 rounded border border-slate-700 bg-[#181c26] px-2 py-1.5 text-[10px] text-slate-200" />
            <select value={newBoneParent} onChange={(event) => setNewBoneParent(event.target.value)} className="max-w-28 rounded border border-slate-700 bg-[#181c26] px-1 py-1.5 text-[9px] text-slate-200">
              {bones.map((bone) => <option key={bone.name} value={bone.name}>{bone.name}</option>)}
            </select>
            <button type="button" title="Thêm bone phụ" onClick={() => run(() => {
              const added = engine?.addRigBone(newBoneName, newBoneParent);
              if (added) { setNewBoneName('bone_extra'); selectBone(added); }
            }, 'Đã thêm bone phụ.')} className="rounded bg-emerald-600 px-2 text-slate-950"><Plus className="w-3 h-3" /></button>
          </div>

          <button type="button" onClick={() => run(() => engine?.resetRig(), 'Đã reset toàn rig theo trạng thái ban đầu.')} className="w-full rounded border border-slate-700 bg-[#181c26] py-1.5 text-[10px] text-slate-300">
            <GitBranch className="inline w-3 h-3 mr-1" />Reset toàn rig
          </button>
          {message && <div className="text-[10px] text-amber-200">{message}</div>}
        </>
      )}

      {!enabled && <div className="text-[10px] text-slate-500">Bật để chọn bone trong cây hoặc viewport và chỉnh bằng gizmo.</div>}
      {enabled && <div className="flex items-center gap-1 text-[9px] text-slate-500"><Eye className="w-3 h-3" /> Bone phụ vẫn có thể thêm mà không đổi tên bone chuẩn.</div>}
    </section>
  );
};
