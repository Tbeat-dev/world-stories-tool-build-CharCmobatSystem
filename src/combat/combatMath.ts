import type {
  BoneNamingMode,
  CombatFile,
  CombatInputType,
  CombatMoveDef,
  SocketDef,
  ValidationIssue,
  ValidationResult,
  VfxBinding,
} from './types';

export interface Vec3Tuple {
  x: number;
  y: number;
  z: number;
}

/**
 * Normalize animation clip name exactly like the Mesh2Motion exporter:
 * collapses whitespace sequences into single underscores and trims edges.
 */
export function normalizeClipName(name: string): string {
  return name.trim().replace(/\s+/g, '_');
}

/**
 * Compute mirrored clip name.
 */
export function getMirroredClipName(name: string): string {
  const norm = normalizeClipName(name);
  return norm.endsWith('_mirror') ? norm : `${norm}_mirror`;
}

/**
 * Check if a clip retains root motion (ends with RM or _RM).
 */
export function isRootMotionClip(clipName: string): boolean {
  const norm = normalizeClipName(clipName);
  return norm.endsWith('RM');
}

/**
 * Map internal/Mesh2Motion/Rigify bone names to Mixamo standard bone names.
 */
const MIXAMO_BONE_MAP: Record<string, string> = {
  root: 'mixamorigHips',
  hips: 'mixamorigHips',
  pelvis: 'mixamorigHips',
  spine: 'mixamorigSpine',
  spine_01: 'mixamorigSpine1',
  chest: 'mixamorigSpine2',
  spine_02: 'mixamorigSpine2',
  neck: 'mixamorigNeck',
  head: 'mixamorigHead',
  shoulder_l: 'mixamorigLeftShoulder',
  upper_arm_l: 'mixamorigLeftArm',
  forearm_l: 'mixamorigLeftForeArm',
  hand_l: 'mixamorigLeftHand',
  shoulder_r: 'mixamorigRightShoulder',
  upper_arm_r: 'mixamorigRightArm',
  forearm_r: 'mixamorigRightForeArm',
  hand_r: 'mixamorigRightHand',
  thigh_l: 'mixamorigLeftUpLeg',
  shin_l: 'mixamorigLeftLeg',
  foot_l: 'mixamorigLeftFoot',
  thigh_r: 'mixamorigRightUpLeg',
  shin_r: 'mixamorigRightLeg',
  foot_r: 'mixamorigRightFoot',
};

export function mapBoneNameForExport(boneName: string, mode: BoneNamingMode): string {
  if (mode === 'default') return boneName;
  const key = boneName.toLowerCase().replace(/^def-/, '').replace(/\./g, '_');
  if (MIXAMO_BONE_MAP[key]) return MIXAMO_BONE_MAP[key];
  if (boneName.startsWith('mixamorig')) return boneName;
  return boneName;
}

/**
 * Swap _l / _r socket names when generating mirrored combat moves.
 */
export function swapSocketSide(socketName: string): string {
  if (socketName.endsWith('_r')) return `${socketName.slice(0, -2)}_l`;
  if (socketName.endsWith('_l')) return `${socketName.slice(0, -2)}_r`;
  return socketName;
}

/**
 * Generate mirrored move definitions for selected *_mirror clips.
 */
export function generateMirroredMove(
  sourceMove: CombatMoveDef,
  mirroredClipName: string
): CombatMoveDef {
  return {
    ...sourceMove,
    id: `${sourceMove.id}_mirror`,
    name: `${sourceMove.name} (Mirror)`,
    animationName: normalizeClipName(mirroredClipName),
    mirrorOf: sourceMove.id,
    nextComboMoveId: sourceMove.nextComboMoveId
      ? `${sourceMove.nextComboMoveId}_mirror`
      : null,
    hitboxes: sourceMove.hitboxes.map((hb) => ({
      ...hb,
      id: `${hb.id}_mirror`,
      socket: swapSocketSide(hb.socket),
      bone: swapSocketSide(hb.bone),
      boneExport: swapSocketSide(hb.boneExport),
      offset: [-hb.offset[0], hb.offset[1], hb.offset[2]],
    })),
  };
}

/**
 * Clamp hitbox / move times safely to clip duration.
 */
