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
- Frame 0 phải có đủ toàn bộ bộ phận (hips, spine, head, arm_l, arm_r, leg_l, leg_r). Các frame sau có thể bỏ qua bộ phận không đổi.
- Tổng số keyframes tối đa 24, lengthFrames từ 12 đến 300 (30 FPS).

VÍ DỤ MẪU:
1) Đứng canh gác thở: ${JSON.stringify(SAMPLE_POSE_SCRIPTS.idle)}
2) Vẫy tay phải chào: ${JSON.stringify(SAMPLE_POSE_SCRIPTS.wave)}
3) Vung kiếm ngang: ${JSON.stringify(SAMPLE_POSE_SCRIPTS.slash)}`;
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

export function validatePoseScript(raw: unknown): ValidationOutcome<PoseScript> {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object') {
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
  } else if (obj.keys.length > AI_HARD_LIMITS.MAX_KEYFRAMES) {
    errors.push(`Số keyframes (${obj.keys.length}) vượt quá giới hạn tối đa ${AI_HARD_LIMITS.MAX_KEYFRAMES}.`);
  }

  if (errors.length > 0) return { valid: false, value: null, errors };

  const lengthFrames = Math.round(obj.lengthFrames!);
  const cleanKeys: PoseScriptKey[] = [];

  for (let i = 0; i < obj.keys!.length; i++) {
    const k = obj.keys![i] as Partial<PoseScriptKey>;
    if (typeof k.frame !== 'number' || !Number.isFinite(k.frame)) {
      errors.push(`Key #${i + 1}: frame không hợp lệ.`);
      continue;
    }
    const frame = Math.round(k.frame);
    if (frame < 0 || frame > lengthFrames) {
      errors.push(`Key #${i + 1}: frame ${frame} nằm ngoài [0, ${lengthFrames}].`);
      continue;
    }

    const cleanHips: PoseScriptHips | undefined = k.hips
      ? {
          height: checkNumberRange(k.hips.height, -0.5, 0.2, `Frame ${frame} hips.height`, errors),
          forward: checkNumberRange(k.hips.forward, -0.3, 0.3, `Frame ${frame} hips.forward`, errors),
          side: checkNumberRange(k.hips.side, -0.3, 0.3, `Frame ${frame} hips.side`, errors),
          yaw: checkNumberRange(k.hips.yaw, -90, 90, `Frame ${frame} hips.yaw`, errors),
          pitch: checkNumberRange(k.hips.pitch, -45, 45, `Frame ${frame} hips.pitch`, errors),
          roll: checkNumberRange(k.hips.roll, -30, 30, `Frame ${frame} hips.roll`, errors),
        }
      : undefined;

    const cleanSpine: PoseScriptSpine | undefined = k.spine
      ? {
          pitch: checkNumberRange(k.spine.pitch, -60, 60, `Frame ${frame} spine.pitch`, errors),
          roll: checkNumberRange(k.spine.roll, -40, 40, `Frame ${frame} spine.roll`, errors),
          yaw: checkNumberRange(k.spine.yaw, -60, 60, `Frame ${frame} spine.yaw`, errors),
        }
      : undefined;

    const cleanHead: PoseScriptSpine | undefined = k.head
      ? {
          pitch: checkNumberRange(k.head.pitch, -45, 45, `Frame ${frame} head.pitch`, errors),
          yaw: checkNumberRange(k.head.yaw, -80, 80, `Frame ${frame} head.yaw`, errors),
          roll: checkNumberRange(k.head.roll, -30, 30, `Frame ${frame} head.roll`, errors),
        }
      : undefined;

    const cleanLimb = (limb: Partial<PoseScriptLimb> | undefined, name: string): PoseScriptLimb | undefined => {
      if (!limb) return undefined;
      return {
        upper: checkDirectionVector(limb.upper, `Frame ${frame} ${name}.upper`, errors),
        lower: checkDirectionVector(limb.lower, `Frame ${frame} ${name}.lower`, errors),
      };
    };

    cleanKeys.push({
      frame,
      ...(cleanHips ? { hips: cleanHips } : {}),
      ...(cleanSpine ? { spine: cleanSpine } : {}),
      ...(cleanHead ? { head: cleanHead } : {}),
      ...(k.arm_l ? { arm_l: cleanLimb(k.arm_l, 'arm_l') } : {}),
      ...(k.arm_r ? { arm_r: cleanLimb(k.arm_r, 'arm_r') } : {}),
      ...(k.leg_l ? { leg_l: cleanLimb(k.leg_l, 'leg_l') } : {}),
      ...(k.leg_r ? { leg_r: cleanLimb(k.leg_r, 'leg_r') } : {}),
    });
  }

  cleanKeys.sort((a, b) => a.frame - b.frame);

  if (cleanKeys.length === 0 || cleanKeys[0].frame !== 0) {
    errors.push('PoseScript bắt buộc phải có keyframe tại frame 0.');
  } else {
    const f0 = cleanKeys[0];
    if (!f0.hips || !f0.arm_l?.upper || !f0.arm_r?.upper || !f0.leg_l?.upper || !f0.leg_r?.upper) {
      errors.push('Frame 0 phải khai báo đầy đủ hips, arm_l, arm_r, leg_l, leg_r.');
    }
  }

  if (errors.length > 0) return { valid: false, value: null, errors };

  return {
    valid: true,
    value: {
      version: 1,
      name: normalizeClipName(obj.name!) || 'AI_Generated_Pose',
      lengthFrames,
      loop: Boolean(obj.loop),
      inPlace: obj.inPlace !== false,
      keys: cleanKeys,
    },
    errors: [],
  };
}
