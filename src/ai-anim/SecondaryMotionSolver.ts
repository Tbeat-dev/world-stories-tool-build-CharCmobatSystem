import * as THREE from 'three';
import {
  createAuthoredClipFromBindPose,
  makeLoopMatch,
  sampleAuthoredClipAtFrame,
  setBoneRotKey,
} from '../animator/KeyframeStore';
import type { AuthoredClip, PoseSnapshotMap } from '../animator/types';
import { DEFAULT_CAPE_PHYSICS, DEFAULT_RIG_LIMITS, type RigGroup } from '../rigging/RigGroups';
import type { RigManifest, RigManifestGroup } from './RigManifest';

export interface WindParams {
  /** Normalized or unnormalized world wind vector (e.g. [0, 0.2, -1] blows cape backward -Z). */
  direction: [number, number, number];
  /** Wind speed scalar (0 = still air, ~2 = gentle breeze, ~4-6 = strong wind). */
  speed: number;
  /** Gust oscillation cycles per second (Hz). */
  gustFreq: number;
  /** Deterministic spatial/temporal wave turbulence [0..1]. */
  turbulence: number;
  /** Deterministic integer seed. */
  seed?: number;
}

export interface CapsuleColliderSpec {
  center: [number, number, number];
  radius: number;
  halfHeight: number;
}

export interface SolverChainBoneRest {
  name: string;
  parentName: string | null;
  position: [number, number, number];
  quaternion: [number, number, number, number];
}

export interface SecondaryMotionSolverInput {
  baseClip?: AuthoredClip | null;
  bindPose: PoseSnapshotMap;
  group: RigGroup;
  manifestGroup?: RigManifestGroup;
  manifest?: RigManifest;
  boneChainRests: SolverChainBoneRest[];
  wind: WindParams;
  colliders?: CapsuleColliderSpec[];
  fps?: number;
  lengthFrames?: number;
  keyStepFrames?: number;
  /** Optional deterministic per-lane wind multiplier (e.g. [1.6, 0.3, 0.3] to test cross-lane coupling). */
  laneWindBias?: number[];
}

export interface SecondaryMotionSolverOutput {
  clip: AuthoredClip;
  targetGroupId: string;
  targetBoneIds: string[];
  framesSimulated: number;
  maxSwingDegObserved: number;
  maxTwistDegObserved: number;
  minColliderClearance: number;
}

export function captureSolverBoneRests(skeleton: THREE.Skeleton): SolverChainBoneRest[] {
  return skeleton.bones.map((bone) => ({
    name: bone.name,
    parentName: (bone.parent as THREE.Bone | null)?.isBone ? bone.parent!.name : null,
    position: [bone.position.x, bone.position.y, bone.position.z],
    quaternion: [bone.quaternion.x, bone.quaternion.y, bone.quaternion.z, bone.quaternion.w],
  }));
}

function deterministicHash(seed: number, a: number, b: number): number {
  let x = (seed ^ (a * 374761393) ^ (b * 668265263)) | 0;
  x = Math.imul(x ^ (x >>> 13), 1274126177);
  x = x ^ (x >>> 16);
  return ((x >>> 0) % 10000) / 10000;
}

function closestPointOnVerticalCapsule(
  p: THREE.Vector3,
  cap: CapsuleColliderSpec
): THREE.Vector3 {
  const cx = cap.center[0];
  const cz = cap.center[2];
  const minY = cap.center[1] - cap.halfHeight;
  const maxY = cap.center[1] + cap.halfHeight;
  const clampedY = Math.max(minY, Math.min(maxY, p.y));
  return new THREE.Vector3(cx, clampedY, cz);
}

