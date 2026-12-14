import * as THREE from 'three';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import {
  buildDefaultGroupsFromSkeleton,
  DEFAULT_CAPE_PHYSICS,
  DEFAULT_HAIR_PHYSICS,
  DEFAULT_RIG_LIMITS,
  DEFAULT_TAIL_PHYSICS,
  DEFAULT_WING_PHYSICS,
  removeBoneFromGroups,
  renameBoneInGroups,
  suggestExtraRigGroups,
  validateRig,
  type RigGroup,
  type RigGroupKind,
  type RigGroupLimits,
  type RigGroupPhysics,
} from './RigGroups';

export type RigVisibilityGroup = 'head' | 'torso' | 'arms' | 'legs' | 'accessories';
export interface RigEditorCallbacks {
  onSelectBone: (boneName: string | null) => void;
  onStructureChanged: () => void;
}

interface RigBoneState {
  bone: THREE.Bone;
  name: string;
  parent: THREE.Object3D | null;
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  scale: THREE.Vector3;
}

interface RigSnapshot {
  bones: THREE.Bone[];
  boneInverses: THREE.Matrix4[];
  states: RigBoneState[];
  groups: RigGroup[];
  nonBoneChildren: Array<{
    object: THREE.Object3D;
    parent: THREE.Object3D;
    position: THREE.Vector3;
    quaternion: THREE.Quaternion;
    scale: THREE.Vector3;
  }>;
  selectedBoneName: string | null;
  skinAttributes?: Array<{ geometry: THREE.BufferGeometry; indices: number[]; weights: number[] }>;
  clipTracks: Array<{ clip: THREE.AnimationClip; tracks: THREE.KeyframeTrack[] }>;
}

interface HeatmapBackup {
  mesh: THREE.SkinnedMesh;
  material: THREE.Material | THREE.Material[];
  colorAttribute: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | null;
  clonedMaterials: THREE.Material[];
}

const MIRROR_BONE_NAMES: Record<string, string> = {
  shoulder_l: 'shoulder_r', shoulder_r: 'shoulder_l',
  upper_arm_l: 'upper_arm_r', upper_arm_r: 'upper_arm_l',
  forearm_l: 'forearm_r', forearm_r: 'forearm_l',
  hand_l: 'hand_r', hand_r: 'hand_l',
  thigh_l: 'thigh_r', thigh_r: 'thigh_l',
  shin_l: 'shin_r', shin_r: 'shin_l',
  foot_l: 'foot_r', foot_r: 'foot_l',
  ear_l: 'ear_r', ear_r: 'ear_l',
};

const STANDARD_BONES = new Set([
  'root', 'hips', 'spine', 'chest', 'neck', 'head',
  'shoulder_l', 'shoulder_r', 'upper_arm_l', 'upper_arm_r',
  'forearm_l', 'forearm_r', 'hand_l', 'hand_r',
  'thigh_l', 'thigh_r', 'shin_l', 'shin_r', 'foot_l', 'foot_r',
]);

export class RigEditorController {
  private readonly handleGroup = new THREE.Group();
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private readonly pointerDown = new THREE.Vector2();
  private readonly handles = new Map<string, THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>>();
  private readonly visibility = new Map<string, boolean>();
  private readonly groupVisibility: Record<RigVisibilityGroup, boolean> = {
    head: true, torso: true, arms: true, legs: true, accessories: true,
  };
  private readonly baseline = new Map<string, RigBoneState>();
  private baselineSnapshot: RigSnapshot | null = null;
  private readonly undoStack: RigSnapshot[] = [];
  private readonly redoStack: RigSnapshot[] = [];
  private heatmapBackups: HeatmapBackup[] = [];
  private rootGroup: THREE.Group | null = null;
  private skeleton: THREE.Skeleton | null = null;
  private helper: THREE.SkeletonHelper | null = null;
  private clips: THREE.AnimationClip[] = [];
  private groups: RigGroup[] = [];
  private selectedBoneName: string | null = null;
  private enabled = false;
  private mirrorEnabled = false;
  private onlySelectedBone = false;
  private displayScale = 1;
  private xrayEnabled = false;
  private isolatedMeshName: string | null = null;
  private previousPlayingState = true;
  private childWorldAtDragStart = new Map<THREE.Object3D, THREE.Matrix4>();
  private helperDepthTest = true;
  private readonly helperMaterials: THREE.Material[] = [];

  constructor(
    private readonly scene: THREE.Scene,
    private readonly camera: THREE.Camera,
    private readonly canvas: HTMLCanvasElement,
    private readonly orbit: OrbitControls,
    private readonly transform: TransformControls,
    private readonly callbacks: RigEditorCallbacks,
    private readonly getPlaying: () => boolean,
    private readonly setPlaying: (playing: boolean) => void
  ) {
    this.handleGroup.name = 'RigEditorBoneHandles';
    this.scene.add(this.handleGroup);
    this.canvas.addEventListener('pointerdown', this.handlePointerDown);
    this.canvas.addEventListener('pointerup', this.handlePointerUp);
    this.transform.addEventListener('mouseDown', this.handleTransformStart);
    this.transform.addEventListener('mouseUp', this.handleTransformEnd);
    this.transform.addEventListener('objectChange', this.handleObjectChange);
  }

  setRig(
    rootGroup: THREE.Group,
    skeleton: THREE.Skeleton,
    helper: THREE.SkeletonHelper,
    clips: THREE.AnimationClip[],
    initialGroups?: RigGroup[]
  ) {
    if (this.rootGroup === rootGroup && this.skeleton === skeleton) {
      const wasEnabled = this.enabled;
      const keepXray = this.xrayEnabled;
      this.restoreHeatmap();
      this.restoreVisibility(false);
      this.helper = helper;
      this.clips = clips;
      if (initialGroups !== undefined) {
        this.groups = structuredClone(initialGroups);
      }
      if (wasEnabled) {
        helper.visible = true;
        this.helperDepthTest = this.getHelperDepthTest();
        this.setXray(keepXray);
        this.applyVisibility();
        this.updateHandles();
      }
      return;
    }
    this.setEnabled(false);
    this.restoreHeatmap();
    this.restoreVisibility();
    this.rootGroup = rootGroup;
    this.skeleton = skeleton;
    this.helper = helper;
    this.clips = clips;
    this.groups =
      initialGroups !== undefined
        ? structuredClone(initialGroups)
        : buildDefaultGroupsFromSkeleton(skeleton);
    this.baseline.clear();
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this.selectedBoneName = null;
    this.rebuildHandles();
    for (const bone of skeleton.bones) this.baseline.set(bone.name, this.captureBoneState(bone));
    this.baselineSnapshot = this.captureSnapshot();
  }

