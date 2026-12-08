import * as THREE from 'three';

export interface ImportedModelCapsuleFit {
  mesh: THREE.Mesh<THREE.CapsuleGeometry, THREE.MeshBasicMaterial>;
  bounds: THREE.Box3;
  size: THREE.Vector3;
  radius: number;
  halfSegment: number;
  centerWorld: THREE.Vector3;
}

/** Fit an invisible collision capsule around an imported model in world space. */
export function fitImportedModelCapsule(
  model: THREE.Object3D,
  parent: THREE.Object3D,
  previous?: THREE.Mesh | null
): ImportedModelCapsuleFit | null {
  if (previous) {
    previous.removeFromParent();
    previous.geometry.dispose();
    const materials = Array.isArray(previous.material) ? previous.material : [previous.material];
    for (const material of materials) material.dispose();
  }

  model.updateMatrixWorld(true);
  model.traverse((object) => {
    const skinnedMesh = object as THREE.SkinnedMesh;
    if (skinnedMesh.isSkinnedMesh) skinnedMesh.skeleton.update();
  });
  model.updateMatrixWorld(true);
  parent.updateMatrixWorld(true);
  const excludedMeshes: { object: THREE.Object3D; parent: THREE.Object3D }[] = [];
  model.traverse((object) => {
    if (!object.userData?.excludeFromImportedBounds || !object.parent) return;
    excludedMeshes.push({ object, parent: object.parent });
  });
  for (const { object } of excludedMeshes) object.removeFromParent();
  const bounds = new THREE.Box3().setFromObject(model, true);
  for (const { object, parent: originalParent } of excludedMeshes) originalParent.add(object);
  model.updateMatrixWorld(true);
  if (bounds.isEmpty()) return null;

  const size = bounds.getSize(new THREE.Vector3());
  const height = size.y;
  const radius = Math.min(Math.min(size.x, size.z) / 2, height * 0.22);
  if (!(height > 0) || !(radius > 0)) return null;

  const halfSegment = Math.max(height / 2 - radius, 0);
  const centerWorld = bounds.getCenter(new THREE.Vector3());
  const centerLocal = parent.worldToLocal(centerWorld.clone());
  const parentWorldScale = parent.getWorldScale(new THREE.Vector3());
  const mesh = new THREE.Mesh(
    new THREE.CapsuleGeometry(radius, halfSegment * 2, 6, 12),
    new THREE.MeshBasicMaterial({ visible: false })
  );
  mesh.name = `${model.name || 'ImportedModel'}_ColliderCapsule`;
  mesh.position.copy(centerLocal);
  mesh.scale.set(
    1 / Math.max(Math.abs(parentWorldScale.x), 1e-8),
    1 / Math.max(Math.abs(parentWorldScale.y), 1e-8),
    1 / Math.max(Math.abs(parentWorldScale.z), 1e-8)
  );
  mesh.visible = false;
  mesh.frustumCulled = false;
  mesh.userData.isImportedModelCollider = true;
  mesh.userData.is_combat_gizmo = true;
  mesh.userData.modelUuid = model.uuid;
  mesh.userData.radius = radius;
  mesh.userData.halfSegment = halfSegment;
  parent.add(mesh);
  parent.updateMatrixWorld(true);

  return { mesh, bounds, size, radius, halfSegment, centerWorld };
}
