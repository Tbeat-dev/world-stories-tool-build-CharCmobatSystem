import type {
  AuthoredAnimFile,
  AuthoredClip,
  BonePosKey,
  BoneRotKey,
  KeySelection,
  PoseSnapshotMap,
} from './types';

const ROOT_BONE_PATTERN = /^(root|hips|pelvis|mixamorig:?hips)$/i;

export function isRootTranslatableBone(boneName: string): boolean {
  return ROOT_BONE_PATTERN.test(boneName);
}

/**
 * Create a new AuthoredClip with Frame 0 initialized to the character's bind pose
 * so every loop has a well-defined start state.
 */
export function createAuthoredClipFromBindPose(
  name: string,
  lengthFrames: number,
  bindPose: PoseSnapshotMap
): AuthoredClip {
  const safeLen = Math.max(1, Math.min(600, Math.round(lengthFrames)));
  const bones: AuthoredClip['bones'] = {};

  for (const [boneName, entry] of Object.entries(bindPose)) {
    bones[boneName] = {
      rot: [{ frame: 0, q: [...entry.q] as [number, number, number, number] }],
      ...(isRootTranslatableBone(boneName) && entry.p
        ? { pos: [{ frame: 0, v: [...entry.p] as [number, number, number] }] }
        : {}),
    };
  }

  return {
    name,
    fps: 30,
    lengthFrames: safeLen,
    interpolation: 'linear',
    bones,
  };
}

export function setBoneRotKey(
  clip: AuthoredClip,
  boneName: string,
  frame: number,
  q: [number, number, number, number]
): AuthoredClip {
  const f = Math.max(0, Math.min(clip.lengthFrames, Math.round(frame)));
  const prevChannel = clip.bones[boneName];
  const list = prevChannel
    ? prevChannel.rot.map((k) => ({ frame: k.frame, q: [...k.q] as [number, number, number, number] }))
    : [];
  const idx = list.findIndex((k) => k.frame === f);
  const rounded: [number, number, number, number] = [
    Number(q[0].toFixed(5)),
    Number(q[1].toFixed(5)),
    Number(q[2].toFixed(5)),
    Number(q[3].toFixed(5)),
  ];
  if (idx >= 0) list[idx].q = rounded;
  else {
    list.push({ frame: f, q: rounded });
    list.sort((a, b) => a.frame - b.frame);
  }
  return {
    ...clip,
    bones: {
      ...clip.bones,
      [boneName]: {
        ...(prevChannel ?? { rot: list }),
        rot: list,
      },
    },
  };
}

export function setBonePosKey(
  clip: AuthoredClip,
  boneName: string,
  frame: number,
  v: [number, number, number]
): AuthoredClip {
  if (!isRootTranslatableBone(boneName)) return clip;
  const f = Math.max(0, Math.min(clip.lengthFrames, Math.round(frame)));
  const next = structuredClone(clip);
  if (!next.bones[boneName]) {
    next.bones[boneName] = { rot: [], pos: [] };
  }
  if (!next.bones[boneName].pos) next.bones[boneName].pos = [];
  const list = next.bones[boneName].pos!;
  const idx = list.findIndex((k) => k.frame === f);
  const rounded: [number, number, number] = [
    Number(v[0].toFixed(5)),
    Number(v[1].toFixed(5)),
    Number(v[2].toFixed(5)),
  ];
  if (idx >= 0) list[idx].v = rounded;
  else {
    list.push({ frame: f, v: rounded });
    list.sort((a, b) => a.frame - b.frame);
  }
  return next;
}

export function deleteKeySelections(
  clip: AuthoredClip,
  selections: KeySelection[]
): AuthoredClip {
  const next = structuredClone(clip);
  for (const sel of selections) {
    // Frame 0 is kept intact as the loop/bind anchor
    if (sel.frame === 0) continue;
    const ch = next.bones[sel.boneName];
    if (!ch) continue;
    ch.rot = ch.rot.filter((k) => k.frame !== sel.frame);
    if (ch.pos) {
      ch.pos = ch.pos.filter((k) => k.frame !== sel.frame);
    }
  }
  return next;
}

