import { normalizeClipName } from '../combat/combatMath';
import type { ValidationOutcome } from './AiRequestPipeline';
import {
  AI_HARD_LIMITS,
  type PoseScript,
  type PoseScriptHips,
  type PoseScriptKey,
  type PoseScriptLimb,
  type PoseScriptSpine,
} from './types';

const POSE_SCRIPT_LIMB_SCHEMA = {
  type: 'object',
  properties: {
    upper: { type: 'array', items: { type: 'number' } },
    lower: { type: 'array', items: { type: 'number' } },
  },
};

const POSE_SCRIPT_SPINE_SCHEMA = {
  type: 'object',
  properties: {
    pitch: { type: 'number' },
    roll: { type: 'number' },
    yaw: { type: 'number' },
  },
};

export const POSE_SCRIPT_JSON_SCHEMA = {
  type: 'object',
  properties: {
    version: { type: 'integer' },
    name: { type: 'string' },
    lengthFrames: { type: 'integer' },
    loop: { type: 'boolean' },
    inPlace: { type: 'boolean' },
    keys: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          frame: { type: 'integer' },
          hips: {
            type: 'object',
            properties: {
              height: { type: 'number' },
              forward: { type: 'number' },
              side: { type: 'number' },
              yaw: { type: 'number' },
              pitch: { type: 'number' },
              roll: { type: 'number' },
            },
          },
          spine: POSE_SCRIPT_SPINE_SCHEMA,
          head: POSE_SCRIPT_SPINE_SCHEMA,
          arm_l: POSE_SCRIPT_LIMB_SCHEMA,
          arm_r: POSE_SCRIPT_LIMB_SCHEMA,
          leg_l: POSE_SCRIPT_LIMB_SCHEMA,
          leg_r: POSE_SCRIPT_LIMB_SCHEMA,
        },
        required: ['frame'],
      },
    },
  },
  required: ['version', 'name', 'lengthFrames', 'loop', 'inPlace', 'keys'],
};

/**
 * 3 worked PoseScript examples used both in the LLM system prompt and as golden test fixtures.
 */
