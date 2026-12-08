import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HandBoneResolver, PropSide, WeaponSockets } from './WeaponSockets';

describe('WeaponSockets imported hand bone resolution', () => {
  afterEach(() => vi.restoreAllMocks());

  it('finds Mixamo and dotted hand names and attaches a reset weapon below the hand', () => {
    const root = new THREE.Bone();
    root.name = 'root';
    const hand = new THREE.Bone();
    hand.name = 'mixamorig:RightHand';
    hand.position.set(0.4, 1.2, 0);
    root.add(hand);
    const skeleton = new THREE.Skeleton([root, hand]);

    expect(HandBoneResolver.resolve(skeleton, PropSide.Right)).toBe(hand);
    expect(HandBoneResolver.resolve(new THREE.Skeleton([Object.assign(new THREE.Bone(), { name: 'DEF-hand.R' })]), PropSide.Right)?.name)
      .toBe('DEF-hand.R');

    const sockets = new WeaponSockets(skeleton);
    const handSocket = sockets.getSocketObject('socket_hand_r')!;
    const weapon = handSocket.children.find((child) => child.name !== '')!;

    expect(handSocket.parent).toBe(hand);
    expect(weapon.position.toArray()).toEqual([0, 0, 0]);
    expect(weapon.scale.toArray()).toEqual([1, 1, 1]);
    sockets.dispose();
  });

  it('does not fall back to the root bone when no hand exists and reports every bone', () => {
    const root = new THREE.Bone();
    root.name = 'hips';
    const skeleton = new THREE.Skeleton([root]);
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const sockets = new WeaponSockets(skeleton);

    expect(sockets.getSocketObject('socket_hand_r')).toBeNull();
    expect(sockets.getSocketObject('socket_weapon_base')).toBeNull();
    expect(sockets.getHasPropWarning()).toBe(true);
    expect(sockets.getWarningMessage()).toContain('Không tìm thấy xương tay phải');
    expect(warning).toHaveBeenCalledWith(expect.any(String), ['hips']);
    sockets.dispose();
  });

  it('keeps weapon sockets absent until a rig is enabled and supports manual hand selection', () => {
    const root = new THREE.Bone();
    root.name = 'root';
    const arm = new THREE.Bone();
    arm.name = 'RightWrist';
    root.add(arm);
    const skeleton = new THREE.Skeleton([root, arm]);
    const disabled = new WeaponSockets(skeleton, 'default', false);
    expect(disabled.getSocketObject('socket_hand_r')).toBeNull();
    expect(disabled.getSocketObject('socket_weapon_base')).toBeNull();
    disabled.dispose();

    const sockets = new WeaponSockets(skeleton);
    expect(sockets.getSocketObject('socket_hand_r')).toBeNull();
    sockets.rebindSocketToBone('socket_hand_r', 'RightWrist');
    const handSocket = sockets.getSocketObject('socket_hand_r');
    expect(handSocket?.parent).toBe(arm);
    expect(handSocket?.getObjectByProperty('type', 'Group')?.parent).toBe(handSocket);
    expect(sockets.getHasPropWarning()).toBe(false);
    sockets.dispose();
  });
});
