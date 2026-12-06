import * as THREE from 'three';
import { mapBoneNameForExport } from './combatMath';
import { PROP_CATALOG } from './RigBuilder';
import type { BoneNamingMode, PropWeaponId, SocketDef, StandardSocketName } from './types';

export enum PropSide {
  Right = 'Right',
  Left = 'Left',
}

/**
 * HandBoneResolver matching Mesh2Motion's naming patterns:
 * handles hand_r, Hand_R, DEF-hand.R, mixamorigRightHand, etc.
 */
export const HandBoneResolver = {
  resolve(skeleton: THREE.Skeleton, side: PropSide): THREE.Bone | null {
    const patterns =
      side === PropSide.Right
        ? [
            /^hand_r$/i,
            /^hand\.r$/i,
            /^def-hand\.r$/i,
            /^mixamorig:?righthand$/i,
            /right.*hand/i,
            /hand.*r$/i,
          ]
        : [
            /^hand_l$/i,
            /^hand\.l$/i,
            /^def-hand\.l$/i,
            /^mixamorig:?lefthand$/i,
            /left.*hand/i,
            /hand.*l$/i,
          ];

    for (const regex of patterns) {
      const match = skeleton.bones.find((b) => regex.test(b.name));
      if (match) return match;
    }
    return null;
  },

  resolveByPatterns(skeleton: THREE.Skeleton, patterns: RegExp[]): THREE.Bone | null {
    for (const regex of patterns) {
      const match = skeleton.bones.find((b) => regex.test(b.name));
      if (match) return match;
    }
    return skeleton.bones[0] ?? null;
  },
};

export class WeaponSockets {
  private skeleton: THREE.Skeleton;
  private socketObjects = new Map<string, THREE.Object3D>();
  private socketGizmos = new Map<string, THREE.Group>();
  private equippedProp: THREE.Group | null = null;
  private equippedPropId: PropWeaponId = 'longsword';
  private boneNaming: BoneNamingMode = 'default';
  private gizmosVisible = true;
  private hasPropWarning = false;

  constructor(skeleton: THREE.Skeleton, boneNaming: BoneNamingMode = 'default') {
    this.skeleton = skeleton;
    this.boneNaming = boneNaming;
    this.autoBuildSockets();
  }

  public setBoneNaming(mode: BoneNamingMode) {
    this.boneNaming = mode;
  }

  public getHasPropWarning(): boolean {
    return this.hasPropWarning;
  }

  public getEquippedPropId(): PropWeaponId {
    return this.equippedPropId;
  }

  public getSocketObject(name: string): THREE.Object3D | null {
    return this.socketObjects.get(name) ?? null;
  }

  public getAllSocketObjects(): Map<string, THREE.Object3D> {
    return this.socketObjects;
  }

  public setGizmosVisible(visible: boolean) {
    this.gizmosVisible = visible;
    for (const g of this.socketGizmos.values()) {
      g.visible = visible;
    }
  }

  private makeGizmoMarker(colorHex: number, size = 0.055): THREE.Group {
    const group = new THREE.Group();
    group.userData.is_combat_gizmo = true;
    const mat = new THREE.MeshBasicMaterial({
      color: colorHex,
      wireframe: true,
      depthTest: false,
    });
    const core = new THREE.Mesh(new THREE.OctahedronGeometry(size, 0), mat);
    core.renderOrder = 999;
    const axes = new THREE.AxesHelper(size * 2.2);
    axes.renderOrder = 999;
    group.add(core, axes);
    group.visible = this.gizmosVisible;
    return group;
  }

  private createOrAttachSocket(
    name: StandardSocketName | string,
    bone: THREE.Bone,
    pos: [number, number, number],
    rot: [number, number, number],
    colorHex: number
  ): THREE.Object3D {
    const existing = this.socketObjects.get(name);
    if (existing && existing.parent) {
      existing.parent.remove(existing);
    }

    const socket = new THREE.Object3D();
    socket.name = name;
    socket.userData.is_combat_socket = true;
    socket.position.set(pos[0], pos[1], pos[2]);
    socket.rotation.set(rot[0], rot[1], rot[2]);
    bone.add(socket);

    const gizmo = this.makeGizmoMarker(colorHex);
    socket.add(gizmo);

    this.socketObjects.set(name, socket);
    this.socketGizmos.set(name, gizmo);
    return socket;
  }

