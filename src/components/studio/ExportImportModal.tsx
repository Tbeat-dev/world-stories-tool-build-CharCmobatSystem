import React from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { InspectorPanel } from '../../combat-ui/InspectorPanel';
import type { BoneNamingMode, PropWeaponId, SocketDef, ValidationResult } from '../../combat/types';
import type { Character } from '../../store/projectTypes';

interface ExportImportModalProps {
  open: boolean;
  onClose: () => void;
  modelRigValid: boolean;
  rigGrade?: Character['rigGrade'];
  equippedProp: PropWeaponId;
  hasPropWarning: boolean;
  socketWarning: string | null;
  sockets: SocketDef[];
  boneNames: string[];
  availableClips: { name: string; duration: number }[];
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
  onExportProjectV2?: () => void;
  onImportProjectV2?: (file: File) => void;
}

/**
 * Top-bar Export/Import drawer hosting GLB + .combat.json + V2 package workflows
 * so Export/Import does not occupy a pipeline step.
 */
export const ExportImportModal: React.FC<ExportImportModalProps> = (props) => {
  const [allowFailOverride, setAllowFailOverride] = React.useState(false);

  if (!props.open) return null;

  const isGradeFail = props.rigGrade === 'Fail';
  const exportBlocked = !props.modelRigValid || (isGradeFail && !allowFailOverride);

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-end">
      <div className="h-full w-[380px] max-w-[95vw] bg-[#12151c] border-l border-slate-700/90 flex flex-col overflow-hidden shadow-2xl">
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between bg-[#0f1218]">
          <span className="font-display text-sm font-semibold text-slate-100">
            Xuất / Nhập Gói Nhân Vật
          </span>
          <button
            type="button"
            onClick={props.onClose}
            className="p-1 text-slate-400 hover:text-white"
            title="Đóng"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {(!props.modelRigValid || isGradeFail) && (
          <div className="px-4 py-2.5 border-b border-red-500/40 bg-red-500/10 space-y-1.5 text-xs text-red-200">
            <div className="flex items-center gap-1.5 font-semibold text-red-300">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>
                {isGradeFail
                  ? 'Rig đang ở Hạng Fail (Quality Doctor phát hiện lỗi nghiêm trọng).'
                  : 'Nhân vật chưa có rig hợp lệ (trạng thái raw).'}
              </span>
            </div>
            {isGradeFail ? (
              <label className="flex items-start gap-2 text-[11px] text-red-100 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allowFailOverride}
                  onChange={(e) => setAllowFailOverride(e.target.checked)}
                  className="mt-0.5 accent-red-500"
                />
                <span>Tôi hiểu rig đang Fail và vẫn muốn xuất</span>
              </label>
            ) : (
              <p className="text-[11px] text-red-200/90">
                Hoàn tất Auto-Rig ở Bước 1 trước khi xuất rig.
              </p>
            )}
          </div>
        )}

        {(props.onExportProjectV2 || props.onImportProjectV2) && (
          <div className="px-4 py-2.5 border-b border-slate-800 bg-[#151922] space-y-2">
            <div className="text-[11px] font-semibold text-emerald-300">
              Gói Pipeline Đầy Đủ (schemaVersion 2)
            </div>
            <div className="grid grid-cols-2 gap-2">
              {props.onExportProjectV2 && (
                <button
                  type="button"
                  onClick={props.onExportProjectV2}
                  className="py-1.5 px-2.5 rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/50 text-xs font-semibold text-emerald-200"
                >
                  Xuất .combat.json (v2)
                </button>
              )}
              {props.onImportProjectV2 && (
                <label className="flex items-center justify-center py-1.5 px-2.5 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-700 text-xs text-slate-200 cursor-pointer">
                  Nhập .combat.json (v2)
                  <input
                    type="file"
                    accept=".json"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) props.onImportProjectV2?.(f);
                      e.target.value = '';
                    }}
                  />
                </label>
              )}
            </div>
          </div>
        )}

        <div className="flex-1 min-h-0 overflow-hidden [&>aside]:!w-full [&>aside]:!border-l-0">
          <InspectorPanel
            activeTab="export"
            modelRigValid={props.modelRigValid}
            exportBlocked={exportBlocked}
            equippedProp={props.equippedProp}
            hasPropWarning={props.hasPropWarning}
            socketWarning={props.socketWarning}
            sockets={props.sockets}
            selectedSocketName={null}
            gizmoMode="translate"
            boneNames={props.boneNames}
            showSkeleton={false}
            showSocketGizmos={true}
            onEquipProp={() => {}}
            onSelectSocket={() => {}}
            onSetGizmoMode={() => {}}
            onRebindSocketBone={() => {}}
            onUpdateSocketTransform={() => {}}
            onToggleSkeleton={() => {}}
            onToggleSocketGizmos={() => {}}
            moves={[]}
            selectedMoveId=""
            availableClips={props.availableClips}
            onSelectMove={() => {}}
            onAddMove={() => {}}
            onDeleteMove={() => {}}
            onUpdateMove={() => {}}
            onAddHitbox={() => {}}
            onUpdateHitbox={() => {}}
            onDeleteHitbox={() => {}}
            vfxPresets={[]}
            vfxBindings={[]}
            selectedPresetId=""
            selectedBindingId={null}
            currentTime={0}
            onSelectPreset={() => {}}
            onUpdatePreset={() => {}}
            onTestFirePreset={() => {}}
            onSelectBinding={() => {}}
            onAddBinding={() => {}}
            onUpdateBinding={() => {}}
            onDuplicateBinding={() => {}}
            onDeleteBinding={() => {}}
            characterName={props.characterName}
            boneNaming={props.boneNaming}
            skeletonOnly={props.skeletonOnly}
            includeMirroredMoves={props.includeMirroredMoves}
            selectedExportClips={props.selectedExportClips}
            exportFormat={props.exportFormat}
            exportValidation={props.exportValidation}
            importReport={props.importReport}
            embedSnippet={props.embedSnippet}
            onSetCharacterName={props.onSetCharacterName}
            onSetBoneNaming={props.onSetBoneNaming}
            onSetSkeletonOnly={props.onSetSkeletonOnly}
            onSetIncludeMirroredMoves={props.onSetIncludeMirroredMoves}
            onToggleExportClip={props.onToggleExportClip}
            onSetExportFormat={props.onSetExportFormat}
            onExportGlb={props.onExportGlb}
            onExportCombatJson={props.onExportCombatJson}
            onExportStandaloneVfxJs={props.onExportStandaloneVfxJs}
            onImportCombatJson={props.onImportCombatJson}
            onImportGlb={props.onImportGlb}
          />
        </div>
      </div>
    </div>
  );
};
