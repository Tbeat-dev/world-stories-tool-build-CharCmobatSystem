import * as THREE from 'three';
import { getMirroredClipName, isRootMotionClip, normalizeClipName } from '../combat/combatMath';
import { buildMirroredThreeAnimationClip } from '../animator/ClipBuilder';
import { isRootTranslatableBone, makeLoopMatch, slerpQuatTuple } from '../animator/KeyframeStore';
import type { AuthoredClip, PoseSnapshotMap } from '../animator/types';
import type { EditList } from './types';

/**
 * Resolve a THREE.AnimationClip by name, generating `_mirror` automatically from the base clip if needed.
 */
export function resolveLibraryClipOrMirror(
  clipName: string,
  libraryClips: THREE.AnimationClip[]
): THREE.AnimationClip | null {
  const norm = normalizeClipName(clipName);
  const direct = libraryClips.find((c) => normalizeClipName(c.name) === norm);
  if (direct) return direct;

  if (norm.endsWith('_mirror')) {
    const baseName = norm.slice(0, -'_mirror'.length);
    const baseClip = libraryClips.find((c) => normalizeClipName(c.name) === baseName);
    if (baseClip) {
      const mirrored = buildMirroredThreeAnimationClip(baseClip);
      mirrored.name = getMirroredClipName(baseName);
      return mirrored;
    }
  }
  return null;
}

/**
 * Sample a THREE.AnimationClip at timeSec without needing a WebGL AnimationMixer,
 * returning per-bone quaternions and optional root position.
 */
export function sampleThreeClipPoseAtTime(
  clip: THREE.AnimationClip,
  timeSec: number,
  bindPose: PoseSnapshotMap
): PoseSnapshotMap {
  const pose: PoseSnapshotMap = structuredClone(bindPose);
  const t = Math.max(0, Math.min(clip.duration, timeSec));
  const keepRootPos = isRootMotionClip(clip.name);

  for (const track of clip.tracks) {
    const dotIdx = track.name.indexOf('.');
    if (dotIdx <= 0) continue;
    const boneName = track.name.slice(0, dotIdx);
    const prop = track.name.slice(dotIdx);
    if (!pose[boneName]) {
      pose[boneName] = { q: [0, 0, 0, 1] };
    }

    const interp = track.createInterpolant();
    const res = interp.evaluate(t);

    if (prop === '.quaternion' && res.length >= 4) {
      const len = Math.hypot(res[0], res[1], res[2], res[3]) || 1;
      pose[boneName].q = [res[0] / len, res[1] / len, res[2] / len, res[3] / len];
    } else if (prop === '.position' && res.length >= 3 && (keepRootPos || isRootTranslatableBone(boneName))) {
      pose[boneName].p = [res[0], res[1], res[2]];
    }
  }
  return pose;
}

function lerpPoseSnapshots(a: PoseSnapshotMap, b: PoseSnapshotMap, alpha: number): PoseSnapshotMap {
  const out: PoseSnapshotMap = {};
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  const t = Math.max(0, Math.min(1, alpha));

  for (const boneName of keys) {
    const ea = a[boneName] ?? { q: [0, 0, 0, 1] as [number, number, number, number] };
    const eb = b[boneName] ?? ea;
    const q = slerpQuatTuple(ea.q, eb.q, t);
    let p: [number, number, number] | undefined;
    if (ea.p && eb.p) {
      p = [
        ea.p[0] + (eb.p[0] - ea.p[0]) * t,
        ea.p[1] + (eb.p[1] - ea.p[1]) * t,
        ea.p[2] + (eb.p[2] - ea.p[2]) * t,
      ];
    } else if (ea.p || eb.p) {
      p = [...(ea.p ?? eb.p!)];
    }
    out[boneName] = p ? { q, p } : { q };
  }
  return out;
}

/**
 * Thin redundant collinear quaternion keyframes within angularToleranceDeg
 * while always preserving Frame 0 and the final frame.
 */
export function thinAuthoredClipKeys(
  clip: AuthoredClip,
  angularToleranceDeg = 0.45
): AuthoredClip {
  const next = structuredClone(clip);
  const cosThreshold = Math.cos(((angularToleranceDeg * Math.PI) / 180) * 0.5);

  for (const ch of Object.values(next.bones)) {
    if (ch.rot.length <= 2) continue;
    const kept = [ch.rot[0]];
    for (let i = 1; i < ch.rot.length - 1; i++) {
      const prev = kept[kept.length - 1];
      const curr = ch.rot[i];
      const nextK = ch.rot[i + 1];
      const t = (curr.frame - prev.frame) / Math.max(1, nextK.frame - prev.frame);
      const expected = slerpQuatTuple(prev.q, nextK.q, t);
      const dot = Math.abs(
        curr.q[0] * expected[0] +
          curr.q[1] * expected[1] +
          curr.q[2] * expected[2] +
          curr.q[3] * expected[3]
      );
      if (dot < cosThreshold) {
        kept.push(curr);
      }
    }
    kept.push(ch.rot[ch.rot.length - 1]);
    ch.rot = kept;
  }

  return next;
}

