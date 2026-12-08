import type { AnimSkill, AnimSkillPoseKey } from './types';

const pose = (frame: number, groups: Omit<AnimSkillPoseKey, 'frame'> = {}): AnimSkillPoseKey => ({
  frame,
  ...groups,
});

const neutralArms = {
  arm_l: { upper: [0, -1, 0] as [number, number, number], lower: [0, -1, 0] as [number, number, number] },
  arm_r: { upper: [0, -1, 0] as [number, number, number], lower: [0, -1, 0] as [number, number, number] },
};

const makePoses = (...keys: AnimSkillPoseKey[]): AnimSkill['source'] => ({ type: 'poses', keys });

function clipSkill(
  id: string,
  name: string,
  aliases: string[],
  category: AnimSkill['category'],
  clipId: string,
  duration: number,
  loop: boolean,
  bodyMask: AnimSkill['bodyMask'] = 'full'
): AnimSkill {
  return {
    id,
    name,
    aliases,
    category,
    skeleton: 'humanoid',
    duration,
    loop,
    bodyMask,
    source: { type: 'clip', clipId },
    blendIn: 0.12,
    blendOut: 0.12,
    rootMotion: false,
  };
}

function poseSkill(
  id: string,
  name: string,
  aliases: string[],
  category: AnimSkill['category'],
  duration: number,
  loop: boolean,
  bodyMask: AnimSkill['bodyMask'],
  keys: AnimSkillPoseKey[]
): AnimSkill {
  return {
    id,
    name,
    aliases,
    category,
    skeleton: 'humanoid',
    duration,
    loop,
    bodyMask,
    source: makePoses(...keys),
    blendIn: 0.12,
    blendOut: 0.12,
    rootMotion: false,
  };
}

/**
 * Initial reusable catalog. Clip IDs refer only to clips authored in RigBuilder;
 * missing movements use the app's semantic PoseScript bone groups.
 */
