import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { fitImportedModelCapsule } from './ImportedModelCapsule';

describe('uploaded model capsule fitting', () => {
  it('uses precise world bounds, centers in the model parent, and replaces the previous collider', () => {
    const scene = new THREE.Scene();
    const model = new THREE.Group();
    model.name = 'UploadedChibi';
    model.position.set(2, 1, -3);
    model.scale.set(2, 3, 0.5);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 2), new THREE.MeshBasicMaterial());
    mesh.position.set(0.25, 0.5, 0.3);
    model.add(mesh);
    scene.add(model);

    const firstFit = fitImportedModelCapsule(model, model);
    expect(firstFit).not.toBeNull();
    expect(firstFit!.size.toArray()).toEqual([2, 6, 1]);
    expect(firstFit!.radius).toBeCloseTo(0.5);
    expect(firstFit!.halfSegment).toBeCloseTo(2.5);
    expect(firstFit!.mesh.parent).toBe(model);
    expect(firstFit!.mesh.visible).toBe(false);
    expect(firstFit!.mesh.getWorldPosition(new THREE.Vector3()).distanceTo(firstFit!.centerWorld)).toBeLessThan(1e-6);

    model.scale.set(1, 1, 1);
    const secondFit = fitImportedModelCapsule(model, model, firstFit!.mesh);
    expect(secondFit).not.toBeNull();
    expect(firstFit!.mesh.parent).toBeNull();
    expect(secondFit!.mesh.parent).toBe(model);
    expect(model.children.filter((child) => child.userData.isImportedModelCollider)).toHaveLength(1);

    const nextModel = new THREE.Group();
    nextModel.add(new THREE.Mesh(new THREE.BoxGeometry(0.4, 1.8, 0.3), new THREE.MeshBasicMaterial()));
    const thirdFit = fitImportedModelCapsule(nextModel, nextModel, secondFit!.mesh);
    expect(thirdFit).not.toBeNull();
    expect(secondFit!.mesh.parent).toBeNull();
    expect(model.children.some((child) => child.userData.isImportedModelCollider)).toBe(false);
    expect(nextModel.children.filter((child) => child.userData.isImportedModelCollider)).toHaveLength(1);
  });

  it('ignores detached weapon meshes and uses the narrower horizontal bounds for radius', () => {
    const model = new THREE.Group();
    model.name = 'WeaponTest';
    const body = new THREE.Mesh(new THREE.BoxGeometry(2, 6, 4), new THREE.MeshBasicMaterial());
    body.name = 'Body';
    const weapon = new THREE.Mesh(new THREE.BoxGeometry(40, 1, 1), new THREE.MeshBasicMaterial());
    weapon.name = 'Sword';
    weapon.position.x = 30;
    weapon.userData.excludeFromImportedBounds = true;
    model.add(body, weapon);

    const fit = fitImportedModelCapsule(model, model);

    expect(fit).not.toBeNull();
    expect(fit!.size.toArray()).toEqual([2, 6, 4]);
    expect(fit!.radius).toBeCloseTo(1);
    expect(fit!.halfSegment).toBeCloseTo(2);
    expect(weapon.parent).toBe(model);
    expect(fit!.mesh.position.x).toBeCloseTo(0);
  });
});
