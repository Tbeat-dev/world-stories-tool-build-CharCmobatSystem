import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  GitBranch,
  Play,
  Plus,
  Sparkles,
  Square,
  Star,
  Trash2,
} from 'lucide-react';
import type { StudioEngine } from '../../combat/StudioEngine';
import type {
  AnimClip,
  AnimatorController,
  AnimatorParam,
  AnimatorParamType,
  AnimatorState,
  Character,
  Transition,
  TransitionConditionOp,
} from '../../store/projectTypes';
import { buildSampleAnimator } from '../../store/projectStore';
import { canAssignClipToCharacter, validateAnimatorController } from '../../store/projectValidation';
import {
  createAnimatorRuntime,
  fireAnimatorTrigger,
  setAnimatorParamValue,
  stepAnimatorRuntime,
  type AnimatorRuntimeState,
} from '../../store/animatorRuntime';

interface AnimatorStagePanelProps {
  engine: StudioEngine | null;
  character: Character;
  clips: AnimClip[];
  animator: AnimatorController;
  onChangeAnimator: (next: AnimatorController) => void;
  onNotify: (msg: string) => void;
}

const NODE_W = 128;
const NODE_H = 44;
const VB_W = 540;
const VB_H = 260;
const SPECIAL_POS: Record<'ENTRY' | 'ANY' | 'EXIT', [number, number]> = {
  ENTRY: [14, 60],
  ANY: [14, 175],
  EXIT: [430, 175],
};

function getNodeCenter(
  id: string,
  states: AnimatorState[]
): { x: number; y: number } {
  if (id === 'ENTRY' || id === 'ANY' || id === 'EXIT') {
    const [x, y] = SPECIAL_POS[id];
    return { x: x + 46, y: y + 17 };
  }
  const st = states.find((s) => s.id === id);
  if (!st) return { x: 200, y: 120 };
  return { x: st.pos[0] + NODE_W / 2, y: st.pos[1] + NODE_H / 2 };
}

/**
 * Unity-style Animator State Machine editor (Stage 3):
 * - Interactive SVG node graph (Entry, Any State, Exit, States, drag-to-move, drag-wire Transitions)
 * - Drag & drop clips from palette/library onto canvas or state
 * - Right/bottom Inspector for State & Transition
 * - Parameters table + Live AnimationMixer.crossFadeTo preview
 */