export const SAMPLE_POSE_SCRIPTS: Record<'idle' | 'wave' | 'slash', PoseScript> = {
  idle: {
    version: 1,
    name: 'AI_Idle_Guard',
    lengthFrames: 60,
    loop: true,
    inPlace: true,
    keys: [
      {
        frame: 0,
        hips: { height: -0.02, forward: 0, side: 0, yaw: -12, pitch: 4, roll: 0 },
        spine: { pitch: 6, yaw: -8, roll: 0 },
        head: { pitch: -4, yaw: 14, roll: 0 },
        arm_l: { upper: [0.35, -0.85, 0.35], lower: [0.1, -0.25, 0.92] },
        arm_r: { upper: [-0.35, -0.85, 0.3], lower: [-0.1, -0.35, 0.9] },
        leg_l: { upper: [0.15, -0.96, 0.18], lower: [0.1, -0.98, -0.1] },
        leg_r: { upper: [-0.15, -0.96, -0.15], lower: [-0.1, -0.98, -0.22] },
      },
      {
        frame: 30,
        hips: { height: -0.045, pitch: 6 },
        spine: { pitch: 9, yaw: -6 },
        arm_l: { upper: [0.38, -0.82, 0.38], lower: [0.12, -0.2, 0.95] },
        arm_r: { upper: [-0.38, -0.82, 0.34], lower: [-0.12, -0.3, 0.92] },
      },
      {
        frame: 60,
        hips: { height: -0.02, pitch: 4 },
        spine: { pitch: 6, yaw: -8 },
      },
    ],
  },
  wave: {
    version: 1,
    name: 'AI_Wave_Right',
    lengthFrames: 60,
    loop: true,
    inPlace: true,
    keys: [
      {
        frame: 0,
        hips: { height: 0, forward: 0, side: 0, yaw: 0, pitch: 0, roll: 0 },
        spine: { pitch: 2, yaw: 0, roll: 0 },
        head: { pitch: 0, yaw: 6, roll: -4 },
        arm_l: { upper: [0.22, -0.97, 0.04], lower: [0.15, -0.96, 0.18] },
        arm_r: { upper: [-0.82, 0.52, 0.18], lower: [-0.18, 0.95, 0.25] },
        leg_l: { upper: [0.06, -0.99, 0.04], lower: [0.04, -0.99, -0.05] },
        leg_r: { upper: [-0.06, -0.99, 0.04], lower: [-0.04, -0.99, -0.05] },
      },
      {
        frame: 15,
        head: { pitch: -4, yaw: 10, roll: -8 },
        arm_r: { upper: [-0.86, 0.5, 0.15], lower: [-0.55, 0.78, 0.25] },
      },
      {
        frame: 30,
        head: { pitch: -2, yaw: 4, roll: 4 },
        arm_r: { upper: [-0.82, 0.55, 0.18], lower: [0.22, 0.94, 0.22] },
      },
      {
        frame: 45,
        head: { pitch: -4, yaw: 8, roll: -6 },
        arm_r: { upper: [-0.86, 0.5, 0.15], lower: [-0.52, 0.8, 0.25] },
      },
      {
        frame: 60,
        arm_r: { upper: [-0.82, 0.52, 0.18], lower: [-0.18, 0.95, 0.25] },
      },
    ],
  },
  slash: {
    version: 1,
    name: 'AI_Sword_Slash',
    lengthFrames: 45,
    loop: false,
    inPlace: true,
    keys: [
      {
        frame: 0,
        hips: { height: -0.03, yaw: -20, pitch: 5, roll: 0 },
        spine: { pitch: 8, yaw: -18, roll: 0 },
        head: { pitch: 0, yaw: 18, roll: 0 },
        arm_l: { upper: [0.42, -0.82, 0.35], lower: [0.1, -0.35, 0.92] },
        arm_r: { upper: [-0.88, 0.4, -0.25], lower: [-0.6, 0.65, -0.45] },
        leg_l: { upper: [0.16, -0.92, 0.32], lower: [0.12, -0.98, -0.14] },
        leg_r: { upper: [-0.18, -0.92, -0.3], lower: [-0.14, -0.94, -0.32] },
      },
      {
        frame: 12,
        hips: { height: 0.02, yaw: -45, pitch: -6 },
        spine: { pitch: -10, yaw: -35, roll: -10 },
        arm_r: { upper: [-0.85, 0.35, -0.4], lower: [-0.45, 0.72, -0.52] },
      },
      {
        frame: 22,
        hips: { height: -0.08, yaw: 38, pitch: 12 },
        spine: { pitch: 22, yaw: 42, roll: 12 },
        head: { pitch: -8, yaw: -24, roll: 0 },
        arm_l: { upper: [0.6, -0.65, -0.42], lower: [0.55, -0.6, -0.55] },
        arm_r: { upper: [0.55, -0.25, 0.8], lower: [0.65, -0.15, 0.75] },
      },
      {
        frame: 45,
        hips: { height: -0.03, yaw: -10, pitch: 4 },
        spine: { pitch: 6, yaw: -10, roll: 0 },
        arm_r: { upper: [-0.35, -0.85, 0.3], lower: [-0.1, -0.35, 0.9] },
      },
    ],
  },
};

export function buildPoseScriptSystemPrompt(): string {
  return `Bạn là chuyên gia tạo kịch bản Pose 3D cho nhân vật Human.
HỆ TỌA ĐỘ NHÂN VẬT: +Y lên trên, +Z hướng về phía trước, +X hướng sang TRÁI của nhân vật.
Vector hướng là vector đơn vị gần đúng:
- [0, -1, 0]: buông thẳng xuống dưới
- [0, 1, 0]: giơ thẳng lên trên
- [0, 0, 1]: đưa thẳng ra trước mặt
- [1, 0, 0]: dang sang bên TRÁI nhân vật
- [-1, 0, 0]: dang sang bên PHẢI nhân vật

QUY TẮC BẮT BUỘC:
- KHÔNG bao giờ xuất góc xoay xương cục bộ (Euler/Quaternion cho tay/chân); CHỈ xuất vector hướng 3D cho arm_l/arm_r/leg_l/leg_r.
- Phải có keyframe tại frame 0. Ở frame 0, nhóm nào không khai báo sẽ dùng pose trung tính mặc định (hips/spine/head bằng 0, các chi hướng [0, -1, 0]); không cần lặp đủ mọi nhóm.
- Mỗi keyframe chỉ cần khai báo các nhóm thay đổi; nhóm bị bỏ qua sẽ giữ giá trị từ keyframe trước.
- Toàn bộ kịch bản phải có ít nhất một nhóm pose (hips, spine, head hoặc tay/chân).
- Động tác đơn giản chỉ cần 4-8 keyframes; duration 60 frames là thời lượng, không cần tạo 60 keyframes. Dùng số gọn, tối đa 2 chữ số thập phân.
- Tổng số keyframes tối đa 24, lengthFrames từ 12 đến 300 (30 FPS).

VÍ DỤ MẪU:
1) Đứng canh gác thở: ${JSON.stringify(SAMPLE_POSE_SCRIPTS.idle)}
2) Vẫy tay phải chào: ${JSON.stringify(SAMPLE_POSE_SCRIPTS.wave)}
3) Vung kiếm ngang: ${JSON.stringify(SAMPLE_POSE_SCRIPTS.slash)}`;
}