export function clampTime(t: number, min: number, max: number): number {
  if (!Number.isFinite(t)) return min;
  return Math.max(min, Math.min(max, t));
}

/**
 * Compute number of swept substeps between previous and current hitbox position:
 * N = clamp(ceil(distanceMoved / (radius * 0.5)), 1, 8)
 */
export function computeSubstepCount(distanceMoved: number, radius: number): number {
  const safeRadius = Math.max(0.02, radius);
  const raw = Math.ceil(distanceMoved / (safeRadius * 0.5));
  return Math.max(1, Math.min(8, Number.isFinite(raw) ? raw : 1));
}

/**
 * Closest point on segment [a, b] to point p.
 */
export function closestPointOnSegment(
  p: Vec3Tuple,
  a: Vec3Tuple,
  b: Vec3Tuple
): Vec3Tuple {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const abz = b.z - a.z;
  const lenSq = abx * abx + aby * aby + abz * abz;
  if (lenSq <= 1e-10) return { x: a.x, y: a.y, z: a.z };
  const apx = p.x - a.x;
  const apy = p.y - a.y;
  const apz = p.z - a.z;
  const t = Math.max(0, Math.min(1, (apx * abx + apy * aby + apz * abz) / lenSq));
  return {
    x: a.x + abx * t,
    y: a.y + aby * t,
    z: a.z + abz * t,
  };
}

/**
 * Closest points between two 3D line segments [p1, q1] and [p2, q2].
 * Used for capsule-vs-capsule & swept sphere-vs-capsule hit detection.
 */
export function closestPointsBetweenSegments(
  p1: Vec3Tuple,
  q1: Vec3Tuple,
  p2: Vec3Tuple,
  q2: Vec3Tuple
): { c1: Vec3Tuple; c2: Vec3Tuple; distSq: number } {
  const d1x = q1.x - p1.x;
  const d1y = q1.y - p1.y;
  const d1z = q1.z - p1.z;
  const d2x = q2.x - p2.x;
  const d2y = q2.y - p2.y;
  const d2z = q2.z - p2.z;
  const rx = p1.x - p2.x;
  const ry = p1.y - p2.y;
  const rz = p1.z - p2.z;

  const a = d1x * d1x + d1y * d1y + d1z * d1z;
  const e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;

  let s = 0;
  let t = 0;
  const EPS = 1e-8;

  if (a <= EPS && e <= EPS) {
    return { c1: { ...p1 }, c2: { ...p2 }, distSq: rx * rx + ry * ry + rz * rz };
  }
  if (a <= EPS) {
    t = Math.max(0, Math.min(1, f / e));
  } else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= EPS) {
      s = Math.max(0, Math.min(1, -c / a));
    } else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
      const denom = a * e - b * b;
      if (denom !== 0) {
        s = Math.max(0, Math.min(1, (b * f - c * e) / denom));
      } else {
        s = 0;
      }
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = Math.max(0, Math.min(1, -c / a));
      } else if (t > 1) {
        t = 1;
        s = Math.max(0, Math.min(1, (b - c) / a));
      }
    }
  }

  const c1 = { x: p1.x + d1x * s, y: p1.y + d1y * s, z: p1.z + d1z * s };
  const c2 = { x: p2.x + d2x * t, y: p2.y + d2y * t, z: p2.z + d2z * t };
  const dx = c1.x - c2.x;
  const dy = c1.y - c2.y;
  const dz = c1.z - c2.z;

  return { c1, c2, distSq: dx * dx + dy * dy + dz * dz };
}

export interface SweptHitQuery {
  prevStart: Vec3Tuple;
  prevEnd: Vec3Tuple;
  currStart: Vec3Tuple;
  currEnd: Vec3Tuple;
  hitRadius: number;
  hurtStart: Vec3Tuple;
  hurtEnd: Vec3Tuple;
  hurtRadius: number;
}

export interface SweptHitResult {
  hit: boolean;
  substeps: number;
  contactPoint: Vec3Tuple | null;
}

/**
 * Swept capsule/sphere hit test with N substeps to prevent fast-swing tunneling.
 */
