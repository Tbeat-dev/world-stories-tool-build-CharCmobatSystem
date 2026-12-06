import { describe, expect, it } from 'vitest';
import {
  collectCrossedEvents,
  computeSubstepCount,
  generateMirroredMove,
  isRootMotionClip,
  mapBoneNameForExport,
  normalizeClipName,
  resolveComboTransition,
  testSweptCapsuleHit,
  validateCombatFile,
} from './combatMath';
import type { CombatFile, CombatMoveDef } from './types';

function makeSampleCombatFile(): CombatFile {
  return {
    version: 1,
    meta: {
      character: 'Vanguard_Knight',
      skeletonType: 'humanoid',
      unitScale: 1,
      fps: 30,
      timeUnit: 'seconds',
      boneNaming: 'default',
      createdWith: 'mesh2motion-combat',
    },
    sockets: [
      {
        name: 'socket_hand_r',
        bone: 'hand_r',
        boneExport: 'hand_r',
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        scale: [1, 1, 1],
      },
      {
        name: 'socket_weapon_tip',
        bone: 'hand_r',
        boneExport: 'hand_r',
        position: [0, 0.9, 0],
        rotation: [0, 0, 0],
        scale: [1, 1, 1],
      },
    ],
    moves: [
      {
        id: 'move_light_1',
        name: 'Chém Ngang 1',
        animationName: 'Slash_Light_1',
        input: 'light',
        startupEnd: 0.16,
        activeEnd: 0.42,
        cancelStart: 0.36,
        nextComboMoveId: 'move_light_2',
        mirrorOf: null,
        lungeDistance: 0.5,
        hitboxes: [
          {
            id: 'hb_1',
            socket: 'socket_weapon_tip',
            bone: 'hand_r',
            boneExport: 'hand_r',
            shape: 'capsule',
            offset: [0, 0, 0],
            radius: 0.22,
            length: 0.75,
            startTime: 0.16,
            endTime: 0.42,
            damage: 25,
            knockback: 2.2,
            hitStopMs: 55,
          },
        ],
      },
      {
        id: 'move_light_2',
        name: 'Chém Chéo 2',
        animationName: 'Slash_Light_2',
        input: 'light',
        startupEnd: 0.14,
        activeEnd: 0.40,
        cancelStart: 0.35,
        nextComboMoveId: null,
        mirrorOf: null,
        hitboxes: [],
      },
    ],
    vfxPresets: [
      {
        id: 'preset_spark',
        name: 'Tia Lửa Va Chạm',
        type: 'burst',
        colorStart: '#ffbb33',
        colorEnd: '#ff3300',
        sizeStart: 0.12,
        sizeEnd: 0.02,
        count: 35,
        lifetime: 0.35,
        duration: 0.35,
        speed: 4.5,
        spread: 1.4,
        gravity: -6,
        followBone: false,
      },
    ],
    vfxBindings: [
      {
        id: 'bind_1',
        presetId: 'preset_spark',
        moveId: 'move_light_1',
        trigger: 'on_hit_impact',
        time: 0.2,
        socket: 'socket_weapon_tip',
        offset: [0, 0, 0],
        rotation: [0, 0, 0],
      },
    ],
  };
}

describe('Combat Name Normalization & Mixamo Mapping', () => {
  it('normalizes whitespace to underscores matching exporter', () => {
    expect(normalizeClipName('  Slash  Light   1 ')).toBe('Slash_Light_1');
    expect(isRootMotionClip('Dash_Step_RM')).toBe(true);
    expect(isRootMotionClip('Slash_Light_1')).toBe(false);
  });

  it('maps bones to Mixamo names when boneNaming is mixamo', () => {
    expect(mapBoneNameForExport('hand_r', 'mixamo')).toBe('mixamorigRightHand');
    expect(mapBoneNameForExport('hand_r', 'default')).toBe('hand_r');
  });

  it('generates mirrored move with swapped L/R sockets and mirrored X offset', () => {
    const file = makeSampleCombatFile();
    const m = file.moves[0];
    m.hitboxes[0].socket = 'socket_hand_r';
    m.hitboxes[0].offset = [0.4, 0.1, 0];
    const mirrored = generateMirroredMove(m, 'Slash_Light_1_mirror');
    expect(mirrored.animationName).toBe('Slash_Light_1_mirror');
    expect(mirrored.hitboxes[0].socket).toBe('socket_hand_l');
    expect(mirrored.hitboxes[0].offset[0]).toBe(-0.4);
  });
});