export interface PoseScriptSegmentRange {
  index: number;
  startFrame: number;
  lengthFrames: number;
  keyBudget: number;
}

export function planPoseScriptSegments(
  totalFrames: number,
  maxSegmentFrames = 60
): PoseScriptSegmentRange[] {
  const total = Math.max(12, Math.min(AI_HARD_LIMITS.MAX_FRAMES, Math.round(totalFrames)));
  const segmentCount = Math.ceil(total / Math.max(12, maxSegmentFrames));
  const baseLength = Math.floor(total / segmentCount);
  const extraFrames = total % segmentCount;
  const baseKeyBudget = Math.floor(AI_HARD_LIMITS.MAX_KEYFRAMES / segmentCount);
  const extraKeys = AI_HARD_LIMITS.MAX_KEYFRAMES % segmentCount;
  let startFrame = 0;

  return Array.from({ length: segmentCount }, (_, index) => {
    const lengthFrames = baseLength + (index < extraFrames ? 1 : 0);
    const segment = {
      index,
      startFrame,
      lengthFrames,
      keyBudget: baseKeyBudget + (index < extraKeys ? 1 : 0),
    };
    startFrame += lengthFrames;
    return segment;
  });
}

export function buildCompactPoseScriptSystemPrompt(): string {
  return `Return only one compact JSON PoseScript object, no markdown or explanation.
Use version 1, the exact requested lengthFrames, loop, inPlace true, and at most the stated keyframe budget. Include keyframes at local frame 0 and local frame lengthFrames. Use sparse keys: only hips, spine, head, arm_l, arm_r, leg_l, leg_r groups that change. Preserve the supplied start pose at frame 0 and continue smoothly from it. Use direction vectors [x,y,z] for limb upper/lower, with +Y up, +Z forward, +X character-left. Keep numeric values within ordinary human ranges and round to at most 2 decimals.`;
}

export function buildPoseScriptSegmentUserPrompt(
  actionRequest: string,
  segment: PoseScriptSegmentRange,
  segmentCount: number,
  loop: boolean,
  startPose?: PoseScriptKey
): string {
  const globalEnd = segment.startFrame + segment.lengthFrames;
  const localPose = startPose ? { ...startPose, frame: 0 } : undefined;
  return `${actionRequest}\n\nGenerate segment ${segment.index + 1}/${segmentCount} for global frames ${segment.startFrame}..${globalEnd} (${segment.lengthFrames} local frames at 30 FPS). Return lengthFrames exactly ${segment.lengthFrames}, with local keyframes from 0 through ${segment.lengthFrames}, loop: ${loop}, inPlace: true. Use no more than ${segment.keyBudget} keyframes including the start and end. Keep the keyframes sparse and use the supplied starting pose for continuity.${localPose ? `\nStarting pose at this segment boundary: ${JSON.stringify(localPose)}` : ''}`;
}

const DEFAULT_POSE_KEY: Omit<PoseScriptKey, 'frame'> = {
  hips: { height: 0, forward: 0, side: 0, yaw: 0, pitch: 0, roll: 0 },
  spine: { pitch: 0, roll: 0, yaw: 0 },
  head: { pitch: 0, roll: 0, yaw: 0 },
  arm_l: { upper: [0, -1, 0], lower: [0, -1, 0] },
  arm_r: { upper: [0, -1, 0], lower: [0, -1, 0] },
  leg_l: { upper: [0, -1, 0], lower: [0, -1, 0] },
  leg_r: { upper: [0, -1, 0], lower: [0, -1, 0] },
};

