import * as THREE from 'three';

export const DEFAULT_MIN_ANIMATION_BONES = 15;

export interface RigValidationResult {
  valid: boolean;
  skinnedMeshCount: number;
  boneCount: number;
  bones: THREE.Bone[];
}

/** A usable animation rig must skin a mesh and have enough real bones to animate a character. */
export function inspectAnimationRig(
  model: THREE.Object3D,
  minimumBones = DEFAULT_MIN_ANIMATION_BONES
): RigValidationResult {
  let skinnedMeshCount = 0;
  const bones = new Set<THREE.Bone>();
  model.traverse((object) => {
    const mesh = object as THREE.SkinnedMesh;
    if (!mesh.isSkinnedMesh) return;
    skinnedMeshCount++;
    for (const bone of mesh.skeleton.bones) bones.add(bone);
  });
  const boneList = [...bones];
  return {
    valid: skinnedMeshCount > 0 && boneList.length >= minimumBones,
    skinnedMeshCount,
    boneCount: boneList.length,
    bones: boneList,
  };
}

export function hasValidRig(model: THREE.Object3D, minimumBones = DEFAULT_MIN_ANIMATION_BONES) {
  return inspectAnimationRig(model, minimumBones).valid;
}