describe('Swept Hitbox Detection & Anti-Tunneling', () => {
  it('computes clamped substep count between 1 and 8', () => {
    expect(computeSubstepCount(0.05, 0.2)).toBe(1);
    expect(computeSubstepCount(2.0, 0.2)).toBe(8);
  });

  it('catches fast swing tunneling straight through a small hurtbox', () => {
    // Swing jumps from x = -2 to x = +2 in a single frame across dummy at x = 0
    const res = testSweptCapsuleHit({
      prevStart: { x: -2.0, y: 1.0, z: 0 },
      prevEnd: { x: -2.0, y: 1.5, z: 0 },
      currStart: { x: 2.0, y: 1.0, z: 0 },
      currEnd: { x: 2.0, y: 1.5, z: 0 },
      hitRadius: 0.18,
      hurtStart: { x: 0, y: 0.5, z: 0 },
      hurtEnd: { x: 0, y: 1.6, z: 0 },
      hurtRadius: 0.35,
    });
    expect(res.hit).toBe(true);
    expect(res.substeps).toBe(8);
    expect(res.contactPoint).not.toBeNull();
    expect(Math.abs(res.contactPoint!.x)).toBeLessThan(0.6);
  });

  it('misses when swing sweeps far away from dummy', () => {
    const res = testSweptCapsuleHit({
      prevStart: { x: -2, y: 1, z: 3 },
      prevEnd: { x: -2, y: 1.5, z: 3 },
      currStart: { x: 2, y: 1, z: 3 },
      currEnd: { x: 2, y: 1.5, z: 3 },
      hitRadius: 0.18,
      hurtStart: { x: 0, y: 0.5, z: 0 },
      hurtEnd: { x: 0, y: 1.6, z: 0 },
      hurtRadius: 0.35,
    });
    expect(res.hit).toBe(false);
  });
});

describe('Loop Wrap Event Firing & Combo State Machine', () => {
  it('fires events across loop wrap (prev, duration] then [0, curr]', () => {
    const events = [
      { id: 'start', time: 0.05 },
      { id: 'mid', time: 0.5 },
      { id: 'end', time: 0.95 },
    ];
    // Normal step
    expect(collectCrossedEvents(events, 0.4, 0.6, 1.0).map((e) => e.id)).toEqual(['mid']);
    // Wrap from 0.90 -> 0.10 on 1.0s clip
    expect(collectCrossedEvents(events, 0.9, 0.1, 1.0).map((e) => e.id)).toEqual([
      'end',
      'start',
    ]);
  });

  it('chains buffered combo input inside cancel window', () => {
    const file = makeSampleCombatFile();
    const next = resolveComboTransition(
      file.moves[0] as CombatMoveDef,
      0.40,
      0.8,
      { input: 'light', bufferedAtMs: 1000 },
      1120,
      file.moves
    );
    expect(next?.id).toBe('move_light_2');

    // Expired buffer (> 200ms)
    const expired = resolveComboTransition(
      file.moves[0] as CombatMoveDef,
      0.40,
      0.8,
      { input: 'light', bufferedAtMs: 1000 },
      1250,
      file.moves
    );
    expect(expired).toBeNull();
  });
});

describe('Schema Validation (Vietnamese errors)', () => {
  const durations = { Slash_Light_1: 0.8, Slash_Light_2: 0.75 };
  const sockets = ['socket_hand_r', 'socket_weapon_tip'];

  it('accepts a valid CombatFile v1', () => {
    const res = validateCombatFile(makeSampleCombatFile(), durations, sockets);
    expect(res.valid).toBe(true);
    expect(res.errors).toHaveLength(0);
  });

  it('rejects missing clip, invalid hitbox times, and broken combo links', () => {
    const bad = makeSampleCombatFile();
    bad.moves[0].animationName = 'Non_Existent_Clip';
    bad.moves[0].nextComboMoveId = 'ghost_move';
    bad.moves[1].hitboxes.push({
      id: 'hb_bad',
      socket: 'socket_hand_r',
      bone: 'hand_r',
      boneExport: 'hand_r',
      shape: 'sphere',
      offset: [0, 0, 0],
      radius: 0,
      length: 0.5,
      startTime: 0.5,
      endTime: 0.2,
      damage: 10,
      knockback: 1,
      hitStopMs: 30,
    });

    const res = validateCombatFile(bad, durations, sockets);
    expect(res.valid).toBe(false);
    expect(res.errors.length).toBeGreaterThanOrEqual(4);
  });

  it('rejects unknown newer file versions', () => {
    const future = { ...makeSampleCombatFile(), version: 99 };
    const res = validateCombatFile(future, durations, sockets);
    expect(res.valid).toBe(false);
    expect(res.errors[0].code).toBe('UNSUPPORTED_FUTURE_VERSION');
  });
});
