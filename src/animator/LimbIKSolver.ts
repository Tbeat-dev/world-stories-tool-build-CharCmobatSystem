import * as THREE from 'three';
import type { IkLimbId } from './types';

export interface LimbChainBones {
  upper: THREE.Bone;
  lower: THREE.Bone;
  end: THREE.Bone;
  poleHint: THREE.Vector3;
}

const _upperPos = new THREE.Vector3();
const _lowerPos = new THREE.Vector3();
const _endPos = new THREE.Vector3();
const _targetLocal = new THREE.Vector3();
const _dirToTarget = new THREE.Vector3();
const _bendAxis = new THREE.Vector3();
const _poleWorld = new THREE.Vector3();
const _currentUpperDir = new THREE.Vector3();
const _desiredUpperDir = new THREE.Vector3();
const _currentLowerDir = new THREE.Vector3();
const _desiredLowerDir = new THREE.Vector3();
const _rotDelta = new THREE.Quaternion();
const _parentWorldQuat = new THREE.Quaternion();
const _invParentQuat = new THREE.Quaternion();

/**
 * Resolve 2-bone human limb chains for Phase K+ IK dragging.
 */
export function resolveHumanLimbChain(
  skeleton: THREE.Skeleton,
  limbId: IkLimbId
): LimbChainBones | null {
  const find = (patterns: RegExp[]) => {
    for (const re of patterns) {
      const b = skeleton.bones.find((x) => re.test(x.name));
      if (b) return b;
    }
    return null;
  };

  if (limbId === 'arm_l') {
    const upper = find([/^upper_arm_l$/i, /mixamorig:?leftarm/i]);
    const lower = find([/^forearm_l$/i, /mixamorig:?leftforearm/i]);
    const end = find([/^hand_l$/i, /mixamorig:?lefthand/i]);
    if (upper && lower && end) {
      return { upper, lower, end, poleHint: new THREE.Vector3(0.3, -0.2, -1) };
    }
  } else if (limbId === 'arm_r') {
    const upper = find([/^upper_arm_r$/i, /mixamorig:?rightarm/i]);
    const lower = find([/^forearm_r$/i, /mixamorig:?rightforearm/i]);
    const end = find([/^hand_r$/i, /mixamorig:?righthand/i]);
    if (upper && lower && end) {
      return { upper, lower, end, poleHint: new THREE.Vector3(-0.3, -0.2, -1) };
    }
  } else if (limbId === 'leg_l') {
    const upper = find([/^thigh_l$/i, /mixamorig:?leftupleg/i]);
    const lower = find([/^shin_l$/i, /mixamorig:?leftleg/i]);
    const end = find([/^foot_l$/i, /mixamorig:?leftfoot/i]);
    if (upper && lower && end) {
      return { upper, lower, end, poleHint: new THREE.Vector3(0.1, 0, 1) };
    }
  } else if (limbId === 'leg_r') {
    const upper = find([/^thigh_r$/i, /mixamorig:?rightupleg/i]);
    const lower = find([/^shin_r$/i, /mixamorig:?rightleg/i]);
    const end = find([/^foot_r$/i, /mixamorig:?rightfoot/i]);
    if (upper && lower && end) {
      return { upper, lower, end, poleHint: new THREE.Vector3(-0.1, 0, 1) };
    }
  }
  return null;
}

/**
 * Analytic 2-bone IK solver operating directly on existing Three.js bones.
 * Updates upper and lower bone local quaternions so `end` reaches `worldTarget`
 * within limb length, ready to be baked into pure FK rotation keyframes.
 */
export function solveTwoBoneLimbIK(chain: LimbChainBones, worldTarget: THREE.Vector3): void {
  chain.upper.updateWorldMatrix(true, true);

  _upperPos.setFromMatrixPosition(chain.upper.matrixWorld);
  _lowerPos.setFromMatrixPosition(chain.lower.matrixWorld);
  _endPos.setFromMatrixPosition(chain.end.matrixWorld);

  const l1 = Math.max(0.05, _upperPos.distanceTo(_lowerPos));
  const l2 = Math.max(0.05, _lowerPos.distanceTo(_endPos));

  _targetLocal.copy(worldTarget).sub(_upperPos);
  const rawDist = _targetLocal.length();
  const maxReach = (l1 + l2) * 0.998;
  const minReach = Math.abs(l1 - l2) + 0.02;
  const dist = THREE.MathUtils.clamp(rawDist, minReach, maxReach);

  if (rawDist < 1e-5) {
    _dirToTarget.set(0, -1, 0);
  } else {
    _dirToTarget.copy(_targetLocal).divideScalar(rawDist);
  }

  // Law of cosines for shoulder/hip bend angle
  const cosAngle = THREE.MathUtils.clamp(
    (l1 * l1 + dist * dist - l2 * l2) / (2 * l1 * dist),
    -1,
    1
  );
  const bendAngle = Math.acos(cosAngle);

  // Determine bend plane using poleHint
  _poleWorld.copy(chain.poleHint).normalize();
  _bendAxis.crossVectors(_dirToTarget, _poleWorld);
  if (_bendAxis.lengthSq() < 1e-5) {
    _bendAxis.set(1, 0, 0);
  } else {
    _bendAxis.normalize();
  }

  // Desired world direction of upper bone
  _desiredUpperDir
    .copy(_dirToTarget)
    .applyAxisAngle(_bendAxis, bendAngle)
    .normalize();

  // Align upper bone from current world direction to desired world direction
  _currentUpperDir.copy(_lowerPos).sub(_upperPos).normalize();
  _rotDelta.setFromUnitVectors(_currentUpperDir, _desiredUpperDir);

  if (chain.upper.parent) {
    chain.upper.parent.getWorldQuaternion(_parentWorldQuat);
    _invParentQuat.copy(_parentWorldQuat).invert();
    const worldQuat = new THREE.Quaternion();
    chain.upper.getWorldQuaternion(worldQuat);
    worldQuat.premultiply(_rotDelta);
    chain.upper.quaternion.copy(_invParentQuat).multiply(worldQuat).normalize();
  } else {
    chain.upper.quaternion.premultiply(_rotDelta).normalize();
  }

  // Recompute world matrices after moving upper bone
  chain.upper.updateWorldMatrix(true, true);
  _lowerPos.setFromMatrixPosition(chain.lower.matrixWorld);
  _endPos.setFromMatrixPosition(chain.end.matrixWorld);

  _currentLowerDir.copy(_endPos).sub(_lowerPos).normalize();
  _desiredLowerDir
    .copy(_upperPos)
    .addScaledVector(_dirToTarget, dist)
    .sub(_lowerPos);

  if (_desiredLowerDir.lengthSq() > 1e-6) {
    _desiredLowerDir.normalize();
    _rotDelta.setFromUnitVectors(_currentLowerDir, _desiredLowerDir);
    chain.lower.parent!.getWorldQuaternion(_parentWorldQuat);
    _invParentQuat.copy(_parentWorldQuat).invert();
    const lowerWorldQ = new THREE.Quaternion();
    chain.lower.getWorldQuaternion(lowerWorldQ);
    lowerWorldQ.premultiply(_rotDelta);
    chain.lower.quaternion.copy(_invParentQuat).multiply(lowerWorldQ).normalize();
  }

  chain.upper.updateWorldMatrix(true, true);
}
