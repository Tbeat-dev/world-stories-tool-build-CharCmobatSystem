import * as THREE from 'three';
import { normalizeClipName } from '../combat/combatMath';
import { findMirrorBoneName, mirrorQuatAcrossX } from './KeyframeStore';
import type { AuthoredClip } from './types';

/**
 * Converts an AuthoredClip (frame-based @ 30 FPS) into a Three.js AnimationClip
 * with exact `<bone>.quaternion` and `<root>.position` track names matching Mesh2Motion.
 */
export function buildThreeAnimationClip(authored: AuthoredClip): THREE.AnimationClip {
  const fps = authored.fps || 30;
  const duration = Math.max(1 / fps, authored.lengthFrames / fps);
  const tracks: THREE.KeyframeTrack[] = [];
  const interp =
    authored.interpolation === 'stepped'
      ? THREE.InterpolateDiscrete
      : THREE.InterpolateLinear;

  for (const [boneName, channel] of Object.entries(authored.bones)) {
    if (channel.rot && channel.rot.length > 0) {
      const sortedRot = [...channel.rot].sort((a, b) => a.frame - b.frame);
      const times: number[] = [];
      const values: number[] = [];
      for (const k of sortedRot) {
        times.push(k.frame / fps);
        values.push(k.q[0], k.q[1], k.q[2], k.q[3]);
      }
      const track = new THREE.QuaternionKeyframeTrack(
        `${boneName}.quaternion`,
        times,
        values
      );
      track.setInterpolation(interp);
      tracks.push(track);
    }

    if (channel.pos && channel.pos.length > 0) {
      const sortedPos = [...channel.pos].sort((a, b) => a.frame - b.frame);
      const times: number[] = [];
      const values: number[] = [];
      for (const k of sortedPos) {
        times.push(k.frame / fps);
        values.push(k.v[0], k.v[1], k.v[2]);
      }
      const track = new THREE.VectorKeyframeTrack(
        `${boneName}.position`,
        times,
        values
      );
      track.setInterpolation(interp);
      tracks.push(track);
    }
  }

  return new THREE.AnimationClip(normalizeClipName(authored.name), duration, tracks);
}

/**
 * Build a mirrored THREE.AnimationClip (`<name>_mirror`) by swapping Left/Right bone tracks
 * and mirroring quaternion/position across X so authored clips export identically to library clips.
 */
export function buildMirroredThreeAnimationClip(source: THREE.AnimationClip): THREE.AnimationClip {
  const norm = normalizeClipName(source.name);
  const mirrorName = norm.endsWith('_mirror') ? norm : `${norm}_mirror`;
  const mirroredTracks: THREE.KeyframeTrack[] = [];

  for (const track of source.tracks) {
    const dotIdx = track.name.indexOf('.');
    if (dotIdx <= 0) {
      mirroredTracks.push(track.clone());
      continue;
    }
    const boneName = track.name.slice(0, dotIdx);
    const prop = track.name.slice(dotIdx);
    const partnerBone = findMirrorBoneName(boneName);

    if (track instanceof THREE.QuaternionKeyframeTrack) {
      const vals = new Float32Array(track.values.length);
      for (let i = 0; i < track.values.length; i += 4) {
        const mq = mirrorQuatAcrossX([
          track.values[i],
          track.values[i + 1],
          track.values[i + 2],
          track.values[i + 3],
        ]);
        vals[i] = mq[0];
        vals[i + 1] = mq[1];
        vals[i + 2] = mq[2];
        vals[i + 3] = mq[3];
      }
      const t = new THREE.QuaternionKeyframeTrack(`${partnerBone}${prop}`, Array.from(track.times), Array.from(vals));
      t.setInterpolation(track.getInterpolation());
      mirroredTracks.push(t);
    } else if (track instanceof THREE.VectorKeyframeTrack && prop === '.position') {
      const vals = new Float32Array(track.values.length);
      for (let i = 0; i < track.values.length; i += 3) {
        vals[i] = -track.values[i];
        vals[i + 1] = track.values[i + 1];
        vals[i + 2] = track.values[i + 2];
      }
      const t = new THREE.VectorKeyframeTrack(`${partnerBone}${prop}`, Array.from(track.times), Array.from(vals));
      t.setInterpolation(track.getInterpolation());
      mirroredTracks.push(t);
    } else {
      mirroredTracks.push(track.clone());
    }
  }

  return new THREE.AnimationClip(mirrorName, source.duration, mirroredTracks);
}
