import * as THREE from 'three';
import type { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import {
  findMirrorBoneName,
  isRootTranslatableBone,
  mirrorPoseSnapshot,
  mirrorQuatAcrossX,
} from './KeyframeStore';
import { resolveHumanLimbChain, solveTwoBoneLimbIK } from './LimbIKSolver';
import type { IkLimbId, IkLimbToggleState, PoseSnapshotMap } from './types';

interface JointMarker {
  bone: THREE.Bone;
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
}

interface IkHandleEntry {
  limbId: IkLimbId;
  targetObj: THREE.Object3D;
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
}

/**
 * Manages interactive bone posing (FK + optional 2-bone human IK),
 * viewport joint picking, symmetry mirroring, and onion-skin ghost poses.
 */
export class PoseController {
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private domElement: HTMLElement;
  private transformControls: TransformControls;
  private skeleton: THREE.Skeleton;
  private bindPose: PoseSnapshotMap = {};

  private active = false;
  private selectedBoneName: string | null = null;
  private selectedIkLimb: IkLimbId | null = null;
  private symmetryEnabled = false;
  private skeletonType = 'human';

  private markersGroup = new THREE.Group();
  private jointMarkers: JointMarker[] = [];
  private ikHandlesGroup = new THREE.Group();
  private ikHandles = new Map<IkLimbId, IkHandleEntry>();
  private ikToggles: IkLimbToggleState = {
    arm_l: false,
    arm_r: false,
    leg_l: false,
    leg_r: false,
    pinFeet: false,
  };
  private pinnedFootPos: Partial<Record<'leg_l' | 'leg_r', THREE.Vector3>> = {};

  // Onion-skin ghost line helpers (prev key = cyan, next key = amber)
  private prevGhostGroup = new THREE.Group();
  private nextGhostGroup = new THREE.Group();
  private onionSkinEnabled = false;

  private raycaster = new THREE.Raycaster();
  private pointerNdc = new THREE.Vector2();
  private pointerDownPos = new THREE.Vector2();

  private onBoneSelected: (boneName: string | null) => void;
  private onBoneTransformed: (boneName: string, bakedBones?: string[]) => void;

  constructor(params: {
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    domElement: HTMLElement;
    transformControls: TransformControls;
    skeleton: THREE.Skeleton;
    onBoneSelected: (boneName: string | null) => void;
    onBoneTransformed: (boneName: string, bakedBones?: string[]) => void;
  }) {
    this.scene = params.scene;
    this.camera = params.camera;
    this.domElement = params.domElement;
    this.transformControls = params.transformControls;
    this.skeleton = params.skeleton;
    this.onBoneSelected = params.onBoneSelected;
    this.onBoneTransformed = params.onBoneTransformed;

    this.markersGroup.name = 'AnimatorJointMarkers';
    this.markersGroup.visible = false;
    this.scene.add(this.markersGroup);

    this.ikHandlesGroup.name = 'AnimatorIkHandles';
    this.ikHandlesGroup.visible = false;
    this.scene.add(this.ikHandlesGroup);

    this.prevGhostGroup.name = 'AnimatorOnionPrev';
    this.nextGhostGroup.name = 'AnimatorOnionNext';
    this.prevGhostGroup.visible = false;
    this.nextGhostGroup.visible = false;
    this.scene.add(this.prevGhostGroup, this.nextGhostGroup);

    this.captureBindPose();
    this.rebuildMarkers();
    this.rebuildIkHandles();
  }

  public setSkeleton(skeleton: THREE.Skeleton, skeletonType = 'human') {
    this.skeleton = skeleton;
    this.skeletonType = skeletonType;
    this.selectedBoneName = null;
    this.selectedIkLimb = null;
    this.captureBindPose();
    this.rebuildMarkers();
    this.rebuildIkHandles();
  }

  public captureBindPose() {
    this.bindPose = {};
    for (const b of this.skeleton.bones) {
      this.bindPose[b.name] = {
        q: [b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w],
        ...(isRootTranslatableBone(b.name)
          ? { p: [b.position.x, b.position.y, b.position.z] }
          : {}),
      };
    }
  }

  public getBindPose(): PoseSnapshotMap {
    return structuredClone(this.bindPose);
  }

  public getCurrentPoseSnapshot(): PoseSnapshotMap {
    const out: PoseSnapshotMap = {};
    for (const b of this.skeleton.bones) {
      out[b.name] = {
        q: [b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w],
        ...(isRootTranslatableBone(b.name)
          ? { p: [b.position.x, b.position.y, b.position.z] }
          : {}),
      };
    }
    return out;
  }

  public applyPoseSnapshot(pose: PoseSnapshotMap) {
    for (const b of this.skeleton.bones) {
      const entry = pose[b.name];
      if (!entry) continue;
      b.quaternion.set(entry.q[0], entry.q[1], entry.q[2], entry.q[3]).normalize();
      if (entry.p && isRootTranslatableBone(b.name)) {
        b.position.set(entry.p[0], entry.p[1], entry.p[2]);
      }
    }
    this.skeleton.bones[0]?.updateMatrixWorld(true);
    this.syncMarkersAndIkToSkeleton();
  }

  public resetSelectedBone(boneName: string) {
    const b = this.skeleton.bones.find((x) => x.name === boneName);
    const bind = this.bindPose[boneName];
    if (!b || !bind) return;
    b.quaternion.set(bind.q[0], bind.q[1], bind.q[2], bind.q[3]);
    if (bind.p && isRootTranslatableBone(boneName)) {
      b.position.set(bind.p[0], bind.p[1], bind.p[2]);
    }
    b.updateMatrixWorld(true);
    this.syncMarkersAndIkToSkeleton();
  }

  public resetWholePose() {
    this.applyPoseSnapshot(this.bindPose);
  }

  public mirrorCurrentPose() {
    const curr = this.getCurrentPoseSnapshot();
    const mirrored = mirrorPoseSnapshot(curr);
    this.applyPoseSnapshot(mirrored);
  }

  public setSymmetry(enabled: boolean) {
    this.symmetryEnabled = enabled;
  }

  public setOnionSkin(enabled: boolean) {
    this.onionSkinEnabled = enabled;
    this.prevGhostGroup.visible = this.active && enabled;
    this.nextGhostGroup.visible = this.active && enabled;
  }

  public updateOnionSkinPoses(prevPose: PoseSnapshotMap | null, nextPose: PoseSnapshotMap | null) {
    if (!this.onionSkinEnabled || !this.active) {
      this.prevGhostGroup.visible = false;
      this.nextGhostGroup.visible = false;
      return;
    }
    this.renderGhostSkeleton(this.prevGhostGroup, prevPose, 0x38bdf8);
    this.renderGhostSkeleton(this.nextGhostGroup, nextPose, 0xf59e0b);
  }

  private renderGhostSkeleton(
    group: THREE.Group,
    pose: PoseSnapshotMap | null,
    colorHex: number
  ) {
    while (group.children.length > 0) {
      const child = group.children[0] as THREE.LineSegments;
      group.remove(child);
      child.geometry?.dispose();
      (child.material as THREE.Material)?.dispose();
    }

    if (!pose) {
      group.visible = false;
      return;
    }

    // Temporarily sample world bone positions without leaving live bones modified
    const saved = this.getCurrentPoseSnapshot();
    this.applyPoseSnapshot(pose);
    this.skeleton.bones[0]?.updateMatrixWorld(true);

    const pts: number[] = [];
    const pa = new THREE.Vector3();
    const pb = new THREE.Vector3();
    for (const b of this.skeleton.bones) {
      if (b.parent && (b.parent as THREE.Bone).isBone) {
        pa.setFromMatrixPosition(b.parent.matrixWorld);
        pb.setFromMatrixPosition(b.matrixWorld);
        pts.push(pa.x, pa.y, pa.z, pb.x, pb.y, pb.z);
      }
    }

    this.applyPoseSnapshot(saved);

    if (pts.length > 0) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      const mat = new THREE.LineBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: 0.35,
        depthTest: false,
      });
      const lines = new THREE.LineSegments(geo, mat);
      lines.renderOrder = 990;
      group.add(lines);
      group.visible = true;
    } else {
      group.visible = false;
    }
  }

  public setIkToggles(next: IkLimbToggleState) {
    this.ikToggles = { ...next };
    if (next.pinFeet) {
      for (const legId of ['leg_l', 'leg_r'] as const) {
        const chain = resolveHumanLimbChain(this.skeleton, legId);
        if (chain) {
          chain.end.updateWorldMatrix(true, false);
          this.pinnedFootPos[legId] = new THREE.Vector3().setFromMatrixPosition(
            chain.end.matrixWorld
          );
        }
      }
    } else {
      this.pinnedFootPos = {};
    }
    this.syncIkHandleVisibility();
  }

  public enter() {
    if (this.active) return;
    this.active = true;
    this.markersGroup.visible = true;
    this.syncIkHandleVisibility();
    this.syncMarkersAndIkToSkeleton();
    this.domElement.addEventListener('pointerdown', this.handlePointerDown);
    this.domElement.addEventListener('pointerup', this.handlePointerUp);
    this.transformControls.addEventListener('objectChange', this.handleTransformObjectChange);
  }

  public exit() {
    if (!this.active) return;
    this.active = false;
    this.markersGroup.visible = false;
    this.ikHandlesGroup.visible = false;
    this.prevGhostGroup.visible = false;
    this.nextGhostGroup.visible = false;
    this.transformControls.detach();
    this.domElement.removeEventListener('pointerdown', this.handlePointerDown);
    this.domElement.removeEventListener('pointerup', this.handlePointerUp);
    this.transformControls.removeEventListener('objectChange', this.handleTransformObjectChange);
  }

  public selectBone(boneName: string | null, mode: 'rotate' | 'translate' = 'rotate') {
    this.selectedIkLimb = null;
    this.selectedBoneName = boneName;

    for (const jm of this.jointMarkers) {
      const isSel = jm.bone.name === boneName;
      jm.mat.color.setHex(isSel ? 0xf59e0b : 0x38bdf8);
      jm.mesh.scale.setScalar(isSel ? 1.45 : 1.0);
    }

    if (!boneName || !this.active) {
      this.transformControls.detach();
      return;
    }

    const bone = this.skeleton.bones.find((b) => b.name === boneName);
    if (!bone) {
      this.transformControls.detach();
      return;
    }

    const effectiveMode =
      mode === 'translate' && isRootTranslatableBone(boneName) ? 'translate' : 'rotate';
    this.transformControls.setMode(effectiveMode);
    this.transformControls.setSpace(effectiveMode === 'rotate' ? 'local' : 'world');
    this.transformControls.attach(bone);
  }

  public selectIkHandle(limbId: IkLimbId) {
    if (this.skeletonType !== 'human' || !this.active) return;
    const entry = this.ikHandles.get(limbId);
    if (!entry) return;
    this.selectedBoneName = null;
    this.selectedIkLimb = limbId;
    this.syncMarkersAndIkToSkeleton();
    this.transformControls.setMode('translate');
    this.transformControls.setSpace('world');
    this.transformControls.attach(entry.targetObj);
  }

  public setTransformMode(mode: 'rotate' | 'translate') {
    if (this.selectedIkLimb) {
      this.transformControls.setMode('translate');
      return;
    }
    if (!this.selectedBoneName) return;
    if (mode === 'translate' && !isRootTranslatableBone(this.selectedBoneName)) {
      return;
    }
    this.transformControls.setMode(mode);
    this.transformControls.setSpace(mode === 'rotate' ? 'local' : 'world');
  }

  public tickSync() {
    if (!this.active) return;
    // Enforce pinned feet if active
    if (this.ikToggles.pinFeet) {
      for (const legId of ['leg_l', 'leg_r'] as const) {
        const pinned = this.pinnedFootPos[legId];
        if (!pinned) continue;
        const chain = resolveHumanLimbChain(this.skeleton, legId);
        if (chain) {
          solveTwoBoneLimbIK(chain, pinned);
        }
      }
    }
    this.syncMarkersAndIkToSkeleton();
  }

  private handleTransformObjectChange = () => {
    if (!this.active) return;

    // Case 1: IK Handle Dragged -> Solve 2-bone limb & notify baked FK bones
    if (this.selectedIkLimb) {
      const entry = this.ikHandles.get(this.selectedIkLimb);
      const chain = resolveHumanLimbChain(this.skeleton, this.selectedIkLimb);
      if (entry && chain) {
        solveTwoBoneLimbIK(chain, entry.targetObj.position);
        this.syncMarkersAndIkToSkeleton(this.selectedIkLimb);
        this.onBoneTransformed(chain.end.name, [chain.upper.name, chain.lower.name]);
      }
      return;
    }

    // Case 2: FK Bone Dragged
    if (this.selectedBoneName) {
      const bone = this.skeleton.bones.find((b) => b.name === this.selectedBoneName);
      if (!bone) return;

      const changed: string[] = [bone.name];
      if (this.symmetryEnabled) {
        const partnerName = findMirrorBoneName(bone.name);
        if (partnerName !== bone.name) {
          const partner = this.skeleton.bones.find((b) => b.name === partnerName);
          if (partner) {
            const mq = mirrorQuatAcrossX([
              bone.quaternion.x,
              bone.quaternion.y,
              bone.quaternion.z,
              bone.quaternion.w,
            ]);
            partner.quaternion.set(mq[0], mq[1], mq[2], mq[3]);
            changed.push(partner.name);
          }
        }
      }
      this.skeleton.bones[0]?.updateMatrixWorld(true);
      this.syncMarkersAndIkToSkeleton();
      this.onBoneTransformed(bone.name, changed);
    }
  };

  private handlePointerDown = (e: PointerEvent) => {
    this.pointerDownPos.set(e.clientX, e.clientY);
  };

  private handlePointerUp = (e: PointerEvent) => {
    if (!this.active || this.transformControls.dragging) return;
    if (Math.hypot(e.clientX - this.pointerDownPos.x, e.clientY - this.pointerDownPos.y) > 5) {
      return; // Was an orbit drag, not a click
    }

    const rect = this.domElement.getBoundingClientRect();
    this.pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);

    // Check IK handles first if visible
    if (this.ikHandlesGroup.visible) {
      const visibleIkMeshes = Array.from(this.ikHandles.values())
        .filter((h) => h.mesh.visible)
        .map((h) => h.mesh);
      const ikHits = this.raycaster.intersectObjects(visibleIkMeshes, false);
      if (ikHits.length > 0) {
        const limbId = ikHits[0].object.userData.ikLimbId as IkLimbId;
        this.selectIkHandle(limbId);
        return;
      }
    }

    // Check Joint picking spheres
    const hitList = this.raycaster.intersectObjects(
      this.jointMarkers.map((m) => m.mesh),
      false
    );
    if (hitList.length > 0) {
      const boneName = hitList[0].object.userData.boneName as string;
      this.selectBone(boneName, 'rotate');
      this.onBoneSelected(boneName);
    }
  };

  private rebuildMarkers() {
    for (const jm of this.jointMarkers) {
      this.markersGroup.remove(jm.mesh);
      jm.mesh.geometry.dispose();
      jm.mat.dispose();
    }
    this.jointMarkers = [];

    const sphereGeo = new THREE.SphereGeometry(0.032, 10, 8);
    for (const bone of this.skeleton.bones) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        depthTest: false,
        transparent: true,
        opacity: 0.88,
      });
      const mesh = new THREE.Mesh(sphereGeo, mat);
      mesh.renderOrder = 995;
      mesh.userData = { is_combat_gizmo: true, boneName: bone.name };
      this.markersGroup.add(mesh);
      this.jointMarkers.push({ bone, mesh, mat });
    }
    this.syncMarkersAndIkToSkeleton();
  }

  private rebuildIkHandles() {
    for (const entry of this.ikHandles.values()) {
      this.ikHandlesGroup.remove(entry.targetObj);
      entry.mesh.geometry.dispose();
      entry.mat.dispose();
    }
    this.ikHandles.clear();

    const limbs: IkLimbId[] = ['arm_l', 'arm_r', 'leg_l', 'leg_r'];
    const boxGeo = new THREE.BoxGeometry(0.085, 0.085, 0.085);

    for (const limbId of limbs) {
      const targetObj = new THREE.Object3D();
      targetObj.name = `IK_Handle_${limbId}`;
      const mat = new THREE.MeshBasicMaterial({
        color: 0x10b981,
        wireframe: true,
        depthTest: false,
      });
      const mesh = new THREE.Mesh(boxGeo, mat);
      mesh.renderOrder = 998;
      mesh.userData = { is_combat_gizmo: true, ikLimbId: limbId };
      targetObj.add(mesh);
      this.ikHandlesGroup.add(targetObj);
      this.ikHandles.set(limbId, { limbId, targetObj, mesh, mat });
    }
    this.syncIkHandleVisibility();
  }

  private syncIkHandleVisibility() {
    const showGroup =
      this.active &&
      this.skeletonType === 'human' &&
      (this.ikToggles.arm_l ||
        this.ikToggles.arm_r ||
        this.ikToggles.leg_l ||
        this.ikToggles.leg_r);

    this.ikHandlesGroup.visible = showGroup;
    for (const [id, entry] of this.ikHandles.entries()) {
      entry.mesh.visible = Boolean(this.ikToggles[id]);
    }
  }

  private syncMarkersAndIkToSkeleton(skipIkId?: IkLimbId) {
    const pos = new THREE.Vector3();
    for (const jm of this.jointMarkers) {
      jm.bone.updateWorldMatrix(true, false);
      pos.setFromMatrixPosition(jm.bone.matrixWorld);
      jm.mesh.position.copy(pos);
    }

    for (const [id, entry] of this.ikHandles.entries()) {
      if (id === skipIkId) continue;
      const chain = resolveHumanLimbChain(this.skeleton, id);
      if (chain) {
        chain.end.updateWorldMatrix(true, false);
        pos.setFromMatrixPosition(chain.end.matrixWorld);
        entry.targetObj.position.copy(pos);
      }
    }
  }

  public dispose() {
    this.exit();
    for (const jm of this.jointMarkers) {
      this.markersGroup.remove(jm.mesh);
      jm.mesh.geometry.dispose();
      jm.mat.dispose();
    }
    this.jointMarkers = [];
    this.scene.remove(this.markersGroup);

    for (const entry of this.ikHandles.values()) {
      this.ikHandlesGroup.remove(entry.targetObj);
      entry.mesh.geometry.dispose();
      entry.mat.dispose();
    }
    this.ikHandles.clear();
    this.scene.remove(this.ikHandlesGroup);
    for (const g of [this.prevGhostGroup, this.nextGhostGroup]) {
      while (g.children.length > 0) {
        const child = g.children[0] as THREE.LineSegments;
        g.remove(child);
        child.geometry?.dispose();
        (child.material as THREE.Material)?.dispose();
      }
    }
    this.scene.remove(this.prevGhostGroup, this.nextGhostGroup);
  }
}