function computeAncestorWorldTransform(
  boneName: string,
  restMap: Map<string, SolverChainBoneRest>,
  pose: PoseSnapshotMap
): { position: THREE.Vector3; quaternion: THREE.Quaternion } {
  const chain: SolverChainBoneRest[] = [];
  let curr = restMap.get(boneName);
  const guard = new Set<string>();
  while (curr && !guard.has(curr.name)) {
    guard.add(curr.name);
    chain.push(curr);
    curr = curr.parentName ? restMap.get(curr.parentName) : undefined;
  }
  chain.reverse();

  const worldMat = new THREE.Matrix4();
  const localMat = new THREE.Matrix4();
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scl = new THREE.Vector3(1, 1, 1);

  for (const b of chain) {
    const entry = pose[b.name];
    if (entry?.p) pos.set(entry.p[0], entry.p[1], entry.p[2]);
    else pos.set(b.position[0], b.position[1], b.position[2]);

    if (entry?.q) quat.set(entry.q[0], entry.q[1], entry.q[2], entry.q[3]).normalize();
    else quat.set(b.quaternion[0], b.quaternion[1], b.quaternion[2], b.quaternion[3]).normalize();

    localMat.compose(pos, quat, scl);
    worldMat.multiply(localMat);
  }

  const outPos = new THREE.Vector3();
  const outQuat = new THREE.Quaternion();
  worldMat.decompose(outPos, outQuat, scl);
  return { position: outPos, quaternion: outQuat.normalize() };
}

function clampTwistAndSwing(
  targetDirLocal: THREE.Vector3,
  restDirLocal: THREE.Vector3,
  maxSwingRad: number,
  maxTwistRad: number,
  desiredTwistRad: number
): {
  clampedLocalDir: THREE.Vector3;
  deltaQuat: THREE.Quaternion;
  swingDeg: number;
  twistDeg: number;
} {
  const from = restDirLocal.clone().normalize();
  const to = targetDirLocal.clone().normalize();

  let angle = from.angleTo(to);
  let clampedDir = to.clone();
  if (angle > maxSwingRad && angle > 1e-6) {
    const axis = new THREE.Vector3().crossVectors(from, to);
    if (axis.lengthSq() < 1e-10) {
      axis.set(1, 0, 0);
      if (Math.abs(from.dot(axis)) > 0.9) axis.set(0, 0, 1);
    }
    axis.normalize();
    clampedDir = from.clone().applyAxisAngle(axis, maxSwingRad).normalize();
    angle = maxSwingRad;
  }

  const swingQ = new THREE.Quaternion().setFromUnitVectors(from, clampedDir);
  const clampedTwist = Math.max(-maxTwistRad, Math.min(maxTwistRad, desiredTwistRad));
  const twistQ = new THREE.Quaternion().setFromAxisAngle(from, clampedTwist);
  const deltaQuat = swingQ.multiply(twistQ).normalize();

  return {
    clampedLocalDir: clampedDir,
    deltaQuat,
    swingDeg: THREE.MathUtils.radToDeg(angle),
    twistDeg: THREE.MathUtils.radToDeg(Math.abs(clampedTwist)),
  };
}