function mergePoseKeys(previous: PoseScriptKey, next: PoseScriptKey): PoseScriptKey {
  const mergeGroup = <T extends object>(a: T | undefined, b: T | undefined) =>
    a || b ? ({ ...(a ?? {}), ...(b ?? {}) } as T) : undefined;
  const hips = mergeGroup(previous.hips, next.hips);
  const spine = mergeGroup(previous.spine, next.spine);
  const head = mergeGroup(previous.head, next.head);
  const arm_l = mergeGroup(previous.arm_l, next.arm_l);
  const arm_r = mergeGroup(previous.arm_r, next.arm_r);
  const leg_l = mergeGroup(previous.leg_l, next.leg_l);
  const leg_r = mergeGroup(previous.leg_r, next.leg_r);
  return {
    frame: next.frame,
    ...(hips ? { hips } : {}),
    ...(spine ? { spine } : {}),
    ...(head ? { head } : {}),
    ...(arm_l ? { arm_l } : {}),
    ...(arm_r ? { arm_r } : {}),
    ...(leg_l ? { leg_l } : {}),
    ...(leg_r ? { leg_r } : {}),
  };
}

export function getPoseScriptEndPose(script: PoseScript): PoseScriptKey {
  let state = { frame: script.lengthFrames, ...structuredClone(DEFAULT_POSE_KEY) } as PoseScriptKey;
  for (const key of [...script.keys].sort((a, b) => a.frame - b.frame)) {
    state = mergePoseKeys(state, { ...key, frame: script.lengthFrames });
  }
  return state;
}

function limitSegmentKeys(keys: PoseScriptKey[], budget: number): PoseScriptKey[] {
  if (keys.length <= budget) return keys;
  const selected = new Set<number>([0, keys.length - 1]);
  for (let i = 1; i < budget - 1; i++) {
    selected.add(Math.round((i * (keys.length - 1)) / (budget - 1)));
  }
  return [...selected].sort((a, b) => a - b).map((index) => keys[index]);
}

export function stitchPoseScriptSegments(
  segments: Array<{ startFrame: number; script: PoseScript }>,
  totalFrames: number,
  loop: boolean
): PoseScript {
  const plan = planPoseScriptSegments(totalFrames);
  const stitchedByFrame = new Map<number, PoseScriptKey>();

  for (let index = 0; index < segments.length; index++) {
    const { startFrame, script } = segments[index];
    const segmentRange = plan[index];
    if (!segmentRange || segmentRange.startFrame !== startFrame) {
      throw new Error('Các đoạn PoseScript không liền mạch theo thứ tự frame.');
    }
    const localKeys = [...script.keys].sort((a, b) => a.frame - b.frame);
    const endPose = getPoseScriptEndPose(script);
    const withEnd = localKeys.some((key) => key.frame === script.lengthFrames)
      ? localKeys.map((key) =>
          key.frame === script.lengthFrames ? mergePoseKeys(key, endPose) : key
        )
      : [...localKeys, endPose].sort((a, b) => a.frame - b.frame);
    const limited = limitSegmentKeys(withEnd, segmentRange.keyBudget);

    for (const key of limited) {
      const globalKey = { ...key, frame: startFrame + key.frame };
      const existing = stitchedByFrame.get(globalKey.frame);
      stitchedByFrame.set(
        globalKey.frame,
        existing ? mergePoseKeys(existing, globalKey) : globalKey
      );
    }
  }

  const keys = [...stitchedByFrame.values()].sort((a, b) => a.frame - b.frame);
  return {
    version: 1,
    name: segments[0]?.script.name ?? 'AI_Generated_Pose',
    lengthFrames: Math.round(totalFrames),
    loop,
    inPlace: true,
    keys: limitSegmentKeys(keys, AI_HARD_LIMITS.MAX_KEYFRAMES),
  };
}

function checkNumberRange(
  val: unknown,
  min: number,
  max: number,
  label: string,
  errors: string[]
): number | undefined {
  if (val === undefined) return undefined;
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    errors.push(`${label} không phải số hợp lệ.`);
    return undefined;
  }
  if (val < min || val > max) {
    errors.push(`${label} (${val}) nằm ngoài khoảng cho phép [${min}, ${max}].`);
    return undefined;
  }
  return val;
}