export function testSweptCapsuleHit(query: SweptHitQuery): SweptHitResult {
  const midPrevX = (query.prevStart.x + query.prevEnd.x) * 0.5;
  const midPrevY = (query.prevStart.y + query.prevEnd.y) * 0.5;
  const midPrevZ = (query.prevStart.z + query.prevEnd.z) * 0.5;
  const midCurrX = (query.currStart.x + query.currEnd.x) * 0.5;
  const midCurrY = (query.currStart.y + query.currEnd.y) * 0.5;
  const midCurrZ = (query.currStart.z + query.currEnd.z) * 0.5;

  const dx = midCurrX - midPrevX;
  const dy = midCurrY - midPrevY;
  const dz = midCurrZ - midPrevZ;
  const distanceMoved = Math.sqrt(dx * dx + dy * dy + dz * dz);
  const substeps = computeSubstepCount(distanceMoved, query.hitRadius);
  const combinedRadius = query.hitRadius + query.hurtRadius;
  const combinedRadiusSq = combinedRadius * combinedRadius;

  for (let i = 1; i <= substeps; i++) {
    const alpha = i / substeps;
    const sA: Vec3Tuple = {
      x: query.prevStart.x + (query.currStart.x - query.prevStart.x) * alpha,
      y: query.prevStart.y + (query.currStart.y - query.prevStart.y) * alpha,
      z: query.prevStart.z + (query.currStart.z - query.prevStart.z) * alpha,
    };
    const sB: Vec3Tuple = {
      x: query.prevEnd.x + (query.currEnd.x - query.prevEnd.x) * alpha,
      y: query.prevEnd.y + (query.currEnd.y - query.prevEnd.y) * alpha,
      z: query.prevEnd.z + (query.currEnd.z - query.prevEnd.z) * alpha,
    };

    const { c1, c2, distSq } = closestPointsBetweenSegments(
      sA,
      sB,
      query.hurtStart,
      query.hurtEnd
    );

    if (distSq <= combinedRadiusSq) {
      return {
        hit: true,
        substeps,
        contactPoint: {
          x: (c1.x + c2.x) * 0.5,
          y: (c1.y + c2.y) * 0.5,
          z: (c1.z + c2.z) * 0.5,
        },
      };
    }
  }

  return { hit: false, substeps, contactPoint: null };
}

/**
 * Determine which timeline events should fire between prevTime and currTime.
 * Handles loop wrap (currTime < prevTime) by firing (prevTime, duration] then [0, currTime].
 */
export function collectCrossedEvents<T extends { time: number }>(
  events: T[],
  prevTime: number,
  currTime: number,
  duration: number
): T[] {
  if (events.length === 0 || duration <= 0) return [];
  const fired: T[] = [];

  if (currTime >= prevTime) {
    for (const ev of events) {
      if (ev.time > prevTime && ev.time <= currTime) {
        fired.push(ev);
      }
    }
  } else {
    // Loop wrap: (prevTime, duration] then [0, currTime]
    for (const ev of events) {
      if (ev.time > prevTime && ev.time <= duration) {
        fired.push(ev);
      }
    }
    for (const ev of events) {
      if (ev.time >= 0 && ev.time <= currTime) {
        fired.push(ev);
      }
    }
  }

  return fired;
}

/**
 * Pure combo transition resolver with 200ms buffered input support.
 */
export interface ComboBufferState {
  input: CombatInputType | null;
  bufferedAtMs: number;
}

export function resolveComboTransition(
  currentMove: CombatMoveDef,
  currentTime: number,
  clipDuration: number,
  buffer: ComboBufferState,
  nowMs: number,
  allMoves: CombatMoveDef[],
  bufferWindowMs = 200
): CombatMoveDef | null {
  if (!buffer.input) return null;
  if (nowMs - buffer.bufferedAtMs > bufferWindowMs) return null;

  // Dash can cancel anytime after cancelStart
  if (buffer.input === 'dash' && currentTime >= currentMove.cancelStart) {
    return allMoves.find((m) => m.input === 'dash') ?? null;
  }

  // Attack combo chain during [cancelStart, duration]
  if (
    currentTime >= currentMove.cancelStart &&
    currentTime <= clipDuration + 0.05 &&
    currentMove.nextComboMoveId &&
    buffer.input === currentMove.input
  ) {
    return allMoves.find((m) => m.id === currentMove.nextComboMoveId) ?? null;
  }

  return null;
}

/**
 * Validate an imported or exported CombatFile with strict Vietnamese messages.
 * Never half-applies on failure.
 */