export function moveKeySelections(
  clip: AuthoredClip,
  selections: KeySelection[],
  deltaFrames: number
): AuthoredClip {
  if (deltaFrames === 0) return clip;
  const next = structuredClone(clip);

  for (const sel of selections) {
    if (sel.frame === 0) continue; // Frame 0 stays anchored
    const targetFrame = Math.max(1, Math.min(clip.lengthFrames, sel.frame + deltaFrames));
    const ch = next.bones[sel.boneName];
    if (!ch) continue;

    const rotIdx = ch.rot.findIndex((k) => k.frame === sel.frame);
    if (rotIdx >= 0) {
      const moved = ch.rot.splice(rotIdx, 1)[0];
      ch.rot = ch.rot.filter((k) => k.frame !== targetFrame);
      ch.rot.push({ frame: targetFrame, q: moved.q });
      ch.rot.sort((a, b) => a.frame - b.frame);
    }

    if (ch.pos) {
      const posIdx = ch.pos.findIndex((k) => k.frame === sel.frame);
      if (posIdx >= 0) {
        const movedP = ch.pos.splice(posIdx, 1)[0];
        ch.pos = ch.pos.filter((k) => k.frame !== targetFrame);
        ch.pos.push({ frame: targetFrame, v: movedP.v });
        ch.pos.sort((a, b) => a.frame - b.frame);
      }
    }
  }
  return next;
}

export function duplicateKeySelections(
  clip: AuthoredClip,
  selections: KeySelection[],
  targetFrameOffset: number
): AuthoredClip {
  const next = structuredClone(clip);
  for (const sel of selections) {
    const dest = Math.max(0, Math.min(clip.lengthFrames, sel.frame + targetFrameOffset));
    const ch = next.bones[sel.boneName];
    if (!ch) continue;

    const rotSrc = ch.rot.find((k) => k.frame === sel.frame);
    if (rotSrc) {
      ch.rot = ch.rot.filter((k) => k.frame !== dest);
      ch.rot.push({ frame: dest, q: [...rotSrc.q] });
      ch.rot.sort((a, b) => a.frame - b.frame);
    }
    if (ch.pos) {
      const posSrc = ch.pos.find((k) => k.frame === sel.frame);
      if (posSrc) {
        ch.pos = ch.pos.filter((k) => k.frame !== dest);
        ch.pos.push({ frame: dest, v: [...posSrc.v] });
        ch.pos.sort((a, b) => a.frame - b.frame);
      }
    }
  }
  return next;
}

/**
 * Copy frame 0 keys into the last frame (lengthFrames) to make loops seamless.
 */
export function makeLoopMatch(clip: AuthoredClip): AuthoredClip {
  const next = structuredClone(clip);
  const endF = next.lengthFrames;
  for (const ch of Object.values(next.bones)) {
    const r0 = ch.rot.find((k) => k.frame === 0);
    if (r0) {
      ch.rot = ch.rot.filter((k) => k.frame !== endF);
      ch.rot.push({ frame: endF, q: [...r0.q] });
      ch.rot.sort((a, b) => a.frame - b.frame);
    }
    if (ch.pos) {
      const p0 = ch.pos.find((k) => k.frame === 0);
      if (p0) {
        ch.pos = ch.pos.filter((k) => k.frame !== endF);
        ch.pos.push({ frame: endF, v: [...p0.v] });
        ch.pos.sort((a, b) => a.frame - b.frame);
      }
    }
  }
  return next;
}

/**
 * Spherical linear interpolation between two unit quaternions [x, y, z, w].
 */
export function slerpQuatTuple(
  qa: [number, number, number, number],
  qb: [number, number, number, number],
  t: number
): [number, number, number, number] {
  let ax = qa[0], ay = qa[1], az = qa[2], aw = qa[3];
  let bx = qb[0], by = qb[1], bz = qb[2], bw = qb[3];

  let cosHalf = ax * bx + ay * by + az * bz + aw * bw;
  if (cosHalf < 0) {
    bx = -bx; by = -by; bz = -bz; bw = -bw;
    cosHalf = -cosHalf;
  }

  if (cosHalf >= 0.9995) {
    const rx = ax + (bx - ax) * t;
    const ry = ay + (by - ay) * t;
    const rz = az + (bz - az) * t;
    const rw = aw + (bw - aw) * t;
    const len = Math.hypot(rx, ry, rz, rw) || 1;
    return [rx / len, ry / len, rz / len, rw / len];
  }

  const halfTheta = Math.acos(Math.min(1, Math.max(-1, cosHalf)));
  const sinHalf = Math.sqrt(1 - cosHalf * cosHalf);
  const ratioA = Math.sin((1 - t) * halfTheta) / sinHalf;
  const ratioB = Math.sin(t * halfTheta) / sinHalf;
  return [
    ax * ratioA + bx * ratioB,
    ay * ratioA + by * ratioB,
    az * ratioA + bz * ratioB,
    aw * ratioA + bw * ratioB,
  ];
}

/**
 * Sample an AuthoredClip at any frame (supports slerp or stepped) for ghost/onion skinning and scrubbing.
 */
