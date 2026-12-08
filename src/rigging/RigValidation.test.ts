import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { hasValidRig, inspectAnimationRig } from './RigValidation';

function makeSkinnedModel(boneCount: number) {
  const root = new THREE.Group();
  const bones: THREE.Bone[] = [];
  let parent: THREE.Bone | THREE.Group = root;
  for (let index = 0; index < boneCount; index++) {
    const bone = new THREE.Bone();
    bone.name = `bone_${index}`;
    parent.add(bone);
    bones.push(bone);
    parent = bone;
  }
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  const vertexCount = geometry.getAttribute('position').count;
  const skinIndices = new Uint16Array(vertexCount * 4);
  const skinWeights = new Float32Array(vertexCount * 4);
  for (let index = 0; index < vertexCount; index++) skinWeights[index * 4] = 1;
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));
  const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshBasicMaterial());
  mesh.name = 'Body';
  mesh.bind(new THREE.Skeleton(bones));
  root.add(mesh);
  return root;
}

describe('uploaded model animation rig validation', () => {
  it('rejects raw meshes and rigs with fewer than fifteen bones by default', () => {
    const rawMesh = new THREE.Group();
    rawMesh.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()));
    expect(inspectAnimationRig(rawMesh)).toMatchObject({ valid: false, skinnedMeshCount: 0, boneCount: 0 });
    expect(hasValidRig(makeSkinnedModel(14))).toBe(false);
  });

  it('accepts a skinned rig at fifteen bones and allows the Chibi threshold to be lowered', () => {
    expect(hasValidRig(makeSkinnedModel(15))).toBe(true);
    expect(hasValidRig(makeSkinnedModel(14), 14)).toBe(true);
  });
});