export function validateCombatFile(
  raw: unknown,
  clipDurations: Record<string, number>,
  availableSockets: string[]
): ValidationResult {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  if (!raw || typeof raw !== 'object') {
    return {
      valid: false,
      errors: [
        {
          severity: 'error',
          code: 'INVALID_JSON_ROOT',
          message: 'Tệp .combat.json không hợp lệ: gốc dữ liệu phải là một đối tượng JSON.',
        },
      ],
      warnings: [],
    };
  }

  const file = raw as Partial<CombatFile>;

  if (typeof file.version !== 'number') {
    errors.push({
      severity: 'error',
      code: 'MISSING_VERSION',
      message: 'Thiếu trường "version" trong tệp combat.',
    });
  } else if (file.version > 1) {
    errors.push({
      severity: 'error',
      code: 'UNSUPPORTED_FUTURE_VERSION',
      message: `Phiên bản tệp (v${file.version}) mới hơn phiên bản hỗ trợ (v1). Vui lòng nâng cấp công cụ.`,
    });
  } else if (file.version < 1) {
    warnings.push({
      severity: 'warning',
      code: 'MIGRATED_OLD_VERSION',
      message: `Đã tự động nâng cấp dữ liệu từ v${file.version} lên v1.`,
    });
  }

  if (!Array.isArray(file.sockets)) {
    errors.push({
      severity: 'error',
      code: 'MISSING_SOCKETS',
      message: 'Thiếu danh sách sockets hợp lệ.',
    });
  }

  if (!Array.isArray(file.moves)) {
    errors.push({
      severity: 'error',
      code: 'MISSING_MOVES',
      message: 'Thiếu danh sách đòn đánh (moves).',
    });
  }

  if (!Array.isArray(file.vfxPresets)) {
    errors.push({
      severity: 'error',
      code: 'MISSING_VFX_PRESETS',
      message: 'Thiếu danh sách VFX presets.',
    });
  }

  if (!Array.isArray(file.vfxBindings)) {
    errors.push({
      severity: 'error',
      code: 'MISSING_VFX_BINDINGS',
      message: 'Thiếu danh sách gắn kết VFX (vfxBindings).',
    });
  }

  if (errors.length > 0) {
    return { valid: false, errors, warnings };
  }

  const sockets = file.sockets as SocketDef[];
  const moves = file.moves as CombatMoveDef[];
  const presets = file.vfxPresets!;
  const bindings = file.vfxBindings as VfxBinding[];

  // Unique IDs check
  const moveIds = new Set<string>();
  const socketNames = new Set(sockets.map((s) => s.name));
  const presetIds = new Set<string>();
  const bindingIds = new Set<string>();
  const hitboxIds = new Set<string>();

  for (const s of sockets) {
    if (!availableSockets.includes(s.name)) {
      warnings.push({
        severity: 'warning',
        code: 'UNRESOLVED_SOCKET',
        message: `Socket "${s.name}" chưa khớp trên rig hiện tại (bone: "${s.bone}"). Hãy gán lại xương trong tab Sockets.`,
      });
    }
  }

  for (const p of presets) {
    if (!p.id || presetIds.has(p.id)) {
      errors.push({
        severity: 'error',
        code: 'DUPLICATE_PRESET_ID',
        message: `ID của VFX preset bị trùng hoặc rỗng: "${p.id}".`,
      });
    }
    presetIds.add(p.id);
  }

  for (const m of moves) {
    if (!m.id || moveIds.has(m.id)) {
      errors.push({
        severity: 'error',
        code: 'DUPLICATE_MOVE_ID',
        message: `ID đòn đánh bị trùng hoặc rỗng: "${m.id}".`,
      });
    }
    moveIds.add(m.id);

    const normClip = normalizeClipName(m.animationName);
    if (normClip !== m.animationName) {
      errors.push({
        severity: 'error',
        code: 'UNNORMALIZED_CLIP_NAME',
        message: `Đòn "${m.name}": animationName "${m.animationName}" chứa khoảng trắng (phải chuẩn hoá thành "${normClip}").`,
      });
    }

    const duration = clipDurations[normClip];
    if (duration === undefined) {
      errors.push({
        severity: 'error',
        code: 'MISSING_ANIMATION_CLIP',
        message: `Đòn "${m.name}": animation clip "${m.animationName}" không tồn tại trong danh sách clip hiện tại.`,
      });
    } else {
      if (m.startupEnd < 0 || m.activeEnd < m.startupEnd || m.cancelStart < 0 || m.activeEnd > duration + 1e-4) {
        errors.push({
          severity: 'error',
          code: 'INVALID_MOVE_TIMINGS',
          message: `Đòn "${m.name}": mốc thời gian startup/active/cancel vượt quá thời lượng clip (${duration.toFixed(2)}s) hoặc không hợp lệ.`,
        });
      }

      for (const hb of m.hitboxes) {
        if (!hb.id || hitboxIds.has(hb.id)) {
          errors.push({
            severity: 'error',
            code: 'DUPLICATE_HITBOX_ID',
            message: `Hitbox trong đòn "${m.name}" bị trùng hoặc thiếu ID: "${hb.id}".`,
          });
        }
        hitboxIds.add(hb.id);

        if (!(0 <= hb.startTime && hb.startTime < hb.endTime && hb.endTime <= duration + 1e-4)) {
          errors.push({
            severity: 'error',
            code: 'INVALID_HITBOX_TIME',
            message: `Hitbox "${hb.id}" (${m.name}): khoảng thời gian [${hb.startTime.toFixed(2)}s, ${hb.endTime.toFixed(2)}s] không nằm trong [0, ${duration.toFixed(2)}s].`,
          });
        }

        if (hb.radius <= 0 || hb.length <= 0) {
          errors.push({
            severity: 'error',
            code: 'INVALID_HITBOX_SIZE',
            message: `Hitbox "${hb.id}" (${m.name}): radius (${hb.radius}) và length (${hb.length}) phải lớn hơn 0.`,
          });
        }

        if (!socketNames.has(hb.socket) && !availableSockets.includes(hb.socket)) {
          warnings.push({
            severity: 'warning',
            code: 'HITBOX_SOCKET_UNRESOLVED',
            message: `Hitbox "${hb.id}" tham chiếu socket "${hb.socket}" chưa có trên rig hiện tại.`,
          });
        }
      }
    }
  }

  // Combo graph validation
  for (const m of moves) {
    if (m.nextComboMoveId !== null) {
      if (!moveIds.has(m.nextComboMoveId)) {
        errors.push({
          severity: 'error',
          code: 'BROKEN_COMBO_LINK',
          message: `Đòn "${m.name}": nextComboMoveId "${m.nextComboMoveId}" không tồn tại.`,
        });
      } else if (m.nextComboMoveId === m.id) {
        errors.push({
          severity: 'error',
          code: 'SELF_COMBO_LOOP',
          message: `Đòn "${m.name}": nextComboMoveId không được tự trỏ về chính nó.`,
        });
      }
    }
  }

  // Detect combo cycles (A -> B -> A)
  for (const m of moves) {
    const visited = new Set<string>([m.id]);
    let cursor = m.nextComboMoveId;
    while (cursor) {
      if (visited.has(cursor)) {
        errors.push({
          severity: 'error',
          code: 'COMBO_CYCLE',
          message: `Phát hiện vòng lặp combo vô hạn đi qua đòn "${m.name}".`,
        });
        break;
      }
      visited.add(cursor);
      const next = moves.find((x) => x.id === cursor);
      cursor = next?.nextComboMoveId ?? null;
    }
  }

  // VFX bindings validation
  for (const b of bindings) {
    if (!b.id || bindingIds.has(b.id)) {
      errors.push({
        severity: 'error',
        code: 'DUPLICATE_BINDING_ID',
        message: `VFX binding bị trùng hoặc thiếu ID: "${b.id}".`,
      });
    }
    bindingIds.add(b.id);

    if (!presetIds.has(b.presetId)) {
      errors.push({
        severity: 'error',
        code: 'MISSING_VFX_PRESET_REF',
        message: `VFX binding "${b.id}" tham chiếu presetId "${b.presetId}" không tồn tại.`,
      });
    }
    if (!moveIds.has(b.moveId)) {
      errors.push({
        severity: 'error',
        code: 'MISSING_VFX_MOVE_REF',
        message: `VFX binding "${b.id}" tham chiếu moveId "${b.moveId}" không tồn tại.`,
      });
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}