export function sampleAuthoredClipAtFrame(
  clip: AuthoredClip,
  frame: number
): PoseSnapshotMap {
  const out: PoseSnapshotMap = {};
  const clamped = Math.max(0, Math.min(clip.lengthFrames, frame));

  for (const [boneName, ch] of Object.entries(clip.bones)) {
    const rotKeys = ch.rot;
    let q: [number, number, number, number] = [0, 0, 0, 1];
    if (rotKeys.length === 1) {
      q = [...rotKeys[0].q];
    } else if (rotKeys.length > 1) {
      if (clamped <= rotKeys[0].frame) q = [...rotKeys[0].q];
      else if (clamped >= rotKeys[rotKeys.length - 1].frame) q = [...rotKeys[rotKeys.length - 1].q];
      else {
        for (let i = 0; i < rotKeys.length - 1; i++) {
          const a = rotKeys[i];
          const b = rotKeys[i + 1];
          if (clamped >= a.frame && clamped <= b.frame) {
            if (clip.interpolation === 'stepped') {
              q = [...a.q];
            } else {
              const t = (clamped - a.frame) / Math.max(1e-5, b.frame - a.frame);
              q = slerpQuatTuple(a.q, b.q, t);
            }
            break;
          }
        }
      }
    }

    let p: [number, number, number] | undefined;
    if (ch.pos && ch.pos.length > 0) {
      const pk = ch.pos;
      if (pk.length === 1 || clamped <= pk[0].frame) p = [...pk[0].v];
      else if (clamped >= pk[pk.length - 1].frame) p = [...pk[pk.length - 1].v];
      else {
        for (let i = 0; i < pk.length - 1; i++) {
          const a = pk[i];
          const b = pk[i + 1];
          if (clamped >= a.frame && clamped <= b.frame) {
            if (clip.interpolation === 'stepped') p = [...a.v];
            else {
              const t = (clamped - a.frame) / Math.max(1e-5, b.frame - a.frame);
              p = [
                a.v[0] + (b.v[0] - a.v[0]) * t,
                a.v[1] + (b.v[1] - a.v[1]) * t,
                a.v[2] + (b.v[2] - a.v[2]) * t,
              ];
            }
            break;
          }
        }
      }
    }

    out[boneName] = p ? { q, p } : { q };
  }
  return out;
}

/**
 * Insert eased in-between keyframes across all keyed bones using smoothstep timing
 * (useful since Three.js QuaternionKeyframeTrack defaults to linear slerp).
 */
export function insertEaseInBetweens(clip: AuthoredClip, currentFrame: number): AuthoredClip {
  const next = structuredClone(clip);
  for (const ch of Object.values(next.bones)) {
    if (ch.rot.length < 2) continue;
    for (let i = 0; i < ch.rot.length - 1; i++) {
      const a = ch.rot[i];
      const b = ch.rot[i + 1];
      if (currentFrame >= a.frame && currentFrame <= b.frame && b.frame - a.frame >= 4) {
        const midF = Math.round((a.frame + b.frame) / 2);
        if (!ch.rot.some((k) => k.frame === midF)) {
          // Smoothstep slightly biases toward ease-in/out
          const f1 = Math.round(a.frame + (b.frame - a.frame) * 0.25);
          const f2 = Math.round(a.frame + (b.frame - a.frame) * 0.75);
          const q1 = slerpQuatTuple(a.q, b.q, 0.156); // smoothstep(0.25)
          const q2 = slerpQuatTuple(a.q, b.q, 0.844); // smoothstep(0.75)
          if (f1 > a.frame && f1 < b.frame) ch.rot.push({ frame: f1, q: q1 });
          if (f2 > a.frame && f2 < b.frame && f2 !== f1) ch.rot.push({ frame: f2, q: q2 });
          ch.rot.sort((x, y) => x.frame - y.frame);
        }
        break;
      }
    }
  }
  return next;
}

/**
 * Find the left/right counterpart name for a bone across Mesh2Motion, Rigify, and Mixamo conventions.
 */
export function findMirrorBoneName(boneName: string): string {
  if (boneName.endsWith('_l')) return `${boneName.slice(0, -2)}_r`;
  if (boneName.endsWith('_r')) return `${boneName.slice(0, -2)}_l`;
  if (boneName.endsWith('.L')) return `${boneName.slice(0, -2)}.R`;
  if (boneName.endsWith('.R')) return `${boneName.slice(0, -2)}.L`;
  if (/Left/i.test(boneName)) return boneName.replace(/Left/i, 'Right');
  if (/Right/i.test(boneName)) return boneName.replace(/Right/i, 'Left');
  return boneName;
}

/**
 * Mirror a quaternion across the X plane (YZ mirror plane): (x, -y, -z, w).
 */
export function mirrorQuatAcrossX(
  q: [number, number, number, number]
): [number, number, number, number] {
  return [q[0], -q[1], -q[2], q[3]];
}

/**
 * Mirror an entire pose snapshot across Left/Right bones.
 */