export const STARTER_SKILLS: AnimSkill[] = [
  poseSkill(
    'locomotion.walk',
    'Đi bộ',
    ['đi bộ', 'bước đi', 'walk', 'walking'],
    'locomotion',
    1.2,
    true,
    'full',
    [
      pose(0, { leg_l: { upper: [0, -0.55, 0.84], lower: [0, -0.94, 0.34] }, leg_r: { upper: [0, -0.97, 0.24], lower: [0, -1, 0] } }),
      pose(9, { leg_l: { upper: [0, -0.97, 0.24], lower: [0, -1, 0] }, leg_r: { upper: [0, -0.55, 0.84], lower: [0, -0.94, 0.34] } }),
      pose(18, { leg_l: { upper: [0, -0.55, 0.84], lower: [0, -0.94, 0.34] }, leg_r: { upper: [0, -0.97, 0.24], lower: [0, -1, 0] } }),
      pose(27, { leg_l: { upper: [0, -0.97, 0.24], lower: [0, -1, 0] }, leg_r: { upper: [0, -0.55, 0.84], lower: [0, -0.94, 0.34] } }),
      pose(36, { leg_l: { upper: [0, -0.55, 0.84], lower: [0, -0.94, 0.34] }, leg_r: { upper: [0, -0.97, 0.24], lower: [0, -1, 0] } }),
    ]
  ),
  clipSkill('locomotion.run', 'Chạy', ['chạy', 'run', 'running', 'sprint'], 'locomotion', 'Run', 0.64, true, 'full'),
  poseSkill(
    'locomotion.sneak',
    'Đi rón rén',
    ['đi rón rén', 'đi lén', 'sneak', 'sneaking', 'stealth walk'],
    'locomotion',
    1.6,
    true,
    'full',
    [
      pose(0, { hips: { height: -0.12, pitch: 8 }, spine: { pitch: -6 }, leg_l: { upper: [0, -0.7, 0.72], lower: [0, -0.96, 0.28] }, leg_r: { upper: [0, -0.98, 0.18], lower: [0, -1, 0] }, ...neutralArms }),
      pose(12, { hips: { height: -0.12, pitch: 8 }, spine: { pitch: -6 }, leg_l: { upper: [0, -0.98, 0.18], lower: [0, -1, 0] }, leg_r: { upper: [0, -0.7, 0.72], lower: [0, -0.96, 0.28] }, ...neutralArms }),
      pose(24, { hips: { height: -0.12, pitch: 8 }, spine: { pitch: -6 }, leg_l: { upper: [0, -0.7, 0.72], lower: [0, -0.96, 0.28] }, leg_r: { upper: [0, -0.98, 0.18], lower: [0, -1, 0] }, ...neutralArms }),
      pose(36, { hips: { height: -0.12, pitch: 8 }, spine: { pitch: -6 }, leg_l: { upper: [0, -0.98, 0.18], lower: [0, -1, 0] }, leg_r: { upper: [0, -0.7, 0.72], lower: [0, -0.96, 0.28] }, ...neutralArms }),
      pose(48, { hips: { height: -0.12, pitch: 8 }, spine: { pitch: -6 }, leg_l: { upper: [0, -0.7, 0.72], lower: [0, -0.96, 0.28] }, leg_r: { upper: [0, -0.98, 0.18], lower: [0, -1, 0] }, ...neutralArms }),
    ]
  ),
  poseSkill(
    'locomotion.turn_left',
    'Quay trái',
    ['quay trái', 'rẽ trái', 'turn left', 'turn_left'],
    'locomotion',
    0.5,
    false,
    'full',
    [pose(0, { hips: { yaw: 0 } }), pose(15, { hips: { yaw: -45 } }), pose(30, { hips: { yaw: -90 } })]
  ),
  poseSkill(
    'locomotion.turn_right',
    'Quay phải',
    ['quay phải', 'rẽ phải', 'turn right', 'turn_right'],
    'locomotion',
    0.5,
    false,
    'full',
    [pose(0, { hips: { yaw: 0 } }), pose(15, { hips: { yaw: 45 } }), pose(30, { hips: { yaw: 90 } })]
  ),
  poseSkill(
    'locomotion.stop',
    'Dừng lại',
    ['dừng lại', 'dừng', 'stop', 'come to a stop'],
    'locomotion',
    0.4,
    false,
    'full',
    [pose(0, { hips: { forward: 0.08, pitch: 8 } }), pose(6, { hips: { forward: -0.04, pitch: -3 } }), pose(12, { hips: { forward: 0, pitch: 0 } })]
  ),
  clipSkill('idle.idle_breath', 'Thở nghỉ', ['đứng thở', 'thở nhẹ', 'idle', 'idle breath', 'breathing idle'], 'idle', 'Idle', 2, true),
  poseSkill(
    'idle.idle_look_around',
    'Đứng nhìn quanh',
    ['nhìn quanh', 'đảo mắt nhìn', 'look around', 'idle look around'],
    'idle',
    2.4,
    true,
    'upper',
    [pose(0, { head: { yaw: 0, pitch: 0 } }), pose(18, { head: { yaw: -28, pitch: -4 } }), pose(36, { head: { yaw: 26, pitch: 2 } }), pose(54, { head: { yaw: 0, pitch: 0 } }), pose(72, { head: { yaw: 0, pitch: 0 } })]
  ),
  poseSkill(
    'gesture.wave_right',
    'Vẫy tay phải',
    ['vẫy tay', 'vẫy tay phải', 'chào', 'wave', 'wave right', 'hello'],
    'gesture',
    1.2,
    false,
    'arm_r',
    [
      pose(0, { arm_r: { upper: [0, -1, 0], lower: [0, -1, 0] } }),
      pose(8, { arm_r: { upper: [0.38, 0.58, 0.72], lower: [0, 0.35, 0.94] } }),
      pose(16, { arm_r: { upper: [0.28, 0.62, 0.73], lower: [-0.2, 0.45, 0.87] } }),
      pose(24, { arm_r: { upper: [0.4, 0.58, 0.7], lower: [0.2, 0.42, 0.88] } }),
      pose(32, { arm_r: { upper: [0.38, 0.58, 0.72], lower: [0, 0.35, 0.94] } }),
      pose(36, { arm_r: { upper: [0, -1, 0], lower: [0, -1, 0] } }),
    ]
  ),
  poseSkill(
    'gesture.point_forward',
    'Chỉ về phía trước',
    ['chỉ về phía trước', 'chỉ tay', 'point forward', 'point'],
    'gesture',
    0.8,
    false,
    'arm_r',
    [pose(0, { arm_r: { upper: [0, -1, 0], lower: [0, -1, 0] } }), pose(8, { arm_r: { upper: [0.05, 0.3, 0.95], lower: [0, 0.05, 1] } }), pose(18, { arm_r: { upper: [0.05, 0.3, 0.95], lower: [0, 0.05, 1] } }), pose(24, { arm_r: { upper: [0, -1, 0], lower: [0, -1, 0] } })]
  ),
  poseSkill('gesture.nod', 'Gật đầu', ['gật đầu', 'gật', 'nod', 'head nod'], 'gesture', 0.6, false, 'upper', [pose(0, { head: { pitch: 0 } }), pose(6, { head: { pitch: 18 } }), pose(12, { head: { pitch: -4 } }), pose(18, { head: { pitch: 0 } })]),
  poseSkill('gesture.shake_head', 'Lắc đầu', ['lắc đầu', 'không đồng ý', 'shake head', 'no'], 'gesture', 0.8, false, 'upper', [pose(0, { head: { yaw: 0 } }), pose(6, { head: { yaw: -22 } }), pose(12, { head: { yaw: 22 } }), pose(18, { head: { yaw: -12 } }), pose(24, { head: { yaw: 0 } })]),
  poseSkill('gesture.salute', 'Chào kiểu quân đội', ['chào kiểu quân đội', 'chào nghiêm', 'salute', 'military salute'], 'gesture', 0.8, false, 'arm_r', [pose(0, { arm_r: { upper: [0, -1, 0], lower: [0, -1, 0] } }), pose(8, { arm_r: { upper: [0.35, 0.78, 0.52], lower: [0.25, 0.9, 0.3] } }), pose(18, { arm_r: { upper: [0.35, 0.78, 0.52], lower: [0.25, 0.9, 0.3] } }), pose(24, { arm_r: { upper: [0, -1, 0], lower: [0, -1, 0] } })]),
  poseSkill('gesture.shrug', 'Nhún vai', ['nhún vai', 'không biết', 'shrug'], 'gesture', 0.9, false, 'upper', [pose(0, { spine: { roll: 0 }, ...neutralArms }), pose(8, { spine: { roll: 0 }, arm_l: { upper: [-0.65, 0.45, 0.35], lower: [-0.45, 0.5, 0.6] }, arm_r: { upper: [0.65, 0.45, 0.35], lower: [0.45, 0.5, 0.6] } }), pose(18, { spine: { roll: 0 }, arm_l: { upper: [-0.65, 0.45, 0.35], lower: [-0.45, 0.5, 0.6] }, arm_r: { upper: [0.65, 0.45, 0.35], lower: [0.45, 0.5, 0.6] } }), pose(27, { ...neutralArms })]),
  clipSkill('combat.slash_horizontal', 'Chém ngang', ['chém ngang', 'vung kiếm ngang', 'slash horizontal', 'horizontal slash'], 'combat', 'Slash_Light_1', 0.75, false),
  clipSkill('combat.slash_down', 'Chém bổ xuống', ['chém bổ xuống', 'đánh bổ', 'overhead slash', 'downward slash'], 'combat', 'Heavy_Cleave', 1.05, false),
  clipSkill('combat.slash_diagonal_up', 'Chém chéo hất lên', ['chém chéo hất lên', 'chém hất lên', 'upward diagonal slash'], 'combat', 'Slash_Light_2', 0.72, false),
  poseSkill('combat.thrust', 'Đâm thẳng', ['đâm thẳng', 'đâm tới', 'thrust', 'stab forward'], 'combat', 0.7, false, 'upper', [pose(0, { ...neutralArms }), pose(6, { arm_r: { upper: [0, 0.05, 1], lower: [0, 0, 1] }, spine: { pitch: -8 } }), pose(12, { arm_r: { upper: [0, 0.05, 1], lower: [0, 0, 1] }, spine: { pitch: -8 } }), pose(21, { ...neutralArms, spine: { pitch: 0 } })]),
  poseSkill('combat.block', 'Đỡ đòn', ['đỡ đòn', 'phòng thủ', 'block', 'guard'], 'combat', 0.65, false, 'upper', [pose(0, { ...neutralArms }), pose(6, { arm_l: { upper: [-0.4, 0.35, 0.85], lower: [0, 0.25, 0.96] }, arm_r: { upper: [0.4, 0.35, 0.85], lower: [0, 0.25, 0.96] } }), pose(15, { arm_l: { upper: [-0.4, 0.35, 0.85], lower: [0, 0.25, 0.96] }, arm_r: { upper: [0.4, 0.35, 0.85], lower: [0, 0.25, 0.96] } }), pose(20, { ...neutralArms })]),
  poseSkill('combat.dodge_left', 'Né sang trái', ['né trái', 'né sang trái', 'dodge left', 'dodge_left'], 'combat', 0.6, false, 'full', [pose(0, { hips: { side: 0 } }), pose(6, { hips: { side: -0.24, height: 0.04 }, spine: { roll: -12 }, arm_l: { upper: [-0.4, -0.3, 0.86] } }), pose(13, { hips: { side: -0.24, height: 0.04 }, spine: { roll: -12 }, arm_l: { upper: [-0.4, -0.3, 0.86] } }), pose(18, { hips: { side: 0 }, spine: { roll: 0 } })]),
  poseSkill('reaction.hit_react', 'Phản ứng khi trúng đòn', ['trúng đòn', 'bị đánh', 'hit react', 'hit reaction'], 'reaction', 0.55, false, 'full', [pose(0), pose(5, { hips: { forward: -0.12 }, spine: { pitch: -16 }, ...neutralArms }), pose(12, { hips: { forward: -0.08 }, spine: { pitch: -10 }, arm_l: { upper: [-0.6, 0.2, 0.75] }, arm_r: { upper: [0.6, 0.2, 0.75] } }), pose(17, { ...neutralArms })]),
  poseSkill('reaction.stagger', 'Loạng choạng', ['loạng choạng', 'mất thăng bằng', 'stagger'], 'reaction', 1, false, 'full', [pose(0, { hips: { side: 0 } }), pose(8, { hips: { side: -0.12, yaw: -12 }, spine: { roll: 12 }, arm_l: { upper: [-0.5, 0.2, 0.8] } }), pose(18, { hips: { side: 0.12, yaw: 10 }, spine: { roll: -10 }, arm_r: { upper: [0.5, 0.2, 0.8] } }), pose(30, { hips: { side: 0 }, spine: { roll: 0 } })]),
  poseSkill('reaction.fall_down', 'Ngã xuống', ['ngã xuống', 'té ngã', 'fall down', 'fall'], 'reaction', 1.1, false, 'full', [pose(0), pose(8, { hips: { height: -0.12, pitch: 20 }, spine: { pitch: 18 }, arm_l: { upper: [-0.7, 0.2, 0.65] }, arm_r: { upper: [0.7, 0.2, 0.65] } }), pose(20, { hips: { height: -0.36, pitch: 48 }, spine: { pitch: 36 }, leg_l: { upper: [0, -0.5, 0.86], lower: [0, -0.45, 0.89] }, leg_r: { upper: [0, -0.5, 0.86], lower: [0, -0.45, 0.89] } }), pose(33, { hips: { height: -0.36, pitch: 48 }, spine: { pitch: 36 } })]),
  poseSkill('emote.cheer', 'Ăn mừng', ['ăn mừng', 'vui mừng', 'cheer', 'celebrate'], 'emote', 1.2, false, 'upper', [pose(0, { ...neutralArms }), pose(8, { arm_l: { upper: [-0.4, 0.78, 0.48], lower: [-0.25, 0.85, 0.46] }, arm_r: { upper: [0.4, 0.78, 0.48], lower: [0.25, 0.85, 0.46] }, spine: { pitch: -5 } }), pose(24, { arm_l: { upper: [-0.4, 0.78, 0.48], lower: [-0.25, 0.85, 0.46] }, arm_r: { upper: [0.4, 0.78, 0.48], lower: [0.25, 0.85, 0.46] }, spine: { pitch: -5 } }), pose(36, { ...neutralArms, spine: { pitch: 0 } })]),
  poseSkill('emote.bow', 'Cúi chào', ['cúi chào', 'cúi người chào', 'bow', 'bow greeting'], 'emote', 1, false, 'upper', [pose(0, { hips: { pitch: 0 }, spine: { pitch: 0 }, head: { pitch: 0 } }), pose(10, { hips: { pitch: 8 }, spine: { pitch: 24 }, head: { pitch: 12 } }), pose(20, { hips: { pitch: 8 }, spine: { pitch: 24 }, head: { pitch: 12 } }), pose(30, { hips: { pitch: 0 }, spine: { pitch: 0 }, head: { pitch: 0 } })]),
];

