import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  describeClipTrackCompatibility,
  normBoneName,
  remapAnimationTracksToSkeleton,
} from './BoneNameUtils';

describe('bone name normalization and animation remapping', () => {
  it('normalizes Mixamo, separators, and punctuation consistently', () => {
    expect(normBoneName('mixamorig:Hand_R')).toBe('handr');
    expect(normBoneName('DEF-hand.R')).toBe('defhandr');
  });

  it('renames tracks to actual skeleton names, drops unmatched tracks, and warns below 50%', () => {
    const root = new THREE.Bone();
    root.name = 'root';
    const rightHand = new THREE.Bone();
    rightHand.name = 'mixamorig:RightHand';
    root.add(rightHand);
    const skeleton = new THREE.Skeleton([root, rightHand]);
    const clip = new THREE.AnimationClip('Attack', 1, [
      new THREE.QuaternionKeyframeTrack('DEF-hand.R.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0, 1]),
      new THREE.VectorKeyframeTrack('MissingBone.position', [0, 1], [0, 0, 0, 1, 0, 0]),
      new THREE.VectorKeyframeTrack('AnotherMissing.scale', [0, 1], [1, 1, 1, 1, 1, 1]),
    ]);

    const diagnostics = remapAnimationTracksToSkeleton(skeleton, [clip]);

    expect(clip.tracks.map((track) => track.name)).toEqual(['mixamorig:RightHand.quaternion']);
    expect(diagnostics[0]).toMatchObject({ totalTrackCount: 3, matchedTrackCount: 1 });
    expect(diagnostics[0].unmatchedTrackNames).toEqual(['MissingBone.position', 'AnotherMissing.scale']);
    expect(describeClipTrackCompatibility(diagnostics)[0]).toContain('Rig không tương thích: 1/3 track khớp');
    expect(describeClipTrackCompatibility(diagnostics)[0]).toContain('Rig Editor');
  });
});