export function mirrorPoseSnapshot(pose: PoseSnapshotMap): PoseSnapshotMap {
  const mirrored: PoseSnapshotMap = {};
  for (const [boneName, entry] of Object.entries(pose)) {
    const partner = findMirrorBoneName(boneName);
    const mq = mirrorQuatAcrossX(entry.q);
    const mp: [number, number, number] | undefined = entry.p
      ? [-entry.p[0], entry.p[1], entry.p[2]]
      : undefined;
    mirrored[partner] = mp ? { q: mq, p: mp } : { q: mq };
  }
  return mirrored;
}

/**
 * Undo / Redo Command Stack dedicated to Pose & Keyframe Animator (max 100 steps).
 */
export class AnimatorUndoStack {
  private undoList: AuthoredClip[] = [];
  private redoList: AuthoredClip[] = [];
  private readonly maxDepth = 100;

  public push(snapshot: AuthoredClip) {
    this.undoList.push(structuredClone(snapshot));
    if (this.undoList.length > this.maxDepth) {
      this.undoList.shift();
    }
    this.redoList = [];
  }

  public canUndo(): boolean {
    return this.undoList.length > 0;
  }

  public canRedo(): boolean {
    return this.redoList.length > 0;
  }

  public undo(current: AuthoredClip): AuthoredClip | null {
    const prev = this.undoList.pop();
    if (!prev) return null;
    this.redoList.push(structuredClone(current));
    return prev;
  }

  public redo(current: AuthoredClip): AuthoredClip | null {
    const next = this.redoList.pop();
    if (!next) return null;
    this.undoList.push(structuredClone(current));
    return next;
  }

  public clear() {
    this.undoList = [];
    this.redoList = [];
  }
}

/**
 * Validate imported `.m2m-anim.json` with clear Vietnamese errors and missing-bone warnings.
 */
export function validateAndFilterAnimJson(
  raw: unknown,
  currentRigBones: string[]
): {
  valid: boolean;
  file: AuthoredAnimFile | null;
  errors: string[];
  warnings: string[];
} {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!raw || typeof raw !== 'object') {
    return {
      valid: false,
      file: null,
      errors: ['Tệp .m2m-anim.json không hợp lệ: phải là đối tượng JSON.'],
      warnings: [],
    };
  }

  const obj = raw as Partial<AuthoredAnimFile>;
  if (obj.version !== 1) {
    errors.push(`Phiên bản animation không được hỗ trợ (nhận v${String(obj.version)}, chỉ hỗ trợ v1).`);
  }
  if (!obj.clip || typeof obj.clip !== 'object') {
    errors.push('Thiếu đối tượng "clip" trong tệp JSON.');
  }

  if (errors.length > 0) {
    return { valid: false, file: null, errors, warnings };
  }

  const clip = obj.clip!;
  if (!clip.name || typeof clip.name !== 'string') {
    errors.push('Tên clip không hợp lệ hoặc bị trống.');
  }
  if (typeof clip.lengthFrames !== 'number' || clip.lengthFrames < 1 || clip.lengthFrames > 600) {
    errors.push('Độ dài clip (lengthFrames) phải nằm trong khoảng 1 đến 600 frame.');
  }
  if (!clip.bones || typeof clip.bones !== 'object') {
    errors.push('Thiếu dữ liệu kênh xương (clip.bones).');
  }

  if (errors.length > 0) {
    return { valid: false, file: null, errors, warnings };
  }

  const boneSet = new Set(currentRigBones);
  const filteredBones: AuthoredClip['bones'] = {};

  for (const [boneName, ch] of Object.entries(clip.bones)) {
    if (!boneSet.has(boneName)) {
      warnings.push(`Xương "${boneName}" không tồn tại trên rig hiện tại — đã tự động bỏ qua.`);
      continue;
    }
    const rot: BoneRotKey[] = Array.isArray(ch.rot)
      ? ch.rot.filter(
          (k) =>
            typeof k?.frame === 'number' &&
            Array.isArray(k?.q) &&
            k.q.length === 4
        )
      : [];
    const pos: BonePosKey[] | undefined = Array.isArray(ch.pos)
      ? ch.pos.filter(
          (k) =>
            typeof k?.frame === 'number' &&
            Array.isArray(k?.v) &&
            k.v.length === 3
        )
      : undefined;

    filteredBones[boneName] = pos && pos.length > 0 ? { rot, pos } : { rot };
  }

  return {
    valid: true,
    file: {
      version: 1,
      skeletonType: obj.skeletonType ?? 'human',
      clip: {
        name: clip.name,
        fps: 30,
        lengthFrames: clip.lengthFrames,
        interpolation: clip.interpolation === 'stepped' ? 'stepped' : 'linear',
        bones: filteredBones,
      },
    },
    errors: [],
    warnings,
  };
}