  prepareForSkinning() {
    this.restoreHeatmap();
    if (this.enabled) {
      this.restoreVisibility(false);
      this.applyVisibility();
    }
  }

  get isEnabled() { return this.enabled; }
  get selectedBone() { return this.selectedBoneName; }
  get undoCount() { return this.undoStack.length; }
  get redoCount() { return this.redoStack.length; }

  setEnabled(enabled: boolean) {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    if (enabled) {
      this.previousPlayingState = this.getPlaying();
      this.setPlaying(false);
      this.handleGroup.visible = true;
      this.transform.detach();
      this.helperDepthTest = this.getHelperDepthTest();
      this.setXray(this.xrayEnabled);
      if (this.helper) this.helper.visible = true;
      this.applyVisibility();
      this.updateHandles();
    } else {
      this.transform.detach();
      this.childWorldAtDragStart.clear();
      this.handleGroup.visible = false;
      this.setXray(false);
      this.restoreHeatmap();
      this.restoreVisibility();
      if (this.helper) this.helper.visible = false;
      this.setPlaying(this.previousPlayingState);
    }
  }

  tick() {
    if (!this.enabled) return;
    this.rootGroup?.updateMatrixWorld(true);
    this.helper?.updateMatrixWorld(true);
    this.updateHandles();
  }

  selectBone(name: string | null) {
    if (!this.skeleton) return;
    const bone = name ? this.skeleton.bones.find((candidate) => candidate.name === name) : null;
    this.selectedBoneName = bone?.name ?? null;
    for (const [boneName, handle] of this.handles) {
      const selected = boneName === this.selectedBoneName;
      handle.material.color.setHex(selected ? 0xfbbf24 : 0x34d399);
      handle.material.opacity = selected ? 1 : 0.88;
      handle.scale.setScalar(this.handleRadius() * (selected ? 1.35 : 1));
    }
    if (this.enabled && bone) {
      this.transform.setSpace(this.transform.getMode() === 'rotate' ? 'local' : 'world');
      this.transform.attach(bone);
    } else {
      this.transform.detach();
    }
    this.callbacks.onSelectBone(this.selectedBoneName);
  }

  setTransformMode(mode: 'translate' | 'rotate') {
    if (!this.enabled || !this.selectedBoneName) return;
    this.transform.setMode(mode);
    this.transform.setSpace(mode === 'rotate' ? 'local' : 'world');
  }

  setMirror(enabled: boolean) { this.mirrorEnabled = enabled; }
  setOnlySelectedBone(enabled: boolean) { this.onlySelectedBone = enabled; }

  setDisplayScale(scale: number) {
    this.displayScale = THREE.MathUtils.clamp(scale, 0.45, 2.5);
    this.updateHandles();
  }

  setXray(enabled: boolean) {
    this.xrayEnabled = enabled;
    if (!this.helper) return;
    const materials = Array.isArray(this.helper.material) ? this.helper.material : [this.helper.material];
    for (const material of materials) {
      material.depthTest = enabled ? false : this.helperDepthTest;
      material.transparent = enabled;
      material.opacity = enabled ? 0.82 : 1;
      material.needsUpdate = true;
    }
    for (const handle of this.handles.values()) {
      handle.material.depthTest = !enabled;
      handle.material.needsUpdate = true;
    }
  }

  setVisibilityGroup(group: RigVisibilityGroup, visible: boolean) {
    this.groupVisibility[group] = visible;
    this.applyVisibility();
  }

  setIsolatedMesh(name: string | null) {
    this.isolatedMeshName = name;
    this.applyVisibility();
  }