function checkDirectionVector(
  vec: unknown,
  label: string,
  errors: string[]
): [number, number, number] | undefined {
  if (vec === undefined) return undefined;
  if (!Array.isArray(vec) || vec.length !== 3) {
    errors.push(`${label} phải là mảng [x, y, z] gồm 3 số.`);
    return undefined;
  }
  const [x, y, z] = vec;
  if (![x, y, z].every((n) => typeof n === 'number' && Number.isFinite(n))) {
    errors.push(`${label} chứa NaN hoặc giá trị không phải số.`);
    return undefined;
  }
  const len = Math.hypot(x, y, z);
  if (len < 1e-4) {
    errors.push(`${label} là vector 0 (độ dài = 0), không thể xác định hướng.`);
    return undefined;
  }
  return [x / len, y / len, z / len];
}

export function validatePoseScript(
  raw: unknown,
  options: { dropInvalidTracks?: boolean } = {}
): ValidationOutcome<PoseScript> {
  const errors: string[] = [];
  const dropInvalidTracks = Boolean(options.dropInvalidTracks);
  const isRecord = (value: unknown): value is Record<string, unknown> =>
    Boolean(value && typeof value === 'object' && !Array.isArray(value));
  if (!isRecord(raw)) {
    return { valid: false, value: null, errors: ['PoseScript phải là đối tượng JSON.'] };
  }

  const obj = raw as Partial<PoseScript>;
  if (obj.version !== 1) errors.push('PoseScript.version phải bằng 1.');
  if (!obj.name || typeof obj.name !== 'string') errors.push('PoseScript thiếu tên clip (name).');
  if (
    typeof obj.lengthFrames !== 'number' ||
    !Number.isFinite(obj.lengthFrames) ||
    obj.lengthFrames < 12 ||
    obj.lengthFrames > 300
  ) {
    errors.push('lengthFrames phải là số trong khoảng 12..300.');
  }
  if (!Array.isArray(obj.keys) || obj.keys.length === 0) {
    errors.push('PoseScript.keys không được rỗng.');
  }
  if (errors.length > 0) return { valid: false, value: null, errors };

  const lengthFrames = Math.round(obj.lengthFrames!);
  const cleanKeys: PoseScriptKey[] = [];
  const cleanTrack = <T>(
    rawTrack: unknown,
    frame: number,
    name: string,
    parse: (track: Record<string, unknown>, trackErrors: string[]) => T | undefined
  ): T | undefined => {
    if (rawTrack === undefined) return undefined;
    const trackErrors: string[] = [];
    const value = isRecord(rawTrack)
      ? parse(rawTrack, trackErrors)
      : (trackErrors.push(`Frame ${frame} ${name} phải là đối tượng.`), undefined);
    if (trackErrors.length > 0) {
      if (!dropInvalidTracks) errors.push(...trackErrors);
      return undefined;
    }
    return value;
  };
  const cleanNumericGroup = (
    rawTrack: unknown,
    frame: number,
    name: string,
    ranges: Record<string, [number, number]>
  ): Record<string, number> | undefined =>
    cleanTrack(rawTrack, frame, name, (track, trackErrors) => {
      const values: Record<string, number> = {};
      for (const [field, [min, max]] of Object.entries(ranges)) {
        const value = checkNumberRange(track[field], min, max, `Frame ${frame} ${name}.${field}`, trackErrors);
        if (value !== undefined) values[field] = value;
      }
      return Object.keys(values).length > 0 ? values : undefined;
    });

  for (let i = 0; i < obj.keys!.length; i++) {
    const rawKey = obj.keys![i];
    if (!isRecord(rawKey)) {
      if (!dropInvalidTracks) errors.push(`Key #${i + 1} phải là đối tượng.`);
      continue;
    }
    const k = rawKey as Partial<PoseScriptKey>;
    if (typeof k.frame !== 'number' || !Number.isFinite(k.frame)) {
      if (!dropInvalidTracks) errors.push(`Key #${i + 1}: frame không hợp lệ.`);
      continue;
    }
    const frame = Math.round(k.frame);
    if (frame < 0 || frame > lengthFrames) {
      if (!dropInvalidTracks) errors.push(`Key #${i + 1}: frame ${frame} nằm ngoài [0, ${lengthFrames}].`);
      continue;
    }

    const cleanHips = cleanNumericGroup(k.hips, frame, 'hips', {
      height: [-0.5, 0.2], forward: [-0.3, 0.3], side: [-0.3, 0.3],
      yaw: [-90, 90], pitch: [-45, 45], roll: [-30, 30],
    }) as PoseScriptHips | undefined;
    const cleanSpine = cleanNumericGroup(k.spine, frame, 'spine', {
      pitch: [-60, 60], roll: [-40, 40], yaw: [-60, 60],
    }) as PoseScriptSpine | undefined;
    const cleanHead = cleanNumericGroup(k.head, frame, 'head', {
      pitch: [-45, 45], yaw: [-80, 80], roll: [-30, 30],
    }) as PoseScriptSpine | undefined;
    const cleanLimb = (rawLimb: unknown, name: string): PoseScriptLimb | undefined =>
      cleanTrack(rawLimb, frame, name, (limb, trackErrors) => {
        const upper = checkDirectionVector(limb.upper, `Frame ${frame} ${name}.upper`, trackErrors);
        const lower = checkDirectionVector(limb.lower, `Frame ${frame} ${name}.lower`, trackErrors);
        return upper || lower ? { ...(upper ? { upper } : {}), ...(lower ? { lower } : {}) } : undefined;
      });

    const arm_l = cleanLimb(k.arm_l, 'arm_l');
    const arm_r = cleanLimb(k.arm_r, 'arm_r');
    const leg_l = cleanLimb(k.leg_l, 'leg_l');
    const leg_r = cleanLimb(k.leg_r, 'leg_r');
    cleanKeys.push({
      frame,
      ...(cleanHips ? { hips: cleanHips } : {}),
      ...(cleanSpine ? { spine: cleanSpine } : {}),
      ...(cleanHead ? { head: cleanHead } : {}),
      ...(arm_l ? { arm_l } : {}),
      ...(arm_r ? { arm_r } : {}),
      ...(leg_l ? { leg_l } : {}),
      ...(leg_r ? { leg_r } : {}),
    });
  }

  cleanKeys.sort((a, b) => a.frame - b.frame);
  const deduplicatedKeys = cleanKeys.reduce<PoseScriptKey[]>((keys, key) => {
    const previous = keys[keys.length - 1];
    if (previous?.frame === key.frame) keys[keys.length - 1] = mergePoseKeys(previous, key);
    else keys.push(key);
    return keys;
  }, []);
  if (deduplicatedKeys.length === 0) {
    errors.push('PoseScript.keys không có keyframe hợp lệ.');
  } else if (deduplicatedKeys[0].frame !== 0) {
    if (dropInvalidTracks) deduplicatedKeys.unshift({ ...deduplicatedKeys[0], frame: 0 });
    else errors.push('PoseScript bắt buộc phải có keyframe tại frame 0.');
  }
  const hasPoseData = deduplicatedKeys.some((key) =>
    Boolean(key.hips || key.spine || key.head || key.arm_l || key.arm_r || key.leg_l || key.leg_r)
  );
  if (!hasPoseData) errors.push('PoseScript phải có ít nhất một nhóm dữ liệu pose.');
  if (deduplicatedKeys.length > AI_HARD_LIMITS.MAX_KEYFRAMES && !dropInvalidTracks) {
    errors.push(`Số keyframes (${deduplicatedKeys.length}) vượt quá giới hạn tối đa ${AI_HARD_LIMITS.MAX_KEYFRAMES}.`);
  }
  if (errors.length > 0) return { valid: false, value: null, errors };

  const boundedKeys = dropInvalidTracks
    ? limitSegmentKeys(deduplicatedKeys, AI_HARD_LIMITS.MAX_KEYFRAMES)
    : deduplicatedKeys;
  return {
    valid: true,
    value: {
      version: 1,
      name: normalizeClipName(obj.name!) || 'AI_Generated_Pose',
      lengthFrames,
      loop: Boolean(obj.loop),
      inPlace: obj.inPlace !== false,
      keys: boundedKeys,
    },
    errors: [],
  };
}