export interface SequencedSegmentSpan {
  clip: string;
  startFrame: number;
  endFrame: number;
  blendFrames: number;
  layer?: 'base' | 'overlay';
}

/**
 * Pure ClipSequencer: samples EditList segments at 30 FPS, crossfades overlaps by slerp/lerp,
 * closes loop if requested, and thins redundant keys into an editable AuthoredClip.
 */
export function bakeEditListToAuthoredClip(params: {
  editList: EditList;
  libraryClips: THREE.AnimationClip[];
  bindPose: PoseSnapshotMap;
  angularToleranceDeg?: number;
}): {
  clip: AuthoredClip;
  spans: SequencedSegmentSpan[];
  warnings: string[];
} {
  const fps = 30;
  const warnings: string[] = [];
  const spans: SequencedSegmentSpan[] = [];

  if (params.editList.segments.length === 0) {
    throw new Error('EditList không có phân đoạn nào để ghép.');
  }

  interface TimelineSeg {
    threeClip: THREE.AnimationClip;
    startSec: number;
    endSec: number;
    from: number;
    speed: number;
    blendInSec: number;
  }

  const timelineSegs: TimelineSeg[] = [];
  let cursorSec = 0;

  for (let i = 0; i < params.editList.segments.length; i++) {
    const seg = params.editList.segments[i];
    const resolved = resolveLibraryClipOrMirror(seg.clip, params.libraryClips);
    if (!resolved) {
      throw new Error(`Không tìm thấy clip "${seg.clip}" trong thư viện.`);
    }
    const segRealDur = Math.max(1 / fps, (seg.to - seg.from) / seg.speed);
    const blendSec = i === 0 ? 0 : Math.min(seg.blend, segRealDur * 0.45, cursorSec * 0.8);
    const startSec = Math.max(0, cursorSec - blendSec);
    const endSec = startSec + segRealDur;

    timelineSegs.push({
      threeClip: resolved,
      startSec,
      endSec,
      from: seg.from,
      speed: seg.speed,
      blendInSec: blendSec,
    });
    spans.push({
      clip: seg.clip,
      startFrame: Math.round(startSec * fps),
      endFrame: Math.round(endSec * fps),
      blendFrames: Math.round(blendSec * fps),
    });
    cursorSec = endSec;
  }

  const totalFrames = Math.max(1, Math.min(600, Math.round(cursorSec * fps)));
  const bones: AuthoredClip['bones'] = {};
  for (const boneName of Object.keys(params.bindPose)) {
    bones[boneName] = {
      rot: [],
      ...(isRootTranslatableBone(boneName) ? { pos: [] } : {}),
    };
  }

  for (let f = 0; f <= totalFrames; f++) {
    const t = f / fps;
    // Find all active segments at time t (at most 2 during crossfade)
    let activeIdx = timelineSegs.findIndex((s) => t >= s.startSec - 1e-6 && t <= s.endSec + 1e-6);
    if (activeIdx < 0) activeIdx = timelineSegs.length - 1;

    const segA = timelineSegs[activeIdx];
    const localTimeA = segA.from + Math.max(0, t - segA.startSec) * segA.speed;
    let pose = sampleThreeClipPoseAtTime(segA.threeClip, localTimeA, params.bindPose);

    // Check if next segment overlaps for crossfade
    const segB = timelineSegs[activeIdx + 1];
    if (segB && t >= segB.startSec - 1e-6) {
      const localTimeB = segB.from + Math.max(0, t - segB.startSec) * segB.speed;
      const poseB = sampleThreeClipPoseAtTime(segB.threeClip, localTimeB, params.bindPose);
      const overlap = Math.max(1e-4, segA.endSec - segB.startSec);
      const alpha = Math.max(0, Math.min(1, (t - segB.startSec) / overlap));
      pose = lerpPoseSnapshots(pose, poseB, alpha);
    }

    for (const [boneName, entry] of Object.entries(pose)) {
      if (!bones[boneName]) {
        bones[boneName] = { rot: [], ...(isRootTranslatableBone(boneName) ? { pos: [] } : {}) };
      }
      bones[boneName].rot.push({ frame: f, q: entry.q });
      if (entry.p && bones[boneName].pos) {
        bones[boneName].pos!.push({ frame: f, v: entry.p });
      }
    }
  }

  let authored: AuthoredClip = {
    name: normalizeClipName(params.editList.name) || 'AI_Sequence',
    fps: 30,
    lengthFrames: totalFrames,
    interpolation: 'linear',
    bones,
  };

  if (params.editList.loop) {
    authored = makeLoopMatch(authored);
  }

  authored = thinAuthoredClipKeys(authored, params.angularToleranceDeg ?? 0.45);
  return { clip: authored, spans, warnings };
}