  getMeshNames() {
    const names: string[] = [];
    this.rootGroup?.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh && !(obj as THREE.Mesh).userData?.is_combat_gizmo) names.push(obj.name || 'UnnamedMesh');
    });
    return names;
  }

  setHeatmapBone(name: string | null) {
    this.restoreHeatmap();
    if (!name || !this.skeleton || !this.rootGroup) return;
    const boneIndex = this.skeleton.bones.findIndex((bone) => bone.name === name);
    if (boneIndex < 0) return;
    this.rootGroup.traverse((obj) => {
      if (!(obj as THREE.SkinnedMesh).isSkinnedMesh || obj.userData.autoRigRigidBone) return;
      const mesh = obj as THREE.SkinnedMesh;
      const indices = mesh.geometry.getAttribute('skinIndex');
      const weights = mesh.geometry.getAttribute('skinWeight');
      const positions = mesh.geometry.getAttribute('position');
      if (!indices || !weights || !positions) return;
      const previousColor = mesh.geometry.getAttribute('color') ?? null;
      const colors = new Float32Array(positions.count * 3);
      for (let vertex = 0; vertex < positions.count; vertex++) {
        let weight = 0;
        for (let slot = 0; slot < indices.itemSize; slot++) {
          if (indices.getComponent(vertex, slot) === boneIndex) weight += weights.getComponent(vertex, slot);
        }
        colors[vertex * 3] = weight;
        colors[vertex * 3 + 1] = Math.max(0, 0.12 + weight * 0.18);
        colors[vertex * 3 + 2] = 1 - weight;
      }
      mesh.geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      const originals = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      const cloned = originals.map((material) => {
        const clone = material.clone();
        if ('vertexColors' in clone) (clone as THREE.MeshStandardMaterial).vertexColors = true;
        if ('color' in clone) (clone as THREE.MeshStandardMaterial).color.set(0xffffff);
        clone.needsUpdate = true;
        return clone;
      });
      mesh.material = Array.isArray(mesh.material) ? cloned : cloned[0];
      this.heatmapBackups.push({ mesh, material: originals.length === 1 && !Array.isArray(mesh.material) ? originals[0] : originals, colorAttribute: previousColor, clonedMaterials: cloned });
    });
  }

  getGroups(): RigGroup[] {
    return structuredClone(this.groups);
  }

  getSkeleton(): THREE.Skeleton | null {
    return this.skeleton;
  }

  validateCurrentRig(candidateGroups: readonly RigGroup[] = this.groups) {
    if (!this.skeleton) return { valid: false, errors: ['Chưa có skeleton.'] };
    return validateRig(this.skeleton.bones, candidateGroups);
  }

  setGroups(nextGroups: RigGroup[]): RigGroup[] {
    if (!this.skeleton) throw new Error('Chưa có skeleton.');
    const cloned = structuredClone(nextGroups);
    const check = validateRig(this.skeleton.bones, cloned);
    if (!check.valid) throw new Error(check.errors.join(' '));
    this.recordUndo();
    this.groups = cloned;
    this.structureChanged(false);
    return this.getGroups();
  }

  createGroup(input: Omit<RigGroup, 'id'> & { id?: string }): RigGroup {
    if (!this.skeleton) throw new Error('Chưa có skeleton.');
    const id = input.id?.trim() || `grp_${Date.now().toString(36)}_${this.groups.length + 1}`;
    const candidate: RigGroup = {
      ...structuredClone(input),
      id,
      name: input.name.trim(),
      aliases: [...new Set((input.aliases ?? []).map((a) => a.trim()).filter(Boolean))],
    };
    const nextGroups = [...this.groups, candidate];
    const check = validateRig(this.skeleton.bones, nextGroups);
    if (!check.valid) throw new Error(check.errors.join(' '));
    this.recordUndo();
    this.groups = nextGroups;
    this.structureChanged(false);
    return structuredClone(candidate);
  }

  createGroupFromChain(
    rootBoneName: string,
    overrides?: {
      name?: string;
      aliases?: string[];
      kind?: RigGroupKind;
      physics?: RigGroupPhysics;
      limits?: RigGroupLimits;
    }
  ): RigGroup {
    if (!this.skeleton) throw new Error('Chưa có skeleton.');
    const rootBone = this.findBone(rootBoneName);
    if (!rootBone) throw new Error(`Không tìm thấy bone "${rootBoneName}".`);
    const parentBone = rootBone.parent as THREE.Bone | null;
    if (!parentBone || !parentBone.isBone) {
      throw new Error(`Bone "${rootBoneName}" cần có bone cha làm neo.`);
    }

    const chain: string[] = [rootBone.name];
    let curr: THREE.Bone | undefined = rootBone;
    while (curr) {
      const child: THREE.Bone | undefined = curr.children.find(
        (c): c is THREE.Bone => (c as THREE.Bone).isBone
      );
      if (!child) break;
      chain.push(child.name);
      curr = child;
      if (chain.length > 64) break;
    }

    const lower = rootBone.name.toLowerCase();
    const defaultPhysics = /cape|cloak|mantle/.test(lower)
      ? DEFAULT_CAPE_PHYSICS
      : /hair|ponytail|braid/.test(lower)
        ? DEFAULT_HAIR_PHYSICS
        : /wing/.test(lower)
          ? DEFAULT_WING_PHYSICS
          : DEFAULT_TAIL_PHYSICS;
    const defaultName =
      overrides?.name?.trim() ||
      (/cape|cloak/.test(lower)
        ? 'Áo choàng'
        : /hair|ponytail/.test(lower)
          ? 'Tóc'
          : /wing/.test(lower)
            ? 'Cánh'
            : /tail/.test(lower)
              ? 'Đuôi'
              : rootBone.name.replace(/[_\-.]*0?\d+$/, '') || rootBone.name);
    let uniqueName = defaultName;
    let suffix = 2;
    while (this.groups.some((g) => g.name.toLowerCase() === uniqueName.toLowerCase())) {
      uniqueName = `${defaultName} ${suffix++}`;
    }
    const side = /(_l\b|\.l\b|left)/i.test(lower)
      ? 'left'
      : /(_r\b|\.r\b|right)/i.test(lower)
        ? 'right'
        : 'center';

    return this.createGroup({
      name: uniqueName,
      aliases: overrides?.aliases ?? [uniqueName.toLowerCase(), rootBone.name.toLowerCase()],
      kind: overrides?.kind ?? 'chain',
      side,
      boneIds: chain,
      anchorBoneId: parentBone.name,
      physics: overrides?.physics ?? { ...defaultPhysics },
      limits: overrides?.limits ?? { ...DEFAULT_RIG_LIMITS },
    });
  }

  updateGroup(groupId: string, patch: Partial<Omit<RigGroup, 'id'>>): RigGroup {
    if (!this.skeleton) throw new Error('Chưa có skeleton.');
    const idx = this.groups.findIndex((g) => g.id === groupId);
    if (idx < 0) throw new Error(`Không tìm thấy nhóm "${groupId}".`);
    const updated: RigGroup = {
      ...structuredClone(this.groups[idx]),
      ...structuredClone(patch),
      id: groupId,
    };
    const nextGroups = this.groups.map((g, i) => (i === idx ? updated : g));
    const check = validateRig(this.skeleton.bones, nextGroups);
    if (!check.valid) throw new Error(check.errors.join(' '));
    this.recordUndo();
    this.groups = nextGroups;
    this.structureChanged(false);
    return structuredClone(updated);
  }

  deleteGroup(groupId: string) {
    if (!this.groups.some((g) => g.id === groupId)) return;
    this.recordUndo();
    this.groups = this.groups.filter((g) => g.id !== groupId);
    this.structureChanged(false);
  }

  suggestGroups(): RigGroup[] {
    if (!this.skeleton) return [];
    return suggestExtraRigGroups(this.skeleton, this.groups);
  }

  applySuggestedGroups(): RigGroup[] {
    if (!this.skeleton) return [];
    const suggestions = suggestExtraRigGroups(this.skeleton, this.groups);
    if (suggestions.length === 0) return [];
    const nextGroups = [...this.groups, ...suggestions];
    const check = validateRig(this.skeleton.bones, nextGroups);
    if (!check.valid) throw new Error(check.errors.join(' '));
    this.recordUndo();
    this.groups = nextGroups;
    this.structureChanged(false);
    return structuredClone(suggestions);
  }

  renameBone(name: string, nextName: string) {
    const bone = this.findBone(name);
    const trimmed = nextName.trim();
    if (!bone || !trimmed) throw new Error('Chọn bone và nhập tên hợp lệ.');
    if (this.skeleton?.bones.some((item) => item !== bone && item.name.toLowerCase() === trimmed.toLowerCase())) {
      throw new Error(`Tên bone "${trimmed}" đã tồn tại.`);
    }
    this.recordUndo();
    const oldName = bone.name;
    bone.name = trimmed;
    this.groups = renameBoneInGroups(this.groups, oldName, trimmed);
    if (this.skeleton) {
      const check = validateRig(this.skeleton.bones, this.groups);
      if (!check.valid) {
        const snapshot = this.undoStack.pop();
        if (snapshot) this.restoreSnapshot(snapshot);
        throw new Error(check.errors.join(' '));
      }
    }
    for (const clip of this.clips) {
      for (const track of clip.tracks) {
        if (track.name === `${oldName}.position` || track.name.startsWith(`${oldName}.`)) {
          track.name = `${trimmed}${track.name.slice(oldName.length)}`;
        }
      }
    }
    if (this.selectedBoneName === oldName) this.selectedBoneName = trimmed;
    this.structureChanged();
  }

  addBone(name: string, parentName: string) {
    if (!this.skeleton) throw new Error('Chưa có skeleton.');
    const trimmed = name.trim();
    const parent = this.findBone(parentName);
    if (!trimmed || !parent) throw new Error('Nhập tên bone và chọn bone cha.');
    if (this.skeleton.bones.some((bone) => bone.name.toLowerCase() === trimmed.toLowerCase())) {
      throw new Error(`Tên bone "${trimmed}" đã tồn tại.`);
    }
    this.recordUndo();
    const bone = new THREE.Bone();
    bone.name = trimmed;
    bone.position.set(0, -this.modelHeight() * 0.04, 0);
    parent.add(bone);
    bone.updateMatrix();
    this.skeleton.bones.push(bone);
    this.rootGroup?.updateMatrixWorld(true);
    this.skeleton.boneInverses.push(bone.matrixWorld.clone().invert());
    this.skeleton.init();
    this.baseline.set(bone.name, this.captureBoneState(bone));
    this.selectedBoneName = bone.name;
    this.structureChanged();
    return bone.name;
  }

  dissolveBone(name: string) {
    this.deleteBone(name, { dissolve: true });
  }

  deleteBone(name: string, options?: { dissolve?: boolean }) {
    if (!this.skeleton) throw new Error('Chưa có skeleton.');
    const bone = this.findBone(name);
    if (!bone) throw new Error('Không tìm thấy bone.');
    if (STANDARD_BONES.has(bone.name)) throw new Error('Không thể xóa bone chuẩn đang được clip/skill dùng.');
    const boneChildren = bone.children.filter((child): child is THREE.Bone => (child as THREE.Bone).isBone);
    if (boneChildren.length > 0 && !options?.dissolve) {
      throw new Error('Hãy xóa hoặc chuyển bone con trước.');
    }
    if (!bone.parent || !(bone.parent as THREE.Bone).isBone) throw new Error('Không thể xóa bone gốc.');
    const index = this.skeleton.bones.indexOf(bone);
    const parentBone = bone.parent as THREE.Bone;
    const parentIndex = this.skeleton.bones.indexOf(parentBone);
    if (index < 0 || parentIndex < 0) throw new Error('Bone không thuộc skeleton hiện tại.');

    this.recordUndo(true);
    const mappedParentIndex = parentIndex > index ? parentIndex - 1 : parentIndex;
    this.rootGroup?.updateMatrixWorld(true);
    parentBone.updateMatrixWorld(true);
    const parentInv = parentBone.matrixWorld.clone().invert();

    for (const child of [...bone.children]) {
      if ((child as THREE.Bone).isBone) {
        const childWorld = child.matrixWorld.clone();
        bone.remove(child);
        parentBone.add(child);
        parentInv.clone().multiply(childWorld).decompose(child.position, child.quaternion, child.scale);
        child.updateMatrix();
        child.updateMatrixWorld(true);
      } else {
        parentBone.attach(child);
      }
    }

    this.rootGroup?.traverse((obj) => {
      if (!(obj as THREE.SkinnedMesh).isSkinnedMesh) return;
      const idxAttr = (obj as THREE.SkinnedMesh).geometry.getAttribute('skinIndex');
      const wAttr = (obj as THREE.SkinnedMesh).geometry.getAttribute('skinWeight');
      if (!idxAttr) return;
      const idxArr = idxAttr.array as Uint8Array | Uint16Array | Uint32Array;
      const wArr = wAttr ? (wAttr.array as Float32Array) : null;
      const slots = idxAttr.itemSize;
      const vertCount = idxAttr.count;
      for (let vi = 0; vi < vertCount; vi++) {
        const base = vi * slots;
        const merged = new Map<number, number>();
        for (let s = 0; s < slots; s++) {
          const oldBi = idxArr[base + s];
          const w = wArr ? wArr[base + s] : (s === 0 ? 1 : 0);
          if (w <= 0) continue;
          const nextBi = oldBi === index ? mappedParentIndex : oldBi > index ? oldBi - 1 : oldBi;
          merged.set(nextBi, (merged.get(nextBi) ?? 0) + w);
        }
        const entries = [...merged.entries()].sort((a, b) => b[1] - a[1]).slice(0, slots);
        let sum = entries.reduce((acc, e) => acc + e[1], 0);
        if (sum <= 0) {
          entries.length = 0;
          entries.push([mappedParentIndex, 1]);
          sum = 1;
        }
        for (let s = 0; s < slots; s++) {
          const e = entries[s];
          idxArr[base + s] = e ? e[0] : mappedParentIndex;
          if (wArr) wArr[base + s] = e ? e[1] / sum : 0;
        }
      }
      idxAttr.needsUpdate = true;
      if (wAttr) wAttr.needsUpdate = true;
    });

    this.skeleton.bones.splice(index, 1);
    this.skeleton.boneInverses.splice(index, 1);
    bone.removeFromParent();
    this.groups = removeBoneFromGroups(this.groups, name, parentBone.name);
    const groupCheck = validateRig(this.skeleton.bones, this.groups);
    if (!groupCheck.valid) {
      const snap = this.undoStack.pop();
      if (snap) this.restoreSnapshot(snap);
      throw new Error(groupCheck.errors.join(' '));
    }

    for (const clip of this.clips) clip.tracks = clip.tracks.filter((track) => !track.name.startsWith(`${name}.`));
    this.baseline.delete(name);
    this.selectedBoneName = null;
    this.callbacks.onSelectBone(null);
    this.skeleton.init();
    this.structureChanged();
  }

  reparentBone(name: string, parentName: string) {
    const bone = this.findBone(name);
    const nextParent = this.findBone(parentName);
    if (!bone || !nextParent || bone === nextParent) throw new Error('Chọn bone và parent hợp lệ.');
    if (bone.name === 'root') throw new Error('Không thể đổi parent của root.');
    let node: THREE.Object3D | null = nextParent;
    while (node) {
      if (node === bone) throw new Error('Không thể tạo vòng lặp trong cây xương.');
      node = node.parent;
    }
    this.recordUndo();
    this.rootGroup?.updateMatrixWorld(true);
    const world = bone.matrixWorld.clone();
    bone.parent?.remove(bone);
    nextParent.add(bone);
    nextParent.updateMatrixWorld(true);
    nextParent.matrixWorld.clone().invert().multiply(world).decompose(bone.position, bone.quaternion, bone.scale);
    bone.updateMatrix();
    this.rootGroup?.updateMatrixWorld(true);
    this.syncBoneInverses(bone.name);
    this.structureChanged();
  }

  snapBoneToNearestMesh(name: string) {
    const bone = this.findBone(name);
    if (!bone || !this.rootGroup) throw new Error('Chọn bone trước khi snap.');
    this.rootGroup.updateMatrixWorld(true);
    const meshCenters: Array<{ center: THREE.Vector3; distance: number }> = [];
    this.rootGroup.traverse((obj) => {
      if (!(obj as THREE.Mesh).isMesh || obj.userData.is_combat_gizmo) return;
      const bounds = new THREE.Box3().setFromObject(obj);
      if (bounds.isEmpty()) return;
      const center = bounds.getCenter(new THREE.Vector3());
      const distance = center.distanceToSquared(bone.getWorldPosition(new THREE.Vector3()));
      meshCenters.push({ center, distance });
    });
    const closestCenter = meshCenters.sort((a, b) => a.distance - b.distance)[0]?.center;
    if (!closestCenter) throw new Error('Không tìm thấy mesh để snap.');
    this.recordUndo();
    const parent = bone.parent;
    if (!parent) throw new Error('Bone không có parent.');
    bone.position.copy(parent.worldToLocal(closestCenter.clone()));
    bone.updateMatrix();
    this.syncBoneInverses(bone.name);
    this.structureChanged(false);
  }

  syncBoneInverses(rootBoneName?: string) {
    if (!this.skeleton) return;
    this.rootGroup?.updateMatrixWorld(true);
    if (rootBoneName) {
      const rootBone = this.findBone(rootBoneName);
      if (!rootBone) return;
      const indices = this.collectSubtreeIndices(rootBone);
      for (const idx of indices) {
        const bone = this.skeleton.bones[idx];
        if (bone && this.skeleton.boneInverses[idx]) {
          bone.updateMatrixWorld(true);
          this.skeleton.boneInverses[idx].copy(bone.matrixWorld).invert();
        }
      }
    } else {
      for (let idx = 0; idx < this.skeleton.bones.length; idx++) {
        const bone = this.skeleton.bones[idx];
        if (bone && this.skeleton.boneInverses[idx]) {
          bone.updateMatrixWorld(true);
          this.skeleton.boneInverses[idx].copy(bone.matrixWorld).invert();
        }
      }
    }
    this.skeleton.init();
  }

  resetBone(name: string) {
    const baseline = this.baseline.get(name);
    const bone = this.findBone(name);
    if (!baseline || !bone) throw new Error('Không có trạng thái template để khôi phục bone này.');
    this.recordUndo();
    this.restoreBoneState(baseline);
    this.syncBoneInverses(name);
    this.structureChanged();
  }

  resetAll() {
    if (!this.skeleton || !this.baselineSnapshot) return;
    this.recordUndo();
    const selected = this.selectedBoneName;
    this.restoreSnapshot(this.baselineSnapshot);
    this.selectedBoneName = this.skeleton.bones.some((bone) => bone.name === selected) ? selected : null;
    this.structureChanged();
  }

  undo() {
    const snapshot = this.undoStack.pop();
    if (!snapshot) return;
    this.redoStack.push(this.captureSnapshot(Boolean(snapshot.skinAttributes)));
    this.restoreSnapshot(snapshot);
    this.structureChanged();
  }

  redo() {
    const snapshot = this.redoStack.pop();
    if (!snapshot) return;
    this.undoStack.push(this.captureSnapshot(Boolean(snapshot.skinAttributes)));
    this.restoreSnapshot(snapshot);
    this.structureChanged();
  }

  private inferAccessoryFamily(name: string): 'cape' | 'tail' | 'hair' | 'wing' | null {
    const lower = name.toLowerCase();
    if (/cape|cloak|mantle/.test(lower)) return 'cape';
    if (/tail/.test(lower)) return 'tail';
    if (/hair|ponytail|braid|twintail/.test(lower)) return 'hair';
    if (/wing/.test(lower)) return 'wing';
    return null;
  }

  private meshMatchesAccessoryFamily(meshName: string, family: 'cape' | 'tail' | 'hair' | 'wing' | null): boolean {
    if (!family) return false;
    const lower = meshName.toLowerCase();
    if (family === 'cape') return /cape|cloak|mantle/.test(lower);
    if (family === 'tail') return /tail/.test(lower);
    if (family === 'hair') return /hair|ponytail|braid|twintail/.test(lower);
    return /wing/.test(lower);
  }

  private collectSubtreeIndices(rootBone: THREE.Bone): Set<number> {
    const out = new Set<number>();
    if (!this.skeleton) return out;
    const stack: THREE.Bone[] = [rootBone];
    while (stack.length > 0) {
      const curr = stack.pop()!;
      const idx = this.skeleton.bones.indexOf(curr);
      if (idx >= 0 && !out.has(idx)) {
        out.add(idx);
        for (const child of curr.children) {
          if ((child as THREE.Bone).isBone) stack.push(child as THREE.Bone);
        }
      }
    }
    return out;
  }

  reskinBoneRegion(name: string) {
    if (!this.skeleton || !this.rootGroup) throw new Error('Chưa có skeleton để gán skin.');
    const selectedIndex = this.skeleton.bones.findIndex((bone) => bone.name === name);
    if (selectedIndex < 0) throw new Error('Không tìm thấy bone.');
    const selected = this.skeleton.bones[selectedIndex];
    const affected = this.collectSubtreeIndices(selected);
    const parentIndex = (selected.parent as THREE.Bone | null)?.isBone
      ? this.skeleton.bones.indexOf(selected.parent as THREE.Bone)
      : -1;
    const rigidOwnerCandidates = new Set<number>(affected);
    if (parentIndex >= 0) rigidOwnerCandidates.add(parentIndex);

    const family = this.inferAccessoryFamily(selected.name);
    let hasDedicatedFamilyMesh = false;
    this.rootGroup.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh && !obj.userData?.is_combat_gizmo) {
        if (this.meshMatchesAccessoryFamily(obj.name || '', family)) {
          hasDedicatedFamilyMesh = true;
        }
      }
    });

    this.rootGroup.updateMatrixWorld(true);
    const rootInverse = this.rootGroup.matrixWorld.clone().invert();
    const positions = this.skeleton.bones.map((bone) => bone.getWorldPosition(new THREE.Vector3()).applyMatrix4(rootInverse));
    const meshPlans: Array<{ mesh: THREE.SkinnedMesh; vertices: number[]; isFamilyMesh: boolean }> = [];
    const rigidToSkin: Array<{ rigidMesh: THREE.Mesh }> = [];
    const probeVertex = new THREE.Vector3();

    this.rootGroup.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh && !(obj as THREE.SkinnedMesh).isSkinnedMesh && obj.userData.autoRigRigidBone) {
        const ownerIdx = this.skeleton!.bones.findIndex((b) => b.name === obj.userData.autoRigRigidBone);
        const matchesFamily = this.meshMatchesAccessoryFamily(obj.name || '', family);
        if (matchesFamily && (ownerIdx < 0 || rigidOwnerCandidates.has(ownerIdx))) {
          rigidToSkin.push({ rigidMesh: obj as THREE.Mesh });
        }
        return;
      }
      if (!(obj as THREE.SkinnedMesh).isSkinnedMesh || obj.userData.autoRigRigidBone) return;
      const mesh = obj as THREE.SkinnedMesh;
      const indices = mesh.geometry.getAttribute('skinIndex');
      const weights = mesh.geometry.getAttribute('skinWeight');
      const position = mesh.geometry.getAttribute('position');
      if (!indices || !weights || !position) return;

      const isFamilyMesh = this.meshMatchesAccessoryFamily(mesh.name || '', family);
      const allowProximityCapture = !hasDedicatedFamilyMesh || isFamilyMesh;
      const meshToRoot = rootInverse.clone().multiply(mesh.matrixWorld);
      const vertices: number[] = [];

      for (let vertex = 0; vertex < position.count; vertex++) {
        let matched = false;
        for (let slot = 0; slot < indices.itemSize; slot++) {
          if (affected.has(indices.getComponent(vertex, slot)) && weights.getComponent(vertex, slot) > 0) {
            matched = true;
            break;
          }
        }
        if (!matched && allowProximityCapture) {
          probeVertex.fromBufferAttribute(position, vertex).applyMatrix4(meshToRoot);
          let nearestBone = -1;
          let nearestDistSq = Infinity;
          for (let bi = 0; bi < positions.length; bi++) {
            if (bi === 0 && positions.length > 1) continue;
            const dSq = probeVertex.distanceToSquared(positions[bi]);
            if (dSq < nearestDistSq) {
              nearestDistSq = dSq;
              nearestBone = bi;
            }
          }
          if (affected.has(nearestBone) || isFamilyMesh) matched = true;
        }
        if (matched) vertices.push(vertex);
      }
      if (vertices.length) meshPlans.push({ mesh, vertices, isFamilyMesh });
    });

    const rigidVertices = rigidToSkin.reduce(
      (sum, entry) => sum + (entry.rigidMesh.geometry.getAttribute('position')?.count ?? 0),
      0
    );
    const changedVertices = meshPlans.reduce((sum, plan) => sum + plan.vertices.length, 0) + rigidVertices;
    if (!changedVertices) return 0;

    this.recordUndo(true);
    for (const { rigidMesh } of rigidToSkin) {
      const geo = rigidMesh.geometry.clone();
      rigidMesh.updateMatrixWorld(true);
      const relMatrix = rootInverse.clone().multiply(rigidMesh.matrixWorld);
      geo.applyMatrix4(relMatrix);
      const posAttr = geo.getAttribute('position');
      if (!posAttr || posAttr.count === 0) continue;
      geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(posAttr.count * 4), 4));
      geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Float32Array(posAttr.count * 4), 4));
      const skinned = new THREE.SkinnedMesh(geo, rigidMesh.material);
      skinned.name = rigidMesh.name || 'SkinnedExtraMesh';
      skinned.castShadow = rigidMesh.castShadow;
      skinned.receiveShadow = rigidMesh.receiveShadow;
      rigidMesh.removeFromParent();
      rigidMesh.geometry.dispose();
      this.rootGroup.add(skinned);
      skinned.updateMatrixWorld(true);
      skinned.bind(this.skeleton, skinned.matrixWorld.clone());
      meshPlans.push({
        mesh: skinned,
        vertices: Array.from({ length: posAttr.count }, (_, vi) => vi),
        isFamilyMesh: true,
      });
    }

    for (const idx of affected) {
      const bone = this.skeleton.bones[idx];
      if (bone && this.skeleton.boneInverses[idx]) {
        bone.updateMatrixWorld(true);
        this.skeleton.boneInverses[idx].copy(bone.matrixWorld).invert();
      }
    }
    this.skeleton.init();

    // Candidate bone indices for weighting: if skinning a dedicated accessory family (e.g. cape/tail/hair/wing),
    // restrict influences ONLY to bones of that family (+ its anchor bone if < 4 family bones) so arm/leg weights never leak.
    const familyBoneIndices = new Set<number>(affected);
    if (family) {
      this.skeleton.bones.forEach((b, bi) => {
        if (this.inferAccessoryFamily(b.name) === family) {
          familyBoneIndices.add(bi);
        }
      });
      if (familyBoneIndices.size < 4 && parentIndex > 0) {
        familyBoneIndices.add(parentIndex);
      }
    }

    const vertex = new THREE.Vector3();
    for (const { mesh, vertices, isFamilyMesh } of meshPlans) {
      if (mesh.geometry.userData.rigSharedGeometry) mesh.geometry = mesh.geometry.clone();
      const geometry = mesh.geometry;
      const position = geometry.getAttribute('position');
      const indices = geometry.getAttribute('skinIndex');
      const weights = geometry.getAttribute('skinWeight');
      const meshToRoot = rootInverse.clone().multiply(mesh.matrixWorld);

      const candidateBones = (family && (isFamilyMesh || hasDedicatedFamilyMesh))
        ? [...familyBoneIndices]
        : positions.map((_, bi) => bi).filter((bi) => bi !== 0 || positions.length === 1);

      for (const vertexIndex of vertices) {
        vertex.fromBufferAttribute(position, vertexIndex).applyMatrix4(meshToRoot);
        const nearest = candidateBones
          .map((boneIndex) => ({ boneIndex, distance: vertex.distanceToSquared(positions[boneIndex]) }))
          .sort((a, b) => a.distance - b.distance)
          .slice(0, Math.min(4, candidateBones.length));
        const rawWeights = nearest.map(({ distance }) => 1 / Math.pow(Math.sqrt(distance) + 0.04, 3));
        const total = rawWeights.reduce((sum, weight) => sum + weight, 0) || 1;
        for (let slot = 0; slot < indices.itemSize; slot++) {
          const entry = nearest[slot];
          const base = vertexIndex * indices.itemSize + slot;
          (indices.array as Uint8Array | Uint16Array | Uint32Array)[base] = entry?.boneIndex ?? selectedIndex;
          (weights.array as Float32Array)[base] = entry ? rawWeights[slot] / total : 0;
        }
      }
      indices.needsUpdate = true;
      weights.needsUpdate = true;
    }
    return changedVertices;
  }

  getBoneDistances(name: string) {
    const bone = this.findBone(name);
    const threshold = Math.max(this.modelHeight() * 0.005, 0.001);
    if (!bone) return { parent: null, child: null, threshold };
    const point = bone.getWorldPosition(new THREE.Vector3());
    const parent = (bone.parent as THREE.Bone | null)?.isBone
      ? point.distanceTo((bone.parent as THREE.Bone).getWorldPosition(new THREE.Vector3()))
      : null;
    const childBone = bone.children.find((child) => (child as THREE.Bone).isBone) as THREE.Bone | undefined;
    const child = childBone ? point.distanceTo(childBone.getWorldPosition(new THREE.Vector3())) : null;
    return { parent, child, threshold };
  }

  dispose() {
    this.setEnabled(false);
    this.canvas.removeEventListener('pointerdown', this.handlePointerDown);
    this.canvas.removeEventListener('pointerup', this.handlePointerUp);
    this.transform.removeEventListener('mouseDown', this.handleTransformStart);
    this.transform.removeEventListener('mouseUp', this.handleTransformEnd);
    this.transform.removeEventListener('objectChange', this.handleObjectChange);
    this.restoreHeatmap();
    this.restoreVisibility();
    for (const handle of this.handles.values()) {
      handle.geometry.dispose();
      handle.material.dispose();
    }
    this.handles.clear();
    this.scene.remove(this.handleGroup);
  }

  private readonly handlePointerDown = (event: PointerEvent) => this.pointerDown.set(event.clientX, event.clientY);

  private readonly handlePointerUp = (event: PointerEvent) => {
    if (!this.enabled || event.button !== 0 || this.transform.dragging || Math.hypot(event.clientX - this.pointerDown.x, event.clientY - this.pointerDown.y) > 4) return;
    const rect = this.canvas.getBoundingClientRect();
    this.pointer.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hit = this.raycaster.intersectObjects([...this.handles.values()], false)[0];
    this.selectBone(hit?.object.userData.rigBoneName ?? null);
  };

  private readonly handleTransformStart = () => {
    if (!this.enabled || !this.selectedBoneName) return;
    this.recordUndo();
    this.childWorldAtDragStart.clear();
    const bone = this.findBone(this.selectedBoneName);
    if (this.onlySelectedBone && bone) {
      bone.updateMatrixWorld(true);
      for (const child of bone.children) this.childWorldAtDragStart.set(child, child.matrixWorld.clone());
    }
  };

  private readonly handleTransformEnd = () => {
    this.childWorldAtDragStart.clear();
    if (this.enabled) {
      if (this.selectedBoneName) {
        this.syncBoneInverses(this.selectedBoneName);
        if (this.mirrorEnabled) {
          const partner = MIRROR_BONE_NAMES[this.selectedBoneName];
          if (partner) this.syncBoneInverses(partner);
        }
      }
      this.callbacks.onStructureChanged();
    }
  };

  private readonly handleObjectChange = () => {
    if (!this.enabled || !this.skeleton || !this.selectedBoneName) return;
    const bone = this.findBone(this.selectedBoneName);
    if (!bone || this.transform.object !== bone) return;
    bone.updateMatrixWorld(true);
    for (const [child, world] of this.childWorldAtDragStart) {
      const local = bone.matrixWorld.clone().invert().multiply(world);
      local.decompose(child.position, child.quaternion, child.scale);
      child.updateMatrix();
    }
    if (this.mirrorEnabled) this.mirrorBone(bone);
    this.rootGroup?.updateMatrixWorld(true);
    this.tick();
  };

  private mirrorBone(bone: THREE.Bone) {
    const mirrorName = MIRROR_BONE_NAMES[bone.name];
    const partner = mirrorName ? this.findBone(mirrorName) : null;
    if (!partner) return;
    partner.position.set(-bone.position.x, bone.position.y, bone.position.z);
    const euler = new THREE.Euler().setFromQuaternion(bone.quaternion, 'XYZ');
    partner.quaternion.setFromEuler(new THREE.Euler(euler.x, -euler.y, -euler.z, 'XYZ'));
    partner.scale.copy(bone.scale);
    partner.updateMatrix();
  }

  private rebuildHandles() {
    for (const handle of this.handles.values()) {
      this.handleGroup.remove(handle);
      handle.geometry.dispose();
      handle.material.dispose();
    }
    this.handles.clear();
    if (!this.skeleton) return;
    for (const bone of this.skeleton.bones) {
      const material = new THREE.MeshBasicMaterial({ color: 0x34d399, transparent: true, opacity: 0.88, depthTest: !this.xrayEnabled });
      const handle = new THREE.Mesh(new THREE.SphereGeometry(1, 10, 8), material);
      handle.name = `RigHandle_${bone.name}`;
      handle.userData.rigBoneName = bone.name;
      handle.renderOrder = 1001;
      this.handleGroup.add(handle);
      this.handles.set(bone.name, handle);
    }
    this.updateHandles();
  }

  private updateHandles() {
    if (!this.skeleton) return;
    const radius = this.handleRadius();
    for (const bone of this.skeleton.bones) {
      const handle = this.handles.get(bone.name);
      if (!handle) continue;
      handle.position.copy(bone.getWorldPosition(new THREE.Vector3()));
      handle.scale.setScalar(radius * (bone.name === this.selectedBoneName ? 1.35 : 1));
      handle.visible = this.enabled;
    }
  }

  private handleRadius() {
    return Math.max(this.modelHeight() * 0.012 * this.displayScale, 0.004);
  }

  private modelHeight() {
    if (!this.rootGroup) return 1;
    const bounds = new THREE.Box3().setFromObject(this.rootGroup);
    return Math.max(bounds.getSize(new THREE.Vector3()).y, 0.2);
  }

  private findBone(name: string) {
    return this.skeleton?.bones.find((bone) => bone.name === name) ?? null;
  }

  private captureBoneState(bone: THREE.Bone): RigBoneState {
    return {
      bone,
      name: bone.name,
      parent: bone.parent,
      position: bone.position.clone(),
      quaternion: bone.quaternion.clone(),
      scale: bone.scale.clone(),
    };
  }

  private captureSnapshot(includeSkinIndices = false): RigSnapshot {
    if (!this.skeleton) throw new Error('Chưa có skeleton.');
    const skinAttributes: RigSnapshot['skinAttributes'] = includeSkinIndices ? [] : undefined;
    const nonBoneChildren: RigSnapshot['nonBoneChildren'] = [];
    for (const bone of this.skeleton.bones) {
      for (const child of bone.children) {
        if ((child as THREE.Bone).isBone) continue;
        nonBoneChildren.push({
          object: child,
          parent: bone,
          position: child.position.clone(),
          quaternion: child.quaternion.clone(),
          scale: child.scale.clone(),
        });
      }
    }
    if (includeSkinIndices) {
      this.rootGroup?.traverse((obj) => {
        if (!(obj as THREE.SkinnedMesh).isSkinnedMesh) return;
        const geometry = (obj as THREE.SkinnedMesh).geometry;
        const index = geometry.getAttribute('skinIndex');
        const weight = geometry.getAttribute('skinWeight');
        if (index && weight) skinAttributes?.push({ geometry, indices: Array.from(index.array), weights: Array.from(weight.array) });
      });
    }
    return {
      bones: [...this.skeleton.bones],
      boneInverses: this.skeleton.boneInverses.map((matrix) => matrix.clone()),
      states: this.skeleton.bones.map((bone) => this.captureBoneState(bone)),
      groups: structuredClone(this.groups),
      nonBoneChildren,
      selectedBoneName: this.selectedBoneName,
      skinAttributes,
      clipTracks: this.clips.map((clip) => ({ clip, tracks: [...clip.tracks] })),
    };
  }

  private recordUndo(includeSkinIndices = false) {
    if (!this.skeleton) return;
    this.undoStack.push(this.captureSnapshot(includeSkinIndices));
    if (this.undoStack.length > 30) this.undoStack.shift();
    this.redoStack.length = 0;
  }

  private restoreSnapshot(snapshot: RigSnapshot) {
    if (!this.skeleton) return;
    const known = new Set(snapshot.bones);
    for (const bone of this.skeleton.bones) if (!known.has(bone)) bone.removeFromParent();
    for (const state of snapshot.states) {
      if (state.parent && state.bone.parent !== state.parent) {
        state.bone.parent?.remove(state.bone);
        state.parent.add(state.bone);
      }
      state.bone.name = state.name;
      state.bone.position.copy(state.position);
      state.bone.quaternion.copy(state.quaternion);
      state.bone.scale.copy(state.scale);
      state.bone.updateMatrix();
    }
    for (const state of snapshot.nonBoneChildren) {
      if (state.object.parent !== state.parent) {
        state.object.parent?.remove(state.object);
        state.parent.add(state.object);
      }
      state.object.position.copy(state.position);
      state.object.quaternion.copy(state.quaternion);
      state.object.scale.copy(state.scale);
      state.object.updateMatrix();
    }
    this.skeleton.bones.splice(0, this.skeleton.bones.length, ...snapshot.bones);
    this.skeleton.boneInverses.splice(0, this.skeleton.boneInverses.length, ...snapshot.boneInverses.map((matrix) => matrix.clone()));
    this.groups = structuredClone(snapshot.groups);
    for (const entry of snapshot.skinAttributes ?? []) {
      const index = entry.geometry.getAttribute('skinIndex');
      const weight = entry.geometry.getAttribute('skinWeight');
      if (index && index.array.length === entry.indices.length) {
        for (let i = 0; i < entry.indices.length; i++) (index.array as Uint8Array | Uint16Array | Uint32Array)[i] = entry.indices[i];
        index.needsUpdate = true;
      }
      if (weight && weight.array.length === entry.weights.length) {
        for (let i = 0; i < entry.weights.length; i++) (weight.array as Float32Array)[i] = entry.weights[i];
        weight.needsUpdate = true;
      }
    }
    for (const entry of snapshot.clipTracks) entry.clip.tracks = [...entry.tracks];
    this.selectedBoneName = snapshot.selectedBoneName;
    this.skeleton.init();
    this.rootGroup?.updateMatrixWorld(true);
    this.rebuildHandles();
  }

  private restoreBoneState(state: RigBoneState) {
    const bone = this.findBone(state.name);
    if (!bone) return;
    if (state.parent && bone.parent !== state.parent) {
      bone.parent?.remove(bone);
      state.parent.add(bone);
    }
    bone.position.copy(state.position);
    bone.quaternion.copy(state.quaternion);
    bone.scale.copy(state.scale);
    bone.updateMatrix();
  }

  private structureChanged(rebuild = true) {
    this.skeleton?.init();
    this.rootGroup?.updateMatrixWorld(true);
    if (rebuild) this.rebuildHandles();
    this.callbacks.onStructureChanged();
    if (this.selectedBoneName) this.selectBone(this.selectedBoneName);
  }

  private getHelperDepthTest() {
    if (!this.helper) return true;
    const material = Array.isArray(this.helper.material) ? this.helper.material[0] : this.helper.material;
    this.helperMaterials.splice(0, this.helperMaterials.length, material);
    return material.depthTest;
  }

  private restoreHeatmap() {
    for (const backup of this.heatmapBackups) {
      backup.mesh.material = backup.material;
      if (backup.colorAttribute) backup.mesh.geometry.setAttribute('color', backup.colorAttribute);
      else backup.mesh.geometry.deleteAttribute('color');
      for (const material of backup.clonedMaterials) material.dispose();
    }
    this.heatmapBackups = [];
  }

  private captureVisibility() {
    this.visibility.clear();
    this.rootGroup?.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) this.visibility.set(obj.uuid, obj.visible);
    });
  }

  private restoreVisibility(resetFilters = true) {
    this.rootGroup?.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh && this.visibility.has(obj.uuid)) obj.visible = this.visibility.get(obj.uuid)!;
    });
    this.visibility.clear();
    if (resetFilters) {
      this.isolatedMeshName = null;
      Object.keys(this.groupVisibility).forEach((key) => { this.groupVisibility[key as RigVisibilityGroup] = true; });
    }
  }

  private applyVisibility() {
    if (!this.rootGroup) return;
    if (this.visibility.size === 0) this.captureVisibility();
    this.rootGroup.updateMatrixWorld(true);
    const modelBounds = new THREE.Box3().setFromObject(this.rootGroup);
    const modelHeight = Math.max(modelBounds.getSize(new THREE.Vector3()).y, 0.2);
    const modelBottom = modelBounds.min.y;
    const modelCenterX = modelBounds.getCenter(new THREE.Vector3()).x;
    this.rootGroup.traverse((obj) => {
      if (!(obj as THREE.Mesh).isMesh) return;
      const mesh = obj as THREE.Mesh;
      if (!this.visibility.has(mesh.uuid)) this.visibility.set(mesh.uuid, mesh.visible);
      const originalVisible = this.visibility.get(mesh.uuid) ?? true;
      const isolatedOut = this.isolatedMeshName !== null && mesh.name !== this.isolatedMeshName;
      const group = this.classifyMesh(mesh, modelBottom, modelCenterX, modelHeight);
      mesh.visible = originalVisible && !isolatedOut && this.groupVisibility[group];
    });
  }

  private classifyMesh(mesh: THREE.Mesh, modelBottom: number, modelCenterX: number, height: number): RigVisibilityGroup {
    const name = mesh.name.toLowerCase();
    if (/eye|hat|helmet|hair|ear|weapon|sword|shield|axe|hammer|dagger|prop|accessory|ornament|decoration|cape|tail/.test(name)) return 'accessories';
    const center = new THREE.Box3().setFromObject(mesh).getCenter(new THREE.Vector3());
    const relativeY = center.y - modelBottom;
    if (relativeY > height * 0.72) return 'head';
    if (relativeY < height * 0.34) return 'legs';
    if (Math.abs(center.x - modelCenterX) > height * 0.22) return 'arms';
    return 'torso';
  }
}