  public autoBuildSockets() {
    const handR = HandBoneResolver.resolve(this.skeleton, PropSide.Right) ?? this.skeleton.bones[0];
    const handL = HandBoneResolver.resolve(this.skeleton, PropSide.Left) ?? this.skeleton.bones[0];
    const chest =
      HandBoneResolver.resolveByPatterns(this.skeleton, [/^chest$/i, /spine2/i, /spine_02/i, /spine/i]) ??
      this.skeleton.bones[0];
    const root =
      HandBoneResolver.resolveByPatterns(this.skeleton, [/^root$/i, /^hips$/i, /mixamorig:?hips/i]) ??
      this.skeleton.bones[0];

    this.createOrAttachSocket('socket_hand_r', handR, [0, -0.05, 0.02], [0, 0, 0], 0xf59e0b);
    this.createOrAttachSocket('socket_hand_l', handL, [0, -0.05, 0.02], [0, 0, 0], 0x38bdf8);
    this.createOrAttachSocket('socket_chest', chest, [0, 0.12, 0.12], [0, 0, 0], 0x10b981);
    this.createOrAttachSocket('socket_root', root, [0, 0, 0], [0, 0, 0], 0xa855f7);

    this.equipWeaponProp(this.equippedPropId);
  }

  /**
   * Equip a weapon from PropCatalog onto socket_hand_r, then compute
   * socket_weapon_base and socket_weapon_tip along the prop's longest bounding box axis.
   */
  public equipWeaponProp(propId: PropWeaponId) {
    this.equippedPropId = propId;
    const handSocket = this.socketObjects.get('socket_hand_r');
    if (!handSocket) return;

    if (this.equippedProp && this.equippedProp.parent) {
      this.equippedProp.parent.remove(this.equippedProp);
      this.disposeObject(this.equippedProp);
      this.equippedProp = null;
    }

    const oldBase = this.socketObjects.get('socket_weapon_base');
    if (oldBase?.parent) oldBase.parent.remove(oldBase);
    const oldTip = this.socketObjects.get('socket_weapon_tip');
    if (oldTip?.parent) oldTip.parent.remove(oldTip);

    if (propId === 'none') {
      this.hasPropWarning = true;
      const handR = HandBoneResolver.resolve(this.skeleton, PropSide.Right) ?? this.skeleton.bones[0];
      this.createOrAttachSocket('socket_weapon_base', handR, [0, -0.06, 0.08], [0, 0, 0], 0xef4444);
      this.createOrAttachSocket('socket_weapon_tip', handR, [0, -0.06, 0.55], [0, 0, 0], 0xf43f5e);
      return;
    }

    this.hasPropWarning = false;
    const item = PROP_CATALOG.find((p) => p.id === propId) ?? PROP_CATALOG[1];
    const propGroup = item.createMesh();
    handSocket.add(propGroup);
    this.equippedProp = propGroup;

    // Measure prop bounding box in propGroup's local space before world transform
    propGroup.updateMatrixWorld(true);
    const localBox = new THREE.Box3();
    propGroup.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        const mesh = child as THREE.Mesh;
        mesh.geometry.computeBoundingBox();
        if (mesh.geometry.boundingBox) {
          const b = mesh.geometry.boundingBox.clone();
          b.applyMatrix4(mesh.matrix);
          localBox.union(b);
        }
      }
    });

    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    localBox.getSize(size);
    localBox.getCenter(center);

    // Longest axis is typically Y inside the prop mesh before propGroup.rotation.x = PI/2
    let basePos: [number, number, number] = [center.x, localBox.min.y + size.y * 0.18, center.z];
    let tipPos: [number, number, number] = [center.x, localBox.max.y, center.z];

    if (size.x > size.y && size.x > size.z) {
      basePos = [localBox.min.x + size.x * 0.15, center.y, center.z];
      tipPos = [localBox.max.x, center.y, center.z];
    } else if (size.z > size.y && size.z > size.x) {
      basePos = [center.x, center.y, localBox.min.z + size.z * 0.15];
      tipPos = [center.x, center.y, localBox.max.z];
    }

    const baseSocket = new THREE.Object3D();
    baseSocket.name = 'socket_weapon_base';
    baseSocket.userData.is_combat_socket = true;
    baseSocket.position.set(basePos[0], basePos[1], basePos[2]);
    propGroup.add(baseSocket);
    baseSocket.add(this.makeGizmoMarker(0xef4444, 0.045));

    const tipSocket = new THREE.Object3D();
    tipSocket.name = 'socket_weapon_tip';
    tipSocket.userData.is_combat_socket = true;
    tipSocket.position.set(tipPos[0], tipPos[1], tipPos[2]);
    propGroup.add(tipSocket);
    tipSocket.add(this.makeGizmoMarker(0xf43f5e, 0.055));

    this.socketObjects.set('socket_weapon_base', baseSocket);
    this.socketObjects.set('socket_weapon_tip', tipSocket);
  }

  /**
   * Rebind a socket onto a different bone from the skeleton.
   */
  public rebindSocketToBone(socketName: string, boneName: string) {
    const socket = this.socketObjects.get(socketName);
    const bone = this.skeleton.bones.find((b) => b.name === boneName);
    if (!socket || !bone) return;
    bone.add(socket);
  }

  public updateSocketTransform(
    socketName: string,
    position: [number, number, number],
    rotation: [number, number, number]
  ) {
    const socket = this.socketObjects.get(socketName);
    if (!socket) return;
    socket.position.set(position[0], position[1], position[2]);
    socket.rotation.set(rotation[0], rotation[1], rotation[2]);
  }

  public applySocketDefs(defs: SocketDef[]) {
    for (const def of defs) {
      const socket = this.socketObjects.get(def.name);
      if (!socket) continue;
      if (
        def.name !== 'socket_weapon_base' &&
        def.name !== 'socket_weapon_tip'
      ) {
        const bone = this.skeleton.bones.find((b) => b.name === def.bone);
        if (bone) {
          bone.add(socket);
        }
      }
      socket.position.set(def.position[0], def.position[1], def.position[2]);
      socket.rotation.set(def.rotation[0], def.rotation[1], def.rotation[2]);
      socket.scale.set(def.scale[0], def.scale[1], def.scale[2]);
    }
  }

  public getParentBoneName(socket: THREE.Object3D): string {
    let curr: THREE.Object3D | null = socket.parent;
    while (curr) {
      if ((curr as THREE.Bone).isBone) return curr.name;
      curr = curr.parent;
    }
    return this.skeleton.bones[0]?.name ?? 'root';
  }

  public exportSocketDefs(): SocketDef[] {
    const result: SocketDef[] = [];
    for (const [name, obj] of this.socketObjects.entries()) {
      const bone = this.getParentBoneName(obj);
      result.push({
        name,
        bone,
        boneExport: mapBoneNameForExport(bone, this.boneNaming),
        position: [
          Number(obj.position.x.toFixed(4)),
          Number(obj.position.y.toFixed(4)),
          Number(obj.position.z.toFixed(4)),
        ],
        rotation: [
          Number(obj.rotation.x.toFixed(4)),
          Number(obj.rotation.y.toFixed(4)),
          Number(obj.rotation.z.toFixed(4)),
        ],
        scale: [
          Number(obj.scale.x.toFixed(4)),
          Number(obj.scale.y.toFixed(4)),
          Number(obj.scale.z.toFixed(4)),
        ],
      });
    }
    return result;
  }

  /**
   * Detect existing `socket_*` nodes when re-importing an exported GLB.
   */
  public adoptSocketsFromImportedRoot(root: THREE.Object3D): string[] {
    const found: string[] = [];
    root.traverse((obj) => {
      if (obj.name.startsWith('socket_')) {
        obj.userData.is_combat_socket = true;
        this.socketObjects.set(obj.name, obj);
        if (!this.socketGizmos.has(obj.name)) {
          const gizmo = this.makeGizmoMarker(0x38bdf8);
          obj.add(gizmo);
          this.socketGizmos.set(obj.name, gizmo);
        }
        found.push(obj.name);
      }
    });
    return found;
  }

  private disposeObject(obj: THREE.Object3D) {
    obj.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      if (mesh.material) {
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of mats) m.dispose();
      }
    });
  }

  public dispose() {
    for (const g of this.socketGizmos.values()) {
      if (g.parent) g.parent.remove(g);
      this.disposeObject(g);
    }
    this.socketGizmos.clear();
    if (this.equippedProp) {
      if (this.equippedProp.parent) this.equippedProp.parent.remove(this.equippedProp);
      this.disposeObject(this.equippedProp);
      this.equippedProp = null;
    }
  }
}