export const AnimatorStagePanel: React.FC<AnimatorStagePanelProps> = ({
  engine,
  character,
  clips,
  animator,
  onChangeAnimator,
  onNotify,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [selectedStateId, setSelectedStateId] = useState<string | null>(
    animator.defaultStateId || animator.states[0]?.id || null
  );
  const [selectedTransitionId, setSelectedTransitionId] = useState<string | null>(null);
  const [subTab, setSubTab] = useState<'inspector' | 'params' | 'preview'>('inspector');

  // Dragging node or transition wire inside SVG
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [dragNode, setDragNode] = useState<{
    id: string;
    offsetX: number;
    offsetY: number;
  } | null>(null);
  const [wiringFrom, setWiringFrom] = useState<string | null>(null);
  const [wirePointer, setWirePointer] = useState<{ x: number; y: number } | null>(null);

  // Live Preview Runtime
  const [previewActive, setPreviewActive] = useState(false);
  const [runtime, setRuntime] = useState<AnimatorRuntimeState>(() =>
    createAnimatorRuntime(animator, clips)
  );
  const runtimeRef = useRef(runtime);
  runtimeRef.current = runtime;
  const animatorRef = useRef(animator);
  animatorRef.current = animator;
  const clipsRef = useRef(clips);
  clipsRef.current = clips;

  const animatorIssues = useMemo(
    () => validateAnimatorController(animator, clips, character.id),
    [animator, clips, character.id]
  );

  // Start / Stop Live Preview with AnimationMixer + crossFadeTo (never reset on parent re-renders)
  useEffect(() => {
    if (!previewActive || !engine) return;
    const initAnimator = animatorRef.current;
    const initClips = clipsRef.current;
    const initRt = createAnimatorRuntime(initAnimator, initClips);
    setRuntime(initRt);
    runtimeRef.current = initRt;

    const startState = initAnimator.states.find((s) => s.id === initRt.currentStateId);
    const startClip = initClips.find((c) => c.id === startState?.clipId);
    if (startClip && startState) {
      engine.crossFadeToClip(startClip.name, 0.12, startState.loop, startState.speed);
    }

    let last = performance.now();
    let lastUiSync = last;
    let raf = 0;
    const loopTick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
      last = now;
      const stepRes = stepAnimatorRuntime(
        runtimeRef.current,
        animatorRef.current,
        clipsRef.current,
        dt
      );
      runtimeRef.current = stepRes.nextRuntime;
      if (stepRes.transitionFired?.targetClipName) {
        engine.crossFadeToClip(
          stepRes.transitionFired.targetClipName,
          stepRes.transitionFired.fadeDuration,
          stepRes.transitionFired.loop,
          stepRes.transitionFired.speed
        );
        setRuntime(stepRes.nextRuntime);
        lastUiSync = now;
      } else if (now - lastUiSync >= 120) {
        setRuntime(stepRes.nextRuntime);
        lastUiSync = now;
      }
      raf = requestAnimationFrame(loopTick);
    };
    raf = requestAnimationFrame(loopTick);
    return () => cancelAnimationFrame(raf);
  }, [previewActive, engine]);

  const toSvgCoords = (clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg) return { x: 200, y: 120 };
    const rect = svg.getBoundingClientRect();
    return {
      x: Math.max(4, Math.min(VB_W - 4, ((clientX - rect.left) / rect.width) * VB_W)),
      y: Math.max(4, Math.min(VB_H - 4, ((clientY - rect.top) / rect.height) * VB_H)),
    };
  };

  const selectedState = animator.states.find((s) => s.id === selectedStateId) ?? null;
  const selectedTransition =
    animator.transitions.find((t) => t.id === selectedTransitionId) ?? null;

  const createTransition = (from: string, to: string) => {
    if (from === to) return;
    if (from === 'EXIT' || to === 'ENTRY' || to === 'ANY') return;
    const exists = animator.transitions.some((t) => t.from === from && t.to === to);
    if (exists) {
      onNotify('Đã tồn tại Transition giữa 2 nút này.');
      return;
    }
    const newTr: Transition = {
      id: `tr_${Date.now().toString(36)}`,
      from,
      to,
      hasExitTime: from !== 'ENTRY' && from !== 'ANY',
      exitTime: 0.85,
      duration: 0.15,
      conditions: [],
    };
    onChangeAnimator({
      ...animator,
      transitions: [...animator.transitions, newTr],
    });
    setSelectedTransitionId(newTr.id);
    setSelectedStateId(null);
    setSubTab('inspector');
  };

  const addNewState = (clipId: string | null, pos?: [number, number]) => {
    const clip = clipId ? clips.find((c) => c.id === clipId) : clips[0] ?? null;
    const idx = animator.states.length + 1;
    const baseName = clip ? clip.name : `State_${idx}`;
    const newState: AnimatorState = {
      id: `state_${Date.now().toString(36)}`,
      name: baseName,
      clipId: clip?.id ?? null,
      speed: 1,
      loop: clip?.loop ?? true,
      pos: pos ?? [160 + ((idx * 24) % 140), 70 + ((idx * 32) % 140)],
    };
    onChangeAnimator({
      ...animator,
      states: [...animator.states, newState],
      defaultStateId: animator.defaultStateId || newState.id,
    });
    setSelectedStateId(newState.id);
    setSelectedTransitionId(null);
    setSubTab('inspector');
  };

  return (
    <aside
      className={`${
        expanded ? 'w-[560px]' : 'w-[430px]'
      } shrink-0 bg-[#12151c] border-l border-slate-800/90 flex flex-col h-full overflow-hidden transition-[width] duration-150`}
    >
      {/* Header */}
      <div className="p-3 border-b border-slate-800 bg-[#0f1218] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <GitBranch className="w-4 h-4 text-emerald-400 shrink-0" />
          <h2 className="font-display text-sm font-semibold text-slate-100 truncate">
            Animator State Machine
          </h2>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="px-2 py-1 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-700 text-[11px] text-slate-300"
          >
            {expanded ? 'Thu gọn' : 'Mở rộng'}
          </button>
          <button
            type="button"
            onClick={() => {
              const sample = buildSampleAnimator(character.id, clips);
              onChangeAnimator(sample);
              setSelectedStateId(sample.defaultStateId);
              setSelectedTransitionId(null);
              onNotify('Đã tạo Animator mẫu (Idle ⇄ Run, Any → Attack).');
            }}
            className="flex items-center gap-1 px-2 py-1 rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-[11px] font-semibold text-emerald-200"
          >
            <Sparkles className="w-3 h-3" />
            Tạo Animator mẫu
          </button>
        </div>
      </div>

      {/* Draggable Clip Palette + Add State + Live Preview Switch */}
      <div className="px-3 py-2 border-b border-slate-800 bg-[#131720] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1.5 overflow-x-auto py-0.5">
          <button
            type="button"
            onClick={() => addNewState(clips[0]?.id ?? null)}
            className="flex items-center gap-1 px-2 py-1 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-[11px] shrink-0"
          >
            <Plus className="w-3 h-3" />
            State
          </button>
          {clips.slice(0, 6).map((c) => (
            <span
              key={c.id}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData('application/x-bladeforge-clip', c.id);
              }}
              title="Kéo thả clip vào đồ thị để tạo hoặc gán State"
              className="px-2 py-0.5 rounded bg-[#181c26] border border-slate-700 text-[10px] text-slate-300 cursor-grab hover:border-emerald-500/50 whitespace-nowrap"
            >
              {c.name}
            </span>
          ))}
        </div>

        <button
          type="button"
          onClick={() => {
            const next = !previewActive;
            setPreviewActive(next);
            if (next) setSubTab('preview');
          }}
          className={`flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-semibold shrink-0 transition-colors ${
            previewActive
              ? 'bg-red-500 hover:bg-red-400 text-white'
              : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
          }`}
        >
          {previewActive ? <Square className="w-3 h-3" /> : <Play className="w-3 h-3" />}
          {previewActive ? 'Dừng Preview' : 'Preview trực tiếp'}
        </button>
      </div>

      {/* SVG State Machine Graph */}
      <div className="h-[240px] shrink-0 bg-[#0b0d12] select-none overflow-hidden">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${VB_W} ${VB_H}`}
          className="w-full h-full"
          onPointerMove={(e) => {
            const pt = toSvgCoords(e.clientX, e.clientY);
            if (dragNode) {
              const nx = Math.max(8, Math.min(VB_W - NODE_W - 8, pt.x - dragNode.offsetX));
              const ny = Math.max(8, Math.min(VB_H - NODE_H - 8, pt.y - dragNode.offsetY));
              onChangeAnimator({
                ...animator,
                states: animator.states.map((s) =>
                  s.id === dragNode.id ? { ...s, pos: [Math.round(nx), Math.round(ny)] } : s
                ),
              });
            } else if (wiringFrom) {
              setWirePointer(pt);
            }
          }}
          onPointerUp={() => {
            setDragNode(null);
            setWiringFrom(null);
            setWirePointer(null);
          }}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const clipId = e.dataTransfer.getData('application/x-bladeforge-clip');
            if (!clipId) return;
            const clip = clips.find((c) => c.id === clipId);
            if (!clip) return;
            const compat = canAssignClipToCharacter(clip, character);
            if (!compat.ok) {
              onNotify(compat.reason ?? 'Clip không tương thích rig.');
              return;
            }
            const pt = toSvgCoords(e.clientX, e.clientY);
            addNewState(clipId, [Math.round(pt.x - NODE_W / 2), Math.round(pt.y - NODE_H / 2)]);
          }}
        >
          <defs>
            <pattern id="animGrid" width="20" height="20" patternUnits="userSpaceOnUse">
              <path d="M 20 0 L 0 0 0 20" fill="none" stroke="#181e28" strokeWidth="0.7" />
            </pattern>
            <marker
              id="arrowDefault"
              markerWidth="8"
              markerHeight="8"
              refX="7"
              refY="3"
              orient="auto"
            >
              <polygon points="0 0, 8 3, 0 6" fill="#64748b" />
            </marker>
            <marker
              id="arrowSelected"
              markerWidth="8"
              markerHeight="8"
              refX="7"
              refY="3"
              orient="auto"
            >
              <polygon points="0 0, 8 3, 0 6" fill="#10b981" />
            </marker>
          </defs>
          <rect width={VB_W} height={VB_H} fill="url(#animGrid)" />

          {/* Transitions */}
          {animator.transitions.map((tr) => {
            const p1 = getNodeCenter(tr.from, animator.states);
            const p2 = getNodeCenter(tr.to, animator.states);
            const dx = p2.x - p1.x;
            const dy = p2.y - p1.y;
            const len = Math.max(1, Math.hypot(dx, dy));
            const nx = -dy / len;
            const ny = dx / len;
            // Offset bidirectional edges cleanly
            const hasReverse = animator.transitions.some(
              (other) => other.from === tr.to && other.to === tr.from
            );
            const offset = hasReverse ? 10 : 0;
            const sx = p1.x + nx * offset;
            const sy = p1.y + ny * offset;
            const ex = p2.x + nx * offset - (dx / len) * 24;
            const ey = p2.y + ny * offset - (dy / len) * 18;
            const isSel = tr.id === selectedTransitionId;
            return (
              <g
                key={tr.id}
                onClick={(e) => {
                  e.stopPropagation();
                  setSelectedTransitionId(tr.id);
                  setSelectedStateId(null);
                  setSubTab('inspector');
                }}
                className="cursor-pointer"
              >
                <line x1={sx} y1={sy} x2={ex} y2={ey} stroke="transparent" strokeWidth={10} />
                <line
                  x1={sx}
                  y1={sy}
                  x2={ex}
                  y2={ey}
                  stroke={isSel ? '#10b981' : tr.from === 'ANY' ? '#38bdf8' : '#64748b'}
                  strokeWidth={isSel ? 2.4 : 1.7}
                  markerEnd={isSel ? 'url(#arrowSelected)' : 'url(#arrowDefault)'}
                />
              </g>
            );
          })}

          {/* Active Wire Preview */}
          {wiringFrom && wirePointer && (
            <line
              x1={getNodeCenter(wiringFrom, animator.states).x}
              y1={getNodeCenter(wiringFrom, animator.states).y}
              x2={wirePointer.x}
              y2={wirePointer.y}
              stroke="#22d394"
              strokeWidth={2}
              strokeDasharray="4 3"
            />
          )}

          {/* Special Nodes: ENTRY, ANY, EXIT */}
          {(['ENTRY', 'ANY', 'EXIT'] as const).map((specialId) => {
            const [x, y] = SPECIAL_POS[specialId];
            const fill =
              specialId === 'ENTRY'
                ? '#065f46'
                : specialId === 'ANY'
                  ? '#0e7490'
                  : '#7f1d1d';
            const stroke =
              specialId === 'ENTRY'
                ? '#10b981'
                : specialId === 'ANY'
                  ? '#38bdf8'
                  : '#ef4444';
            const label =
              specialId === 'ENTRY' ? 'Entry' : specialId === 'ANY' ? 'Any State' : 'Exit';
            return (
              <g
                key={specialId}
                transform={`translate(${x}, ${y})`}
                onPointerUp={(e) => {
                  if (wiringFrom && specialId === 'EXIT') {
                    e.stopPropagation();
                    createTransition(wiringFrom, 'EXIT');
                    setWiringFrom(null);
                    setWirePointer(null);
                  }
                }}
                className="cursor-pointer"
              >
                <rect width={92} height={34} rx={6} fill={fill} stroke={stroke} strokeWidth={1.5} />
                <text
                  x={46}
                  y={21}
                  textAnchor="middle"
                  fill="#f8fafc"
                  fontSize="11"
                  fontWeight="600"
                >
                  {label}
                </text>
                {specialId !== 'EXIT' && (
                  <circle
                    cx={92}
                    cy={17}
                    r={5}
                    fill="#22d394"
                    stroke="#0b0d12"
                    strokeWidth={1.5}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      setWiringFrom(specialId);
                      setWirePointer(toSvgCoords(e.clientX, e.clientY));
                    }}
                  />
                )}
              </g>
            );
          })}

          {/* State Nodes */}
          {animator.states.map((st) => {
            const isSel = st.id === selectedStateId;
            const isDefault = st.id === animator.defaultStateId;
            const isRunning = previewActive && runtime.currentStateId === st.id;
            const clip = clips.find((c) => c.id === st.clipId);
            const missingClip = !clip;
            return (
              <g
                key={st.id}
                transform={`translate(${st.pos[0]}, ${st.pos[1]})`}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  const pt = toSvgCoords(e.clientX, e.clientY);
                  setDragNode({ id: st.id, offsetX: pt.x - st.pos[0], offsetY: pt.y - st.pos[1] });
                  setSelectedStateId(st.id);
                  setSelectedTransitionId(null);
                  setSubTab('inspector');
                }}
                onPointerUp={(e) => {
                  if (wiringFrom && wiringFrom !== st.id) {
                    e.stopPropagation();
                    createTransition(wiringFrom, st.id);
                    setWiringFrom(null);
                    setWirePointer(null);
                  }
                }}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  const clipId = e.dataTransfer.getData('application/x-bladeforge-clip');
                  if (!clipId) return;
                  const draggedClip = clips.find((c) => c.id === clipId);
                  if (!draggedClip) return;
                  const compat = canAssignClipToCharacter(draggedClip, character);
                  if (!compat.ok) {
                    onNotify(compat.reason ?? 'Clip không tương thích rig.');
                    return;
                  }
                  onChangeAnimator({
                    ...animator,
                    states: animator.states.map((s) =>
                      s.id === st.id ? { ...s, clipId } : s
                    ),
                  });
                  onNotify(`Đã gán clip "${draggedClip.name}" vào State "${st.name}".`);
                }}
                className="cursor-move"
              >
                <rect
                  width={NODE_W}
                  height={NODE_H}
                  rx={6}
                  fill={isRunning ? '#064e3b' : isDefault ? '#292012' : '#181c26'}
                  stroke={
                    isRunning
                      ? '#34d399'
                      : isSel
                        ? '#10b981'
                        : missingClip
                          ? '#ef4444'
                          : isDefault
                            ? '#f59e0b'
                            : '#334155'
                  }
                  strokeWidth={isRunning || isSel ? 2.2 : 1.3}
                />
                <text
                  x={10}
                  y={17}
                  fill="#f1f5f9"
                  fontSize="11"
                  fontWeight="700"
                >
                  {isDefault ? '★ ' : ''}
                  {st.name.slice(0, 14)}
                </text>
                <text
                  x={10}
                  y={33}
                  fill={missingClip ? '#fca5a5' : '#94a3b8'}
                  fontSize="9.5"
                >
                  {clip ? clip.name.slice(0, 17) : 'Chưa có clip'}
                </text>

                {/* Outgoing Transition Wire Handle */}
                <circle
                  cx={NODE_W}
                  cy={NODE_H / 2}
                  r={5.5}
                  fill="#10b981"
                  stroke="#0b0d12"
                  strokeWidth={1.5}
                  className="cursor-crosshair"
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    setWiringFrom(st.id);
                    setWirePointer(toSvgCoords(e.clientX, e.clientY));
                  }}
                />
              </g>
            );
          })}
        </svg>
      </div>
      <div className="shrink-0 px-2.5 py-1 bg-[#0e1116] border-y border-slate-800 text-[10px] text-slate-500 truncate">
        Kéo node để di chuyển · Kéo chấm xanh bên phải node sang node khác để nối Transition
      </div>

      {/* Sub-tabs: Inspector | Parameters | Live Preview */}
      <div className="grid grid-cols-3 border-b border-slate-800 bg-[#0f1218] shrink-0 text-xs font-medium">
        {(
          [
            ['inspector', 'Inspector'],
            ['params', `Parameters (${animator.params.length})`],
            ['preview', 'Preview & Kiểm tra'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setSubTab(id)}
            className={`py-2 border-b-2 transition-colors ${
              subTab === id
                ? 'border-emerald-500 text-emerald-300 bg-[#12151c]'
                : 'border-transparent text-slate-400 hover:text-slate-100'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Sub-tab Body */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {subTab === 'inspector' && (
          <>
            {selectedState && (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-emerald-300">
                    State: {selectedState.name}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        onChangeAnimator({ ...animator, defaultStateId: selectedState.id })
                      }
                      className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] border ${
                        animator.defaultStateId === selectedState.id
                          ? 'bg-amber-500/20 border-amber-500/50 text-amber-200'
                          : 'bg-[#181c26] border-slate-700 text-slate-300'
                      }`}
                    >
                      <Star className="w-3 h-3" />
                      Default
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const remainingStates = animator.states.filter(
                          (s) => s.id !== selectedState.id
                        );
                        onChangeAnimator({
                          ...animator,
                          states: remainingStates,
                          transitions: animator.transitions.filter(
                            (t) => t.from !== selectedState.id && t.to !== selectedState.id
                          ),
                          defaultStateId:
                            animator.defaultStateId === selectedState.id
                              ? remainingStates[0]?.id ?? ''
                              : animator.defaultStateId,
                        });
                        setSelectedStateId(remainingStates[0]?.id ?? null);
                      }}
                      className="p-1.5 rounded bg-red-500/15 hover:bg-red-500/25 border border-red-500/40 text-red-300"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <label className="block space-y-1 text-xs">
                  <span className="text-[11px] text-slate-400">Tên State</span>
                  <input
                    type="text"
                    value={selectedState.name}
                    onChange={(e) =>
                      onChangeAnimator({
                        ...animator,
                        states: animator.states.map((s) =>
                          s.id === selectedState.id ? { ...s, name: e.target.value } : s
                        ),
                      })
                    }
                    className="w-full px-2 py-1 text-xs"
                  />
                </label>

                <label className="block space-y-1 text-xs">
                  <span className="text-[11px] text-slate-400">Animation Clip</span>
                  <select
                    value={selectedState.clipId ?? ''}
                    onChange={(e) => {
                      const cid = e.target.value || null;
                      if (cid) {
                        const targetClip = clips.find((c) => c.id === cid);
                        if (targetClip) {
                          const compat = canAssignClipToCharacter(targetClip, character);
                          if (!compat.ok) {
                            onNotify(compat.reason ?? 'Clip khác rig.');
                            return;
                          }
                        }
                      }
                      onChangeAnimator({
                        ...animator,
                        states: animator.states.map((s) =>
                          s.id === selectedState.id ? { ...s, clipId: cid } : s
                        ),
                      });
                    }}
                    className="w-full px-2 py-1 text-xs"
                  >
                    <option value="">-- Chưa chọn clip --</option>
                    {clips.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.duration.toFixed(2)}s)
                      </option>
                    ))}
                  </select>
                </label>

                <div className="grid grid-cols-2 gap-2 text-xs">
                  <label className="space-y-1">
                    <span className="text-[11px] text-slate-400">Tốc độ (Speed)</span>
                    <input
                      type="number"
                      step={0.1}
                      min={0.1}
                      max={4}
                      value={selectedState.speed}
                      onChange={(e) =>
                        onChangeAnimator({
                          ...animator,
                          states: animator.states.map((s) =>
                            s.id === selectedState.id
                              ? { ...s, speed: Math.max(0.1, Number(e.target.value) || 1) }
                              : s
                          ),
                        })
                      }
                      className="w-full px-2 py-1 text-xs font-mono-tabular"
                    />
                  </label>
                  <label className="flex items-end pb-1.5 gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={selectedState.loop}
                      onChange={(e) =>
                        onChangeAnimator({
                          ...animator,
                          states: animator.states.map((s) =>
                            s.id === selectedState.id ? { ...s, loop: e.target.checked } : s
                          ),
                        })
                      }
                      className="accent-emerald-500"
                    />
                    <span className="text-slate-200">Lặp (Loop)</span>
                  </label>
                </div>

                {/* Quick Add Outgoing Transition */}
                <div className="pt-2 border-t border-slate-800 space-y-1.5">
                  <span className="text-[11px] text-slate-400">Tạo Transition nhanh tới:</span>
                  <div className="flex flex-wrap gap-1">
                    {animator.states
                      .filter((s) => s.id !== selectedState.id)
                      .map((target) => (
                        <button
                          key={target.id}
                          type="button"
                          onClick={() => createTransition(selectedState.id, target.id)}
                          className="flex items-center gap-1 px-2 py-1 rounded bg-[#181c26] hover:bg-slate-800 border border-slate-700 text-[11px] text-slate-200"
                        >
                          <ArrowRight className="w-3 h-3 text-emerald-400" />
                          {target.name}
                        </button>
                      ))}
                  </div>
                </div>
              </div>
            )}

            {selectedTransition && (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-emerald-300">
                    Transition:{' '}
                    {animator.states.find((s) => s.id === selectedTransition.from)?.name ??
                      selectedTransition.from}{' '}
                    →{' '}
                    {animator.states.find((s) => s.id === selectedTransition.to)?.name ??
                      selectedTransition.to}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      onChangeAnimator({
                        ...animator,
                        transitions: animator.transitions.filter(
                          (t) => t.id !== selectedTransition.id
                        ),
                      });
                      setSelectedTransitionId(null);
                    }}
                    className="p-1.5 rounded bg-red-500/15 hover:bg-red-500/25 border border-red-500/40 text-red-300"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="grid grid-cols-3 gap-2 text-xs">
                  <label className="flex items-center gap-1.5 cursor-pointer pt-4">
                    <input
                      type="checkbox"
                      checked={selectedTransition.hasExitTime}
                      onChange={(e) =>
                        onChangeAnimator({
                          ...animator,
                          transitions: animator.transitions.map((t) =>
                            t.id === selectedTransition.id
                              ? { ...t, hasExitTime: e.target.checked }
                              : t
                          ),
                        })
                      }
                      className="accent-emerald-500"
                    />
                    <span>Exit Time</span>
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] text-slate-400">Exit Time (0–1)</span>
                    <input
                      type="number"
                      step={0.05}
                      min={0}
                      max={1}
                      disabled={!selectedTransition.hasExitTime}
                      value={selectedTransition.exitTime}
                      onChange={(e) =>
                        onChangeAnimator({
                          ...animator,
                          transitions: animator.transitions.map((t) =>
                            t.id === selectedTransition.id
                              ? {
                                  ...t,
                                  exitTime: Math.max(0, Math.min(1, Number(e.target.value) || 0)),
                                }
                              : t
                          ),
                        })
                      }
                      className="w-full px-2 py-1 text-xs font-mono-tabular disabled:opacity-40"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] text-slate-400">CrossFade (s)</span>
                    <input
                      type="number"
                      step={0.02}
                      min={0.02}
                      max={2}
                      value={selectedTransition.duration}
                      onChange={(e) =>
                        onChangeAnimator({
                          ...animator,
                          transitions: animator.transitions.map((t) =>
                            t.id === selectedTransition.id
                              ? { ...t, duration: Math.max(0.02, Number(e.target.value) || 0.15) }
                              : t
                          ),
                        })
                      }
                      className="w-full px-2 py-1 text-xs font-mono-tabular"
                    />
                  </label>
                </div>

                {/* Conditions List */}
                <div className="space-y-2 pt-2 border-t border-slate-800">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-slate-300">
                      Điều kiện chuyển ({selectedTransition.conditions.length})
                    </span>
                    <button
                      type="button"
                      disabled={animator.params.length === 0}
                      onClick={() => {
                        const firstP = animator.params[0];
                        if (!firstP) return;
                        onChangeAnimator({
                          ...animator,
                          transitions: animator.transitions.map((t) =>
                            t.id === selectedTransition.id
                              ? {
                                  ...t,
                                  conditions: [
                                    ...t.conditions,
                                    {
                                      paramId: firstP.id,
                                      op: firstP.type === 'float' ? '>' : '==',
                                      value:
                                        firstP.type === 'trigger' || firstP.type === 'bool'
                                          ? true
                                          : 0.1,
                                    },
                                  ],
                                }
                              : t
                          ),
                        });
                      }}
                      className="flex items-center gap-1 px-2 py-1 rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-[11px] text-emerald-200 disabled:opacity-40"
                    >
                      <Plus className="w-3 h-3" />
                      Điều kiện
                    </button>
                  </div>

                  {selectedTransition.conditions.map((cond, idx) => {
                    const param = animator.params.find((p) => p.id === cond.paramId);
                    return (
                      <div key={idx} className="grid grid-cols-12 gap-1 items-center">
                        <select
                          value={cond.paramId}
                          onChange={(e) => {
                            const nextConds = selectedTransition.conditions.map((c, i) =>
                              i === idx ? { ...c, paramId: e.target.value } : c
                            );
                            onChangeAnimator({
                              ...animator,
                              transitions: animator.transitions.map((t) =>
                                t.id === selectedTransition.id ? { ...t, conditions: nextConds } : t
                              ),
                            });
                          }}
                          className="col-span-5 px-1.5 py-1 text-[11px]"
                        >
                          {animator.params.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name} ({p.type})
                            </option>
                          ))}
                        </select>
                        <select
                          value={cond.op}
                          onChange={(e) => {
                            const nextConds = selectedTransition.conditions.map((c, i) =>
                              i === idx ? { ...c, op: e.target.value as TransitionConditionOp } : c
                            );
                            onChangeAnimator({
                              ...animator,
                              transitions: animator.transitions.map((t) =>
                                t.id === selectedTransition.id ? { ...t, conditions: nextConds } : t
                              ),
                            });
                          }}
                          className="col-span-3 px-1 py-1 text-[11px] font-mono-tabular"
                        >
                          <option value="==">==</option>
                          <option value="!=">!=</option>
                          <option value=">">&gt;</option>
                          <option value="<">&lt;</option>
                        </select>
                        {param?.type === 'trigger' || param?.type === 'bool' ? (
                          <select
                            value={String(Boolean(cond.value))}
                            onChange={(e) => {
                              const nextConds = selectedTransition.conditions.map((c, i) =>
                                i === idx ? { ...c, value: e.target.value === 'true' } : c
                              );
                              onChangeAnimator({
                                ...animator,
                                transitions: animator.transitions.map((t) =>
                                  t.id === selectedTransition.id
                                    ? { ...t, conditions: nextConds }
                                    : t
                                ),
                              });
                            }}
                            className="col-span-3 px-1 py-1 text-[11px]"
                          >
                            <option value="true">true</option>
                            <option value="false">false</option>
                          </select>
                        ) : (
                          <input
                            type="number"
                            step={0.1}
                            value={Number(cond.value) || 0}
                            onChange={(e) => {
                              const nextConds = selectedTransition.conditions.map((c, i) =>
                                i === idx ? { ...c, value: Number(e.target.value) || 0 } : c
                              );
                              onChangeAnimator({
                                ...animator,
                                transitions: animator.transitions.map((t) =>
                                  t.id === selectedTransition.id
                                    ? { ...t, conditions: nextConds }
                                    : t
                                ),
                              });
                            }}
                            className="col-span-3 px-1.5 py-1 text-[11px] font-mono-tabular"
                          />
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            const nextConds = selectedTransition.conditions.filter(
                              (_, i) => i !== idx
                            );
                            onChangeAnimator({
                              ...animator,
                              transitions: animator.transitions.map((t) =>
                                t.id === selectedTransition.id ? { ...t, conditions: nextConds } : t
                              ),
                            });
                          }}
                          className="col-span-1 flex justify-center text-red-400 hover:text-red-300"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {!selectedState && !selectedTransition && (
              <div className="p-3 rounded bg-[#161a23] border border-slate-800 text-xs text-slate-400">
                Chọn một State hoặc Transition trên đồ thị để chỉnh sửa thuộc tính.
              </div>
            )}
          </>
        )}

        {subTab === 'params' && (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-200">Tham số Animator</span>
              <button
                type="button"
                onClick={() => {
                  const newParam: AnimatorParam = {
                    id: `param_${Date.now().toString(36)}`,
                    name: `Param_${animator.params.length + 1}`,
                    type: 'bool',
                    default: false,
                  };
                  onChangeAnimator({
                    ...animator,
                    params: [...animator.params, newParam],
                  });
                }}
                className="flex items-center gap-1 px-2 py-1 rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-[11px] font-semibold text-emerald-200"
              >
                <Plus className="w-3 h-3" />
                Thêm tham số
              </button>
            </div>

            {animator.params.map((p) => (
              <div
                key={p.id}
                className="grid grid-cols-12 gap-1.5 items-center p-1.5 rounded bg-[#161a23] border border-slate-800"
              >
                <input
                  type="text"
                  value={p.name}
                  onChange={(e) =>
                    onChangeAnimator({
                      ...animator,
                      params: animator.params.map((x) =>
                        x.id === p.id ? { ...x, name: e.target.value } : x
                      ),
                    })
                  }
                  className="col-span-5 px-1.5 py-1 text-xs"
                />
                <select
                  value={p.type}
                  onChange={(e) => {
                    const nextType = e.target.value as AnimatorParamType;
                    onChangeAnimator({
                      ...animator,
                      params: animator.params.map((x) =>
                        x.id === p.id
                          ? {
                              ...x,
                              type: nextType,
                              default: nextType === 'bool' || nextType === 'trigger' ? false : 0,
                            }
                          : x
                      ),
                    });
                  }}
                  className="col-span-3 px-1 py-1 text-[11px]"
                >
                  <option value="float">float</option>
                  <option value="int">int</option>
                  <option value="bool">bool</option>
                  <option value="trigger">trigger</option>
                </select>
                <div className="col-span-3 text-[11px] text-slate-300 text-center font-mono-tabular">
                  {p.type === 'trigger' ? (
                    <span className="text-slate-500">trigger</span>
                  ) : p.type === 'bool' ? (
                    <input
                      type="checkbox"
                      checked={Boolean(p.default)}
                      onChange={(e) =>
                        onChangeAnimator({
                          ...animator,
                          params: animator.params.map((x) =>
                            x.id === p.id ? { ...x, default: e.target.checked } : x
                          ),
                        })
                      }
                      className="accent-emerald-500"
                    />
                  ) : (
                    <input
                      type="number"
                      step={p.type === 'int' ? 1 : 0.1}
                      value={Number(p.default) || 0}
                      onChange={(e) =>
                        onChangeAnimator({
                          ...animator,
                          params: animator.params.map((x) =>
                            x.id === p.id ? { ...x, default: Number(e.target.value) || 0 } : x
                          ),
                        })
                      }
                      className="w-full px-1 py-0.5 text-[11px] font-mono-tabular"
                    />
                  )}
                </div>
                <button
                  type="button"
                  onClick={() =>
                    onChangeAnimator({
                      ...animator,
                      params: animator.params.filter((x) => x.id !== p.id),
                    })
                  }
                  className="col-span-1 flex justify-center text-red-400 hover:text-red-300"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        )}

        {subTab === 'preview' && (
          <div className="space-y-3">
            <div className="p-2.5 rounded bg-[#161a23] border border-slate-800 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-400">State đang chạy:</span>
                <span className="font-mono-tabular font-semibold text-emerald-300">
                  {previewActive
                    ? animator.states.find((s) => s.id === runtime.currentStateId)?.name ?? '—'
                    : 'Chưa bật Preview'}
                </span>
              </div>

              <div className="space-y-2">
                {animator.params.map((p) => {
                  const val = runtime.paramValues[p.id] ?? p.default;
                  return (
                    <div key={p.id} className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-mono-tabular text-slate-300">
                        {p.name} <span className="text-[10px] text-slate-500">({p.type})</span>
                      </span>
                      {p.type === 'trigger' ? (
                        <button
                          type="button"
                          disabled={!previewActive}
                          onClick={() => {
                            const next = fireAnimatorTrigger(runtimeRef.current, p.id);
                            runtimeRef.current = next;
                            setRuntime(next);
                          }}
                          className="px-2.5 py-1 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 font-semibold text-[11px]"
                        >
                          Kích hoạt {p.name}
                        </button>
                      ) : p.type === 'bool' ? (
                        <input
                          type="checkbox"
                          disabled={!previewActive}
                          checked={Boolean(val)}
                          onChange={(e) => {
                            const next = setAnimatorParamValue(
                              runtimeRef.current,
                              p.id,
                              e.target.checked
                            );
                            runtimeRef.current = next;
                            setRuntime(next);
                          }}
                          className="accent-emerald-500"
                        />
                      ) : (
                        <div className="flex items-center gap-2">
                          <input
                            type="range"
                            disabled={!previewActive}
                            min={0}
                            max={p.type === 'int' ? 10 : 2}
                            step={p.type === 'int' ? 1 : 0.05}
                            value={Number(val) || 0}
                            onChange={(e) => {
                              const next = setAnimatorParamValue(
                                runtimeRef.current,
                                p.id,
                                Number(e.target.value)
                              );
                              runtimeRef.current = next;
                              setRuntime(next);
                            }}
                            className="w-24 accent-emerald-500"
                          />
                          <span className="w-10 text-right font-mono-tabular text-[11px] text-slate-200">
                            {Number(val).toFixed(p.type === 'int' ? 0 : 2)}
                          </span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Validation Issues for Animator */}
            <div className="space-y-1.5">
              <div className="text-xs font-semibold text-slate-300">Kiểm tra Animator</div>
              {animatorIssues.length === 0 ? (
                <div className="flex items-center gap-1.5 p-2 rounded bg-emerald-500/10 border border-emerald-500/40 text-xs text-emerald-200">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Animator hợp lệ, không có State mồ côi hoặc thiếu clip.</span>
                </div>
              ) : (
                animatorIssues.map((issue) => (
                  <div
                    key={issue.id}
                    className={`flex items-start gap-1.5 p-2 rounded border text-[11px] ${
                      issue.severity === 'error'
                        ? 'bg-red-500/10 border-red-500/40 text-red-200'
                        : 'bg-amber-500/10 border-amber-500/40 text-amber-200'
                    }`}
                  >
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>{issue.message}</span>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
};