export function solveSecondaryMotion(
  input: SecondaryMotionSolverInput
): SecondaryMotionSolverOutput {
  const fps = input.fps ?? input.baseClip?.fps ?? 30;
  const lengthFrames = Math.max(12, Math.round(input.lengthFrames ?? input.baseClip?.lengthFrames ?? 60));
  const keyStep = Math.max(1, input.keyStepFrames ?? 2);
  const physics = input.group.physics ?? DEFAULT_CAPE_PHYSICS;
  const limits = input.group.limits ?? DEFAULT_RIG_LIMITS;
  const maxSwingRad = THREE.MathUtils.degToRad(Math.max(5, limits.maxSwingDeg));
  const maxTwistRad = THREE.MathUtils.degToRad(Math.max(0, limits.maxTwistDeg));

  const restMap = new Map<string, SolverChainBoneRest>();
  for (const b of input.boneChainRests) {
    restMap.set(b.name, b);
  }

  let clip: AuthoredClip = input.baseClip
    ? structuredClone(input.baseClip)
    : createAuthoredClipFromBindPose(`Secondary_${input.group.name}`, lengthFrames, input.bindPose);
  clip.fps = 30;
  clip.lengthFrames = lengthFrames;

  const lanes: string[][] =
    input.group.lanes && input.group.lanes.length > 0
      ? input.group.lanes.map((l) => [...l])
      : [input.group.boneIds.slice()];

  const anchorName = input.group.anchorBoneId;
  const colliders: CapsuleColliderSpec[] = input.colliders && input.colliders.length > 0
    ? input.colliders
    : input.manifest
      ? [input.manifest.torsoCollider]
      : [{ center: [0, 0.68, 0.02], radius: 0.19, halfHeight: 0.28 }];

  // Precompute rest transforms and segment geometry for every lane
  const bindPoseMap: PoseSnapshotMap = {};
  for (const b of input.boneChainRests) {
    bindPoseMap[b.name] = input.bindPose[b.name] ?? {
      q: b.quaternion,
      p: b.position,
    };
  }
  const restAnchor = computeAncestorWorldTransform(anchorName, restMap, bindPoseMap);
  const restAnchorInvQuat = restAnchor.quaternion.clone().invert();

  interface LaneSimData {
    boneNames: string[];
    segLengths: number[];
    restRootOffsetLocalAnchor: THREE.Vector3;
    restDirsInParentSpace: THREE.Vector3[];
    restWorldDirs: THREE.Vector3[];
    restWorldQuats: THREE.Quaternion[];
    bindLocalQuats: THREE.Quaternion[];
    restNodesWorld: THREE.Vector3[];
    nodes: THREE.Vector3[];
    prevNodes: THREE.Vector3[];
    velocities: THREE.Vector3[];
  }

  const laneSims: LaneSimData[] = lanes.map((lane) => {
    const restNodesWorld: THREE.Vector3[] = [];
    const restWorldQuats: THREE.Quaternion[] = [];
    const bindLocalQuats: THREE.Quaternion[] = [];
    for (const bn of lane) {
      const wt = computeAncestorWorldTransform(bn, restMap, bindPoseMap);
      restNodesWorld.push(wt.position);
      restWorldQuats.push(wt.quaternion);
      const bq = bindPoseMap[bn]?.q ?? [0, 0, 0, 1];
      bindLocalQuats.push(new THREE.Quaternion(bq[0], bq[1], bq[2], bq[3]).normalize());
    }
    // Add virtual tip node beyond last bone matching previous segment vector
    const lastIdx = lane.length - 1;
    const prevDir =
      lastIdx > 0
        ? restNodesWorld[lastIdx].clone().sub(restNodesWorld[lastIdx - 1])
        : restNodesWorld[0].clone().sub(restAnchor.position);
    const tipLen =
      input.manifestGroup?.segmentLengths[lane[lastIdx]] ??
      Math.max(0.06, prevDir.length());
    const tipDir = prevDir.lengthSq() > 1e-8 ? prevDir.normalize() : new THREE.Vector3(0, -1, 0);
    restNodesWorld.push(restNodesWorld[lastIdx].clone().addScaledVector(tipDir, tipLen));

    const segLengths: number[] = [];
    const restWorldDirs: THREE.Vector3[] = [];
    const restDirsInParentSpace: THREE.Vector3[] = [];
    for (let i = 0; i < lane.length; i++) {
      const diff = restNodesWorld[i + 1].clone().sub(restNodesWorld[i]);
      const len = Math.max(0.02, diff.length());
      segLengths.push(len);
      const wDir = diff.normalize();
      restWorldDirs.push(wDir);

      // Compute rest direction expressed inside bone's parent frame (prior to bone's own bindLocalQuat)
      const parentName = restMap.get(lane[i])?.parentName ?? anchorName;
      const parentRestWorld = computeAncestorWorldTransform(parentName, restMap, bindPoseMap);
      const localDir = wDir.clone().applyQuaternion(parentRestWorld.quaternion.clone().invert()).normalize();
      restDirsInParentSpace.push(localDir);
    }

    const restRootOffsetLocalAnchor = restNodesWorld[0]
      .clone()
      .sub(restAnchor.position)
      .applyQuaternion(restAnchorInvQuat);

    return {
      boneNames: lane,
      segLengths,
      restRootOffsetLocalAnchor,
      restDirsInParentSpace,
      restWorldDirs,
      restWorldQuats,
      bindLocalQuats,
      restNodesWorld,
      nodes: restNodesWorld.map((v) => v.clone()),
      prevNodes: restNodesWorld.map((v) => v.clone()),
      velocities: restNodesWorld.map(() => new THREE.Vector3()),
    };
  });

  // Compute rest lateral spacing between adjacent lanes for multi-lane coupling
  const lateralRestOffsets: number[][] = [];
  for (let li = 0; li < laneSims.length - 1; li++) {
    const a = laneSims[li];
    const b = laneSims[li + 1];
    const count = Math.min(a.nodes.length, b.nodes.length);
    const dists: number[] = [];
    for (let k = 0; k < count; k++) {
      dists.push(a.restNodesWorld[k].distanceTo(b.restNodesWorld[k]));
    }
    lateralRestOffsets.push(dists);
  }

  const windDir = new THREE.Vector3(...input.wind.direction);
  if (windDir.lengthSq() < 1e-8) windDir.set(0, 0.1, -1);
  windDir.normalize();
  const windSide = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), windDir);
  if (windSide.lengthSq() < 1e-6) windSide.set(1, 0, 0);
  windSide.normalize();

  const duration = lengthFrames / fps;
  const cycles = Math.max(1, Math.round(duration * Math.max(0.25, input.wind.gustFreq)));
  const omega = (2 * Math.PI * cycles) / Math.max(0.1, duration);
  const substeps = 3;
  const dt = 1 / (fps * substeps);
  const seed = input.wind.seed ?? 1337;

  // Compute equilibrium gravity/rest balance: downward gravity pulls nodes down, stiffness restores rest target
  const gravityAcc = 2.4 * physics.gravity;
  const windForceScale = 4.2 + 4.8 * physics.drag;
  const dampingFactor = Math.exp(-(2.5 + physics.damping * 8.5) * dt);
  const stiffnessK = 8 + physics.stiffness * 36;
  const couplingK = physics.coupling * 26;

  // Warmup for 1 full periodic cycle ONLY if wind/motion is active so steady state starts seamlessly at frame 0;
  // when windSpeed === 0 && turbulence === 0 (and baseClip hasn't moved), skip warmup perturbation so rest stability is preserved.
  const isPureStill =
    Math.abs(input.wind.speed) < 1e-6 &&
    Math.abs(input.wind.turbulence) < 1e-6 &&
    !input.baseClip;
  const warmupFrames = isPureStill ? 0 : lengthFrames;
  const totalSimFrames = warmupFrames + lengthFrames;

  let maxSwingDegObserved = 0;
  let maxTwistDegObserved = 0;
  let minColliderClearance = Infinity;

  const sampledRotKeys = new Map<string, Array<{ frame: number; q: [number, number, number, number] }>>();
  for (const lane of laneSims) {
    for (const bn of lane.boneNames) sampledRotKeys.set(bn, []);
  }

  const anchorFrames = Array.from({ length: lengthFrames + 1 }, (_, f) => {
    if (!input.baseClip) return restAnchor;
    const poseAtFrame = sampleAuthoredClipAtFrame(input.baseClip, f);
    return computeAncestorWorldTransform(anchorName, restMap, poseAtFrame);
  });

  for (let simFrame = 0; simFrame <= totalSimFrames; simFrame++) {
    const outFrame = simFrame - warmupFrames;
    const frameMod = ((simFrame % lengthFrames) + lengthFrames) % lengthFrames;
    const anchorTransform = anchorFrames[Math.min(lengthFrames, frameMod)];

    // Step physics substeps (skip stepping at simFrame === 0 if pure still so frame 0 records clean bind state)
    const stepsToRun = simFrame === 0 ? 0 : substeps;
    for (let s = 0; s < stepsToRun; s++) {
      const t = (simFrame - 1 + (s + 1) / substeps) / fps;

      // Pin node 0 of each lane to current anchor world transform
      for (let li = 0; li < laneSims.length; li++) {
        const lane = laneSims[li];
        const pinned0 = lane.restRootOffsetLocalAnchor
          .clone()
          .applyQuaternion(anchorTransform.quaternion)
          .add(anchorTransform.position);
        lane.nodes[0].copy(pinned0);
        lane.velocities[0].set(0, 0, 0);
      }

      // Integrate free nodes i >= 1
      for (let li = 0; li < laneSims.length; li++) {
        const lane = laneSims[li];
        const laneBias = input.laneWindBias?.[li] ?? 1.0;
        const lanePhase = li * 0.65;

        for (let i = 1; i < lane.nodes.length; i++) {
          const cur = lane.nodes[i];
          lane.prevNodes[i].copy(cur);

          // Target rest position rotated by anchor orientation (preserving rest chain direction)
          const restSegVec = lane.restWorldDirs[i - 1]
            .clone()
            .applyQuaternion(restAnchorInvQuat)
            .applyQuaternion(anchorTransform.quaternion)
            .multiplyScalar(lane.segLengths[i - 1]);
          const targetRestPos = lane.nodes[i - 1].clone().add(restSegVec);

          const acc = new THREE.Vector3(0, 0, 0);
          if (!isPureStill) {
            acc.y -= gravityAcc;
          }

          // Rest-pose elastic spring
          const springForce = targetRestPos.clone().sub(cur).multiplyScalar(stiffnessK);
          acc.add(springForce);

          // Travelling wind + turbulence force along root->tip depth i
          if (Math.abs(input.wind.speed) > 1e-6 || input.wind.turbulence > 1e-6) {
            const depthRatio = i / Math.max(1, lane.nodes.length - 1);
            const depthPhaseLag = i * 0.58;
            const waveVal = Math.sin(omega * t - depthPhaseLag + lanePhase);
            const harmonicVal = Math.sin(2 * omega * t - depthPhaseLag * 1.3 + lanePhase * 1.7);
            const detJitter = (deterministicHash(seed, li, i) - 0.5) * 2 * input.wind.turbulence;

            const gustMag =
              input.wind.speed *
              laneBias *
              (0.65 + 0.45 * waveVal + 0.25 * input.wind.turbulence * (harmonicVal + detJitter)) *
              (0.25 + 0.75 * depthRatio);

            acc.addScaledVector(windDir, gustMag * windForceScale);
            // Cross-flutter lateral ripple proportional to turbulence + wave
            const lateralFlutter =
              (0.35 + input.wind.turbulence * 0.9) *
              input.wind.speed *
              laneBias *
              Math.cos(omega * t - depthPhaseLag * 1.15 + lanePhase * 1.9);
            acc.addScaledVector(windSide, lateralFlutter * 1.35 * depthRatio);
          }

          // Multi-lane lateral coupling forces
          if (physics.coupling > 1e-5 && laneSims.length > 1) {
            if (li > 0 && i < laneSims[li - 1].nodes.length) {
              const neighbor = laneSims[li - 1].nodes[i];
              const diff = neighbor.clone().sub(cur);
              const d = diff.length();
              const restD = lateralRestOffsets[li - 1][i];
              if (d > 1e-6) {
                const stretch = d - restD;
                acc.addScaledVector(diff.divideScalar(d), stretch * couplingK);
              }
            }
            if (li + 1 < laneSims.length && i < laneSims[li + 1].nodes.length) {
              const neighbor = laneSims[li + 1].nodes[i];
              const diff = neighbor.clone().sub(cur);
              const d = diff.length();
              const restD = lateralRestOffsets[li][i];
              if (d > 1e-6) {
                const stretch = d - restD;
                acc.addScaledVector(diff.divideScalar(d), stretch * couplingK);
              }
            }
          }

          lane.velocities[i].addScaledVector(acc, dt);
          lane.velocities[i].multiplyScalar(dampingFactor);
          cur.addScaledVector(lane.velocities[i], dt);
        }
      }

      // Distance + Capsule Collision + Swing constraint projection (3 iterations)
      for (let iter = 0; iter < 3; iter++) {
        for (const lane of laneSims) {
          for (let i = 1; i < lane.nodes.length; i++) {
            const parentPos = lane.nodes[i - 1];
            const childPos = lane.nodes[i];
            const dir = childPos.clone().sub(parentPos);
            const len = dir.length();
            if (len > 1e-7) {
              dir.divideScalar(len);
            } else {
              dir.copy(lane.restWorldDirs[i - 1]);
            }
            childPos.copy(parentPos).addScaledVector(dir, lane.segLengths[i - 1]);

            if (physics.collide) {
              for (const cap of colliders) {
                const closest = closestPointOnVerticalCapsule(childPos, cap);
                const radial = childPos.clone().sub(closest);
                const dist = radial.length();
                const clearance = dist - cap.radius;
                if (iter === 2 && outFrame >= 0 && clearance < minColliderClearance) {
                  minColliderClearance = clearance;
                }
                if (dist < cap.radius) {
                  if (dist > 1e-6) {
                    radial.divideScalar(dist);
                  } else {
                    radial.set(0, 0, -1);
                  }
                  childPos.copy(closest).addScaledVector(radial, cap.radius);
                  // Re-enforce bone length after collision pushout
                  const pushedDir = childPos.clone().sub(parentPos);
                  if (pushedDir.lengthSq() > 1e-8) {
                    pushedDir.normalize();
                    childPos.copy(parentPos).addScaledVector(pushedDir, lane.segLengths[i - 1]);
                  }
                }
              }
            }
          }
        }
      }

      // Synchronize velocities lightly toward constrained positions so constraints don't store phantom energy
      for (const lane of laneSims) {
        for (let i = 1; i < lane.nodes.length; i++) {
          const inferredVel = lane.nodes[i].clone().sub(lane.prevNodes[i]).divideScalar(dt);
          lane.velocities[i].lerp(inferredVel, 0.35);
        }
      }
    }

    // Bake quaternions at sampled output frames
    if (outFrame >= 0 && (outFrame % keyStep === 0 || outFrame === lengthFrames)) {
      const tOut = outFrame / fps;
      for (let li = 0; li < laneSims.length; li++) {
        const lane = laneSims[li];
        const laneBias = input.laneWindBias?.[li] ?? 1.0;
        let parentWorldQuat = anchorTransform.quaternion.clone();

        for (let i = 0; i < lane.boneNames.length; i++) {
          const boneName = lane.boneNames[i];
          const worldSegDir = lane.nodes[i + 1].clone().sub(lane.nodes[i]);
          if (worldSegDir.lengthSq() < 1e-8) worldSegDir.copy(lane.restWorldDirs[i]);
          else worldSegDir.normalize();

          const localTargetDir = worldSegDir
            .clone()
            .applyQuaternion(parentWorldQuat.clone().invert())
            .normalize();
          const twistPhase = isPureStill
            ? 0
            : Math.sin(omega * tOut - i * 0.5 + li * 0.8) *
              laneBias *
              Math.min(maxTwistRad, 0.25 * (0.2 + input.wind.turbulence) * Math.min(1, input.wind.speed / 3));

          const clamped = clampTwistAndSwing(
            localTargetDir,
            lane.restDirsInParentSpace[i],
            maxSwingRad,
            maxTwistRad,
            twistPhase
          );

          if (clamped.swingDeg > maxSwingDegObserved) maxSwingDegObserved = clamped.swingDeg;
          if (clamped.twistDeg > maxTwistDegObserved) maxTwistDegObserved = clamped.twistDeg;

          const finalLocalQuat = clamped.deltaQuat.clone().multiply(lane.bindLocalQuats[i]).normalize();
          sampledRotKeys.get(boneName)!.push({
            frame: outFrame,
            q: [finalLocalQuat.x, finalLocalQuat.y, finalLocalQuat.z, finalLocalQuat.w],
          });

          // Advance parentWorldQuat to match the clamped bone's exact world orientation
          const clampedWorldDir = clamped.clampedLocalDir.clone().applyQuaternion(parentWorldQuat).normalize();
          const boneWorldDelta = new THREE.Quaternion().setFromUnitVectors(
            lane.restWorldDirs[i],
            clampedWorldDir
          );
          parentWorldQuat = boneWorldDelta.multiply(lane.restWorldQuats[i]).normalize();
        }
      }
    }
  }

  for (const [boneName, keys] of sampledRotKeys.entries()) {
    for (const k of keys) {
      clip = setBoneRotKey(clip, boneName, k.frame, k.q);
    }
  }
  clip = makeLoopMatch(clip);

  return {
    clip,
    targetGroupId: input.group.id,
    targetBoneIds: [...input.group.boneIds],
    framesSimulated: lengthFrames,
    maxSwingDegObserved: Number(maxSwingDegObserved.toFixed(3)),
    maxTwistDegObserved: Number(maxTwistDegObserved.toFixed(3)),
    minColliderClearance: Number(
      (Number.isFinite(minColliderClearance) ? minColliderClearance : 0.1).toFixed(5)
    ),
  };
}
