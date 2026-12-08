import type * as THREE from 'three';

/** Normalize imported bone names shared by weapon sockets and animation tracks. */
export function normBoneName(name: string): string {
  return name
    .toLowerCase()
    .replace(/^mixamorig:?/, '')
    .replace(/[:_]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

function canonicalHandName(name: string) {
  const normalized = normBoneName(name);
  if (normalized.endsWith('righthand') || (normalized.endsWith('handr') && !normalized.includes('lefthand'))) {
    return 'handr';
  }
  if (normalized.endsWith('lefthand') || (normalized.endsWith('handl') && !normalized.includes('righthand'))) {
    return 'handl';
  }
  return normalized;
}

export function boneNamesMatch(left: string, right: string) {
  return canonicalHandName(left) === canonicalHandName(right);
}

export interface ClipTrackRemapDiagnostic {
  clipName: string;
  totalTrackCount: number;
  matchedTrackCount: number;
  unmatchedTrackNames: string[];
}

function getTrackBoneName(trackName: string): { boneName: string; property: string } | null {
  const propertySeparator = trackName.lastIndexOf('.');
  if (propertySeparator <= 0) return null;

  const nodePath = trackName.slice(0, propertySeparator);
  const property = trackName.slice(propertySeparator + 1);
  const boneName = nodePath.split(/[|/]/).pop()?.replace(/^['"]|['"]$/g, '') ?? '';
  return boneName ? { boneName, property } : null;
}

export function findBoneForAnimationTrack(
  skeleton: THREE.Skeleton,
  trackName: string
): THREE.Bone | null {
  const trackPath = getTrackBoneName(trackName);
  if (!trackPath) return null;
  return skeleton.bones.find((bone) => boneNamesMatch(bone.name, trackPath.boneName)) ?? null;
}

/** Rename tracks to the actual rig names and remove tracks with no matching bone. */
export function remapAnimationTracksToSkeleton(
  skeleton: THREE.Skeleton,
  clips: THREE.AnimationClip[]
): ClipTrackRemapDiagnostic[] {
  return clips.map((clip) => {
    const unmatchedTrackNames: string[] = [];
    const retainedTracks: THREE.KeyframeTrack[] = [];
    const totalTrackCount = clip.tracks.length;
    let matchedTrackCount = 0;

    for (const track of clip.tracks) {
      const trackPath = getTrackBoneName(track.name);
      const bone = findBoneForAnimationTrack(skeleton, track.name);
      if (!trackPath || !bone) {
        unmatchedTrackNames.push(track.name);
        continue;
      }

      track.name = `${bone.name}.${trackPath.property}`;
      retainedTracks.push(track);
      matchedTrackCount++;
    }

    clip.tracks = retainedTracks;
    return {
      clipName: clip.name,
      totalTrackCount,
      matchedTrackCount,
      unmatchedTrackNames,
    };
  });
}

export function describeClipTrackCompatibility(
  diagnostics: ClipTrackRemapDiagnostic[]
): string[] {
  return diagnostics
    .filter((diagnostic) =>
      diagnostic.totalTrackCount > 0 &&
      diagnostic.matchedTrackCount / diagnostic.totalTrackCount < 0.5
    )
    .map((diagnostic) =>
      `Rig không tương thích: ${diagnostic.matchedTrackCount}/${diagnostic.totalTrackCount} track khớp ` +
      `(clip "${diagnostic.clipName}"). Gợi ý mở Rig Editor để căn chỉnh xương.`
    );
}
