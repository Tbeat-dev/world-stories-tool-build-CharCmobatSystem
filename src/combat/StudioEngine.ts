import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { clone as cloneSkeleton } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { buildProceduralWarriorRig, type BuiltCharacterRig } from './RigBuilder';
import { WeaponSockets } from './WeaponSockets';
import { HitboxManager } from './HitboxManager';
import { PlaytestController, type PlaytestHudSnapshot } from './PlaytestController';
import { normalizeClipName } from './combatMath';
import type { BoneNamingMode, CombatInputType, CombatMoveDef, PropWeaponId, SocketDef } from './types';
import { VfxSystem, type VfxBinding, type VfxPreset } from '../vfx/VfxSystem';
import {
  analyzeImportedModel,
  autoWeightSkinGroup,
  buildTemplateSkeleton,
  buildUnriggedSampleMesh,
  getRigModelBounds,
  inspectExistingSkeleton,
  mapExistingBoneNamesToStandard,
  normalizeImportedModelPivot,
  resetSkeletonToBindPose,
  retargetClipRotationsToSkeleton,
  retargetClipTranslationsToSkeleton,
  type ModelAnalysisReport,
  type RigQualitySummary,
  type SkeletonType,
} from '../rigging/AutoRigWorkflow';
import type { RigExtras, RigTemplateId } from '../rigging/RigTemplates';
import { RigEditorController, type RigVisibilityGroup } from '../rigging/RigEditorController';
import { PoseController } from '../animator/PoseController';
import {
  describeClipTrackCompatibility,
  findBoneForAnimationTrack,
  remapAnimationTracksToSkeleton,
  type ClipTrackRemapDiagnostic,
} from '../rigging/BoneNameUtils';
import { fitImportedModelCapsule } from '../rigging/ImportedModelCapsule';
import { hasValidRig, inspectAnimationRig } from '../rigging/RigValidation';

export interface PlaybackSnapshot {
  clipName: string;
  currentTime: number;
  duration: number;
  isPlaying: boolean;
}

export interface StudioEngineCallbacks {
  onPlaybackTick: (snap: PlaybackSnapshot) => void;
  onSocketDragged: (socketName: string, pos: [number, number, number], rot: [number, number, number]) => void;
  onPlaytestHud: (snap: PlaytestHudSnapshot) => void;
  onContextLost: (lost: boolean) => void;
  onPoseBoneSelected?: (boneName: string | null) => void;
  onPoseBoneTransformed?: (boneName: string, bakedBones?: string[]) => void;
  onRigBoneSelected?: (boneName: string | null) => void;
  onRigStructureChanged?: () => void;
}

export class StudioEngine {
  private container: HTMLElement;
  private callbacks: StudioEngineCallbacks;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private transformControls: TransformControls;
  private rigEditor!: RigEditorController;
  private isSoftwareGl: boolean;

  private rig: BuiltCharacterRig;
  private skeletonHelper: THREE.SkeletonHelper | null = null;
  private mixer: THREE.AnimationMixer | null = null;
  private currentAction: THREE.AnimationAction | null = null;
  private currentClipName = 'Slash_Light_1';
  private isPlaying = true;
  private playbackSpeed = 1.0;
  private prevClipTime = 0;

  public sockets: WeaponSockets;
  public hitboxes: HitboxManager;
  public vfx: VfxSystem;
  public poseController: PoseController;
  private playtest: PlaytestController | null = null;
  private inPlaytest = false;
  private inPoseAnimate = false;
  private authoredPreviewAction: THREE.AnimationAction | null = null;
  private authoredPreviewPlaying = false;
  private pendingRawModel: THREE.Group | null = null;
  private pendingRawClips: THREE.AnimationClip[] = [];
  private pendingTemplateSkeleton: { skeleton: THREE.Skeleton; rootBone: THREE.Bone } | null = null;
  private stagedSkeletonHelper: THREE.SkeletonHelper | null = null;
  private stagedOldHelperVisibility: boolean | null = null;
  private currentSkeletonType: SkeletonType = 'human';
  private importedModelCapsule: THREE.Mesh | null = null;
  private importedModelCapsuleScale = new THREE.Vector3(1, 1, 1);
  private currentImportedModelScale = new THREE.Vector3();
  private activeModelHasValidRig = true;

  private frameId = 0;
  private disposed = false;
  private lastTimestamp = 0;
  private currentFps = 60;
  private currentMove: CombatMoveDef | null = null;
  private allMoves: CombatMoveDef[] = [];
  private playtestKeyInputMap: Record<string, CombatInputType> = {
    KeyJ: 'light',
    KeyK: 'heavy',
    Space: 'dash',
  };

  private floorTexture: THREE.CanvasTexture;
  private envRT: THREE.WebGLRenderTarget;

  constructor(container: HTMLElement, callbacks: StudioEngineCallbacks) {
    this.container = container;
    this.callbacks = callbacks;

    // Software WebGL guard
    this.isSoftwareGl = (() => {
      const probe = document.createElement('canvas').getContext('webgl2');
      if (!probe) return true;
      const ext = probe.getExtension('WEBGL_debug_renderer_info');
      const param = ext ? ext.UNMASKED_RENDERER_WEBGL : probe.RENDERER;
      const gpu = String(probe.getParameter(param));
      probe.getExtension('WEBGL_lose_context')?.loseContext();
      return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
    })();

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.1;
    this.renderer.setPixelRatio(this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.setSize(container.clientWidth || 1280, container.clientHeight || 720);

    const canvas = this.renderer.domElement;
    canvas.style.display = 'block';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    container.appendChild(canvas);

    canvas.addEventListener('webglcontextlost', this.handleContextLost);
    canvas.addEventListener('webglcontextrestored', this.handleContextRestored);

    // Scene + Fog
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0d0f13);
    this.scene.fog = new THREE.FogExp2(0x0d0f13, 0.032);

    // Studio Environment Reflection
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
    this.scene.environment = this.envRT.texture;
    pmrem.dispose();

    // Camera + OrbitControls
    const aspect = (container.clientWidth || 1280) / (container.clientHeight || 720);
    this.camera = new THREE.PerspectiveCamera(45, aspect, 0.1, 120);
    this.camera.position.set(2.3, 1.85, 3.6);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.target.set(0, 1.05, 0);
    this.controls.enableDamping = !this.isSoftwareGl;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 1.2;
    this.controls.maxDistance = 16;
    this.controls.maxPolarAngle = Math.PI * 0.49;

    // TransformControls for editing sockets in 3D
    this.transformControls = new TransformControls(this.camera, canvas);
    this.transformControls.setSize(0.65);
    this.transformControls.addEventListener('dragging-changed', (ev) => {
      this.controls.enabled = !ev.value;
    });
    this.transformControls.addEventListener('objectChange', () => {
      const obj = this.transformControls.object;
      if (obj && obj.name.startsWith('socket_')) {
        this.callbacks.onSocketDragged(
          obj.name,
          [
            Number(obj.position.x.toFixed(3)),
            Number(obj.position.y.toFixed(3)),
            Number(obj.position.z.toFixed(3)),
          ],
          [
            Number(obj.rotation.x.toFixed(3)),
            Number(obj.rotation.y.toFixed(3)),
            Number(obj.rotation.z.toFixed(3)),
          ]
        );
      }
    });
    this.scene.add(this.transformControls.getHelper());

    // Three-point Studio Lighting
    const hemi = new THREE.HemisphereLight(0xa5b4fc, 0x1e293b, 0.65);
    this.scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xfff1dc, 2.4);
    keyLight.position.set(4.5, 7.5, 4.5);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.left = -6;
    keyLight.shadow.camera.right = 6;
    keyLight.shadow.camera.top = 6;
    keyLight.shadow.camera.bottom = -6;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
    this.scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x38bdf8, 1.35);
    rimLight.position.set(-4.5, 3.8, -5.0);
    this.scene.add(rimLight);

    // Procedural Arena Grid Floor
    this.floorTexture = this.createArenaGridTexture();
    const floorMat = new THREE.MeshStandardMaterial({
      map: this.floorTexture,
      roughness: 0.78,
      metalness: 0.12,
    });
    const floor = new THREE.Mesh(new THREE.CircleGeometry(24, 64), floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    floor.name = 'ArenaFloor';
    this.scene.add(floor);

    // Build initial character rig + combat subsystems
    this.rig = buildProceduralWarriorRig();
    this.scene.add(this.rig.rootGroup);

    this.skeletonHelper = new THREE.SkeletonHelper(this.rig.rootGroup);
    this.skeletonHelper.visible = false;
    this.scene.add(this.skeletonHelper);

    this.mixer = new THREE.AnimationMixer(this.rig.rootGroup);
    this.sockets = new WeaponSockets(this.rig.skeleton, 'default');
    this.hitboxes = new HitboxManager();
    this.vfx = new VfxSystem(this.scene, (name) => this.sockets.getSocketObject(name));
    this.poseController = new PoseController({
      scene: this.scene,
      camera: this.camera,
      domElement: canvas,
      transformControls: this.transformControls,
      skeleton: this.rig.skeleton,
      onBoneSelected: (boneName) => this.callbacks.onPoseBoneSelected?.(boneName),
      onBoneTransformed: (boneName, bakedBones) =>
        this.callbacks.onPoseBoneTransformed?.(boneName, bakedBones),
    });
    this.rigEditor = new RigEditorController(
      this.scene,
      this.camera,
      canvas,
      this.controls,
      this.transformControls,
      {
        onSelectBone: (boneName) => this.callbacks.onRigBoneSelected?.(boneName),
        onStructureChanged: () => {
          this.updateImportedModelCapsule(this.pendingRawModel ?? this.rig.rootGroup);
          this.callbacks.onRigStructureChanged?.();
        },
      },
      () => this.isPlaying,
      (playing) => { this.isPlaying = playing; }
    );
    this.rigEditor.setRig(this.rig.rootGroup, this.rig.skeleton, this.skeletonHelper, this.rig.clips);

    this.selectClip('Slash_Light_1');

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    window.addEventListener('resize', this.handleResize);
    this.lastTimestamp = performance.now();
    this.tick();
  }

  private handleContextLost = (e: Event) => {
    e.preventDefault();
    cancelAnimationFrame(this.frameId);
    clearTimeout(this.frameId);
    this.callbacks.onContextLost(true);
  };

  private handleContextRestored = () => {
    this.callbacks.onContextLost(false);
    this.lastTimestamp = performance.now();
    this.tick();
  };

  private updateImportedModelCapsule(model: THREE.Object3D) {
    const fit = fitImportedModelCapsule(model, model, this.importedModelCapsule);
    this.importedModelCapsule = fit?.mesh ?? null;
    model.getWorldScale(this.importedModelCapsuleScale);
    return fit;
  }

  private logImportedModelDiagnostics(
    model: THREE.Object3D,
    skeleton: THREE.Skeleton,
    clips: THREE.AnimationClip[],
    remapDiagnostics?: ClipTrackRemapDiagnostic[]
  ) {
    const capsuleWasChild = this.importedModelCapsule?.parent === model;
    if (capsuleWasChild) this.importedModelCapsule?.removeFromParent();
    model.updateMatrixWorld(true);
    this.scene.updateMatrixWorld(true);
    const excludedMeshes: { object: THREE.Object3D; parent: THREE.Object3D }[] = [];
    model.traverse((object) => {
      if (object.userData?.excludeFromImportedBounds && object.parent) {
        excludedMeshes.push({ object, parent: object.parent });
      }
    });
    for (const { object } of excludedMeshes) object.removeFromParent();
    const bounds = new THREE.Box3().setFromObject(model, true);
    for (const { object, parent } of excludedMeshes) parent.add(object);
    if (capsuleWasChild && this.importedModelCapsule) model.add(this.importedModelCapsule);
    model.updateMatrixWorld(true);
    this.scene.updateMatrixWorld(true);
    const size = bounds.getSize(new THREE.Vector3());
    const rootWorldPosition = model.getWorldPosition(new THREE.Vector3());
    const rootWorldScale = model.getWorldScale(new THREE.Vector3());
    const modelBones = new Set<THREE.Bone>(skeleton.bones);
    model.traverse((object) => {
      if ((object as THREE.Bone).isBone) modelBones.add(object as THREE.Bone);
    });
    const clipDiagnostics = clips.map((clip) => {
      const known = remapDiagnostics?.find((entry) => entry.clipName === clip.name);
      const unmatched = known?.unmatchedTrackNames ?? clip.tracks
        .filter((track) => !findBoneForAnimationTrack(skeleton, track.name))
        .map((track) => track.name);
      return {
        clipName: clip.name,
        trackCount: known?.totalTrackCount ?? clip.tracks.length,
        unmatchedTrackCount: known?.totalTrackCount !== undefined
          ? known.totalTrackCount - known.matchedTrackCount
          : unmatched.length,
        firstTenUnmatchedTrackNames: unmatched.slice(0, 10),
      };
    });
    const capsuleWorldPosition = this.importedModelCapsule
      ?.getWorldPosition(new THREE.Vector3()).toArray() ?? null;
    const rigInfo = inspectAnimationRig(model);
    const childMeshNames: string[] = [];
    model.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (mesh.isMesh) childMeshNames.push(mesh.name || '(unnamed mesh)');
    });

    console.log('[Uploaded model diagnostics]', {
      modelBox: {
        min: bounds.min.toArray(),
        max: bounds.max.toArray(),
        size: size.toArray(),
      },
      root: {
        localScale: model.scale.toArray(),
        worldScale: rootWorldScale.toArray(),
        localPosition: model.position.toArray(),
        worldPosition: rootWorldPosition.toArray(),
      },
      capsuleWorldPosition,
      skinnedMeshCount: rigInfo.skinnedMeshCount,
      boneCount: modelBones.size,
      boneNames: [...modelBones].map((bone) => bone.name),
      childMeshNames,
      clips: clipDiagnostics,
    });
  }

  private createArenaGridTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 512;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#141820';
    ctx.fillRect(0, 0, 512, 512);

    ctx.strokeStyle = '#1e2532';
    ctx.lineWidth = 2;
    const step = 64;
    for (let i = 0; i <= 512; i += step) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i, 512);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, i);
      ctx.lineTo(512, i);
      ctx.stroke();
    }

    ctx.strokeStyle = '#2d3748';
    ctx.lineWidth = 3;
    ctx.strokeRect(0, 0, 512, 512);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(16, 16);
    tex.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    return tex;
  }

  public getClips(): THREE.AnimationClip[] {
    return this.rig.clips;
  }

  public getBoneNames(): string[] {
    return (this.pendingTemplateSkeleton?.skeleton ?? this.rig.skeleton).bones.map((b) => b.name);
  }

  public getCharacterName(): string {
    return this.rig.characterName;
  }

  public getCharacterRoot(): THREE.Object3D {
    return this.rig.rootGroup;
  }

  public getSkeleton(): THREE.Skeleton {
    return this.rig.skeleton;
  }

  public hasValidRig(): boolean {
    return !this.pendingRawModel && this.activeModelHasValidRig && hasValidRig(this.rig.rootGroup);
  }

  public getRendererMemoryStats() {
    return {
      geometries: this.renderer.info.memory.geometries,
      textures: this.renderer.info.memory.textures,
    };
  }

  public getFps(): number {
    return Math.round(this.currentFps);
  }

  public getCharacterMetrics(): {
    normalizeScale: number;
    normalizeOffset: [number, number, number];
    capsule: { radius: number; halfSegment: number; center: [number, number, number] };
  } {
    const activeModel = this.pendingRawModel ?? this.rig.rootGroup;
    const scale = Number(activeModel.userData?.importNormalizationScale) || 1;
    const pivot = activeModel.userData?.importOriginalPivot;
    const offset: [number, number, number] =
      Array.isArray(pivot) && pivot.length === 3
        ? [Number(pivot[0]) || 0, Number(pivot[1]) || 0, Number(pivot[2]) || 0]
        : [0, 0, 0];
    const cap = this.importedModelCapsule;
    const radius = Number(cap?.userData?.radius) || 0.35;
    const halfSegment = Number(cap?.userData?.halfSegment) || 0.55;
    const center: [number, number, number] = cap
      ? [
          Number(cap.position.x.toFixed(3)),
          Number(cap.position.y.toFixed(3)),
          Number(cap.position.z.toFixed(3)),
        ]
      : [0, Number((radius + halfSegment).toFixed(3)), 0];
    return {
      normalizeScale: Number(scale.toFixed(4)),
      normalizeOffset: offset,
      capsule: {
        radius: Number(radius.toFixed(3)),
        halfSegment: Number(halfSegment.toFixed(3)),
        center,
      },
    };
  }

  public setSkeletonVisible(visible: boolean) {
    if (this.skeletonHelper) this.skeletonHelper.visible = visible;
  }

  public setRigEditorEnabled(enabled: boolean) { this.rigEditor.setEnabled(enabled); }
  public selectRigBone(name: string | null) { this.rigEditor.selectBone(name); }
  public setRigTransformMode(mode: 'translate' | 'rotate') { this.rigEditor.setTransformMode(mode); }
  public setRigMirror(enabled: boolean) { this.rigEditor.setMirror(enabled); }
  public setRigOnlySelectedBone(enabled: boolean) { this.rigEditor.setOnlySelectedBone(enabled); }
  public setRigDisplayScale(scale: number) { this.rigEditor.setDisplayScale(scale); }
  public setRigXray(enabled: boolean) { this.rigEditor.setXray(enabled); }
  public setRigVisibilityGroup(group: RigVisibilityGroup, visible: boolean) { this.rigEditor.setVisibilityGroup(group, visible); }
  public setRigIsolatedMesh(name: string | null) { this.rigEditor.setIsolatedMesh(name); }
  public setRigHeatmapBone(name: string | null) { this.rigEditor.setHeatmapBone(name); }
  public getRigMeshNames() { return this.rigEditor.getMeshNames(); }
  public getRigBoneDistances(name: string) { return this.rigEditor.getBoneDistances(name); }
  public renameRigBone(name: string, nextName: string) { this.rigEditor.renameBone(name, nextName); }
  public addRigBone(name: string, parentName: string) { return this.rigEditor.addBone(name, parentName); }
  public deleteRigBone(name: string) { this.rigEditor.deleteBone(name); }
  public reparentRigBone(name: string, parentName: string) { this.rigEditor.reparentBone(name, parentName); }
  public snapRigBone(name: string) { this.rigEditor.snapBoneToNearestMesh(name); }
  public resetRigBone(name: string) { this.rigEditor.resetBone(name); }
  public resetRig() { this.rigEditor.resetAll(); }
  public undoRigEdit() { this.rigEditor.undo(); }
  public redoRigEdit() { this.rigEditor.redo(); }
  public getRigUndoState() { return { undo: this.rigEditor.undoCount, redo: this.rigEditor.redoCount }; }
  public reskinRigBoneRegion(name: string) { return this.rigEditor.reskinBoneRegion(name); }

  public setSocketGizmosVisible(visible: boolean) {
    this.sockets.setGizmosVisible(visible);
  }

  public setHitboxesVisible(visible: boolean) {
    this.hitboxes.setVisible(visible);
  }

  public selectSocketForGizmo(socketName: string | null, mode: 'translate' | 'rotate' = 'translate') {
    if (!socketName || this.inPlaytest) {
      this.transformControls.detach();
      return;
    }
    const obj = this.sockets.getSocketObject(socketName);
    if (obj) {
      this.transformControls.setMode(mode);
      this.transformControls.attach(obj);
    } else {
      this.transformControls.detach();
    }
  }

  public setEquippedProp(propId: PropWeaponId) {
    if (!this.hasValidRig()) return;
    this.transformControls.detach();
    this.sockets.equipWeaponProp(propId);
  }

  public async equipCustomItemGlb(file: File, socketName: string): Promise<string> {
    if (!this.hasValidRig()) throw new Error('Cần rig nhân vật trước khi gắn vật phẩm.');
    const buffer = await file.arrayBuffer();
    const loader = new GLTFLoader();
    const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
      loader.parse(buffer, '', resolve, reject);
    });
    const group = gltf.scene;
    group.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
      }
    });
    const box = new THREE.Box3().setFromObject(group);
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z);
    if (maxDim > 2.5 || (maxDim > 0 && maxDim < 0.08)) {
      const targetScale = 1.0 / maxDim;
      group.scale.multiplyScalar(targetScale);
    }
    this.transformControls.detach();
    const ok = this.sockets.attachCustomPropToSocket(group, socketName);
    if (!ok) {
      throw new Error(this.sockets.getWarningMessage() ?? 'Không gắn được vật phẩm vào socket.');
    }
    return file.name;
  }

  public setVfxData(presets: VfxPreset[], bindings: VfxBinding[]) {
    this.vfx.setPresets(presets);
    this.vfx.setBindings(bindings);
  }

  public setCombatMoves(moves: CombatMoveDef[], activeMove: CombatMoveDef | null) {
    this.allMoves = moves;
    this.currentMove = activeMove;
    this.vfx.setActiveMove(activeMove?.id ?? null);
    this.playtest?.updateData(moves, this.derivePlaytestClips());
  }

  private derivePlaytestClips() {
    const names = this.rig.clips.map((c) => c.name);
    const find = (re: RegExp) => names.find((n) => re.test(n)) ?? names[0] ?? 'Idle';
    return {
      idleClipName: find(/idle/i),
      runClipName: find(/run|walk/i),
      dashClipName: find(/dash|dodge|roll/i),
    };
  }

  public selectClip(clipName: string) {
    this.selectClipWithOptions(clipName);
  }

  public selectClipWithOptions(
    clipName: string,
    options?: { loop?: boolean; speed?: number }
  ) {
    if (!this.hasValidRig() || !this.mixer) return;
    const norm = normalizeClipName(clipName);
    const clip = this.rig.clips.find((c) => normalizeClipName(c.name) === norm) ?? this.rig.clips[0];
    if (!clip) return;

    this.currentClipName = normalizeClipName(clip.name);
    this.mixer.stopAllAction();
    this.currentAction = this.mixer.clipAction(clip);
    this.currentAction.reset();
    const shouldLoop = options?.loop ?? true;
    this.currentAction.setLoop(
      shouldLoop ? THREE.LoopRepeat : THREE.LoopOnce,
      shouldLoop ? Infinity : 1
    );
    this.currentAction.clampWhenFinished = !shouldLoop;
    if (options?.speed !== undefined) {
      this.playbackSpeed = options.speed;
    }
    this.currentAction.play();
    this.currentAction.paused = !this.isPlaying;
    this.prevClipTime = 0;
    this.vfx.seek(0);
    this.emitPlayback();
  }

  public crossFadeToClip(
    clipName: string,
    fadeDurationSec: number,
    loop = true,
    speed = 1
  ): { clipDuration: number } | null {
    if (!this.hasValidRig() || !this.mixer) return null;
    const norm = normalizeClipName(clipName);
    const clip = this.rig.clips.find((c) => normalizeClipName(c.name) === norm);
    if (!clip) return null;

    const nextAction = this.mixer.clipAction(clip);
    nextAction.enabled = true;
    nextAction.reset();
    nextAction.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1);
    nextAction.clampWhenFinished = !loop;
    nextAction.setEffectiveTimeScale(speed);
    nextAction.setEffectiveWeight(1);
    nextAction.play();

    if (this.currentAction && this.currentAction !== nextAction) {
      const fade = Math.max(0.01, fadeDurationSec);
      this.currentAction.crossFadeTo(nextAction, fade, false);
    }

    this.currentAction = nextAction;
    this.currentClipName = norm;
    this.isPlaying = true;
    this.playbackSpeed = 1; // effectiveTimeScale on action handles speed
    this.prevClipTime = 0;
    this.emitPlayback();
    return { clipDuration: clip.duration };
  }

  public getCurrentActionProgress(): { normalizedTime: number; timeSec: number; durationSec: number } {
    if (!this.currentAction) return { normalizedTime: 0, timeSec: 0, durationSec: 1 };
    const dur = Math.max(0.001, this.currentAction.getClip().duration);
    const t = this.currentAction.time;
    return { normalizedTime: Math.min(1, t / dur), timeSec: t, durationSec: dur };
  }

  public setPlaying(playing: boolean) {
    if (!this.hasValidRig()) {
      this.isPlaying = false;
      this.emitPlayback();
      return;
    }
    this.isPlaying = playing;
    if (this.currentAction) {
      this.currentAction.paused = !playing;
    }
    this.emitPlayback();
  }

  public setPlaybackSpeed(speed: number) {
    this.playbackSpeed = speed;
  }

  public seekTime(timeSec: number) {
    if (!this.currentAction) return;
    const duration = this.currentAction.getClip().duration;
    const clamped = Math.max(0, Math.min(duration, timeSec));
    this.currentAction.time = clamped;
    this.mixer?.update(0);
    this.prevClipTime = clamped;
    this.vfx.seek(clamped);
    this.emitPlayback();
  }

  public setPlaytestKeyInputMap(map: Record<string, CombatInputType>) {
    this.playtestKeyInputMap = { ...map };
    this.playtest?.setKeyInputMap(map);
  }

  public enterPlaytest() {
    if (this.inPlaytest || !this.hasValidRig()) return;
    this.inPlaytest = true;
    this.transformControls.detach();
    this.controls.enabled = false;
    this.hitboxes.setVisible(false);
    this.sockets.setGizmosVisible(false);
    if (this.currentAction) this.currentAction.paused = true;

    if (!this.playtest) {
      this.playtest = new PlaytestController({
        scene: this.scene,
        camera: this.camera,
        characterRoot: this.rig.rootGroup,
        clips: this.rig.clips,
        sockets: this.sockets,
        vfx: this.vfx,
        moves: this.allMoves,
        config: this.derivePlaytestClips(),
        onHudUpdate: this.callbacks.onPlaytestHud,
      });
      this.playtest.setKeyInputMap(this.playtestKeyInputMap);
    } else {
      this.playtest.updateData(this.allMoves, this.derivePlaytestClips());
      this.playtest.setKeyInputMap(this.playtestKeyInputMap);
    }
    this.playtest.enter();
  }

  public exitPlaytest() {
    if (!this.inPlaytest) return;
    this.inPlaytest = false;
    this.playtest?.exit();
    this.controls.enabled = true;
    this.controls.update();
    this.hitboxes.setVisible(true);
    this.sockets.setGizmosVisible(true);
    if (this.currentAction) {
      this.currentAction.reset();
      this.currentAction.play();
      this.currentAction.paused = !this.isPlaying;
    }
  }

  public triggerPlaytestInput(input: CombatInputType) {
    this.playtest?.triggerInput(input);
  }

  public resetPlaytestDummy() {
    this.playtest?.resetDummy();
  }

  /**
   * Import an external rigged .glb file, preserving any existing `socket_*` nodes
   * or auto-building combat sockets on the new skeleton.
   */
  public async importGlbFile(file: File): Promise<{
    characterName: string;
    detectedSockets: string[];
    clips: THREE.AnimationClip[];
    boneNames: string[];
    warning: string | null;
    rigValid: boolean;
  }> {
    const buffer = await file.arrayBuffer();
    const loader = new GLTFLoader();
    const gltf = await new Promise<any>((resolve, reject) => {
      loader.parse(buffer, '', resolve, reject);
    });

    // Clean previous rig
    this.exitPlaytest();
    this.transformControls.detach();
    this.hitboxes.dispose();
    this.sockets.dispose();
    this.playtest?.dispose();
    this.playtest = null;
    this.mixer?.stopAllAction();
    this.mixer = null;
    this.currentAction = null;
    this.clearPendingTemplatePreview();
    if (this.pendingRawModel) this.scene.remove(this.pendingRawModel);
    this.pendingRawModel = null;
    this.pendingRawClips = [];
    if (this.skeletonHelper) {
      this.scene.remove(this.skeletonHelper);
      this.skeletonHelper.dispose();
    }
    this.scene.remove(this.rig.rootGroup);

    const assetRoot = gltf.scene as THREE.Group;
    const normalizedRoot = normalizeImportedModelPivot(assetRoot, file.name.replace(/\.(glb|gltf)$/i, ''));
    const initialRigInfo = inspectAnimationRig(normalizedRoot);
    const rootGroup = initialRigInfo.valid
      ? cloneSkeleton(normalizedRoot) as THREE.Group
      : normalizedRoot;
    rootGroup.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
      }
    });

    // Keep only real imported bones. Never add a synthetic root to a raw mesh.
    let skeleton: THREE.Skeleton | null = null;
    rootGroup.traverse((obj) => {
      if (!skeleton && (obj as THREE.SkinnedMesh).isSkinnedMesh) {
        skeleton = (obj as THREE.SkinnedMesh).skeleton;
      }
    });
    if (!skeleton) {
      const bones: THREE.Bone[] = [];
      rootGroup.traverse((obj) => {
        if ((obj as THREE.Bone).isBone) bones.push(obj as THREE.Bone);
      });
      skeleton = new THREE.Skeleton(bones);
    }

    resetSkeletonToBindPose(rootGroup, skeleton);

    const rigValid = hasValidRig(rootGroup);
    const clips: THREE.AnimationClip[] = rigValid && Array.isArray(gltf.animations)
      ? gltf.animations
      : [];

    const bonesByName: Record<string, THREE.Bone> = {};
    for (const b of skeleton.bones) bonesByName[b.name] = b;

    const skeletonRootBone = skeleton.bones[0] ?? new THREE.Bone();
    this.rig = {
      rootGroup,
      skeletonRootBone,
      skeleton,
      bonesByName,
      clips,
      characterName: rootGroup.name,
    };
    this.activeModelHasValidRig = rigValid;

    this.scene.add(rootGroup);
    this.skeletonHelper = new THREE.SkeletonHelper(rootGroup);
    this.skeletonHelper.visible = false;
    this.scene.add(this.skeletonHelper);

    this.mixer = rigValid ? new THREE.AnimationMixer(rootGroup) : null;
    this.sockets = new WeaponSockets(skeleton, 'default', rigValid);
    const detectedSockets = rigValid ? this.sockets.adoptSocketsFromImportedRoot(rootGroup) : [];
    if (rigValid) this.poseController.setSkeleton(skeleton, this.currentSkeletonType);
    this.rigEditor.setRig(rootGroup, skeleton, this.skeletonHelper, clips);

    const capsuleFit = this.updateImportedModelCapsule(rootGroup);
    const trackDiagnostics = rigValid ? remapAnimationTracksToSkeleton(skeleton, clips) : [];
    this.logImportedModelDiagnostics(rootGroup, skeleton, clips, trackDiagnostics);
    const trackWarnings = describeClipTrackCompatibility(trackDiagnostics);
    const warning = !rigValid
      ? 'Model chưa có rig. Hãy chạy Auto-Rig hoặc Rig Editor.'
      : trackWarnings[0] ?? this.sockets.getWarningMessage();

    if (rigValid && clips.length > 0) {
      this.selectClip(clips[0].name);
    }

    if (capsuleFit) {
      console.log('[Imported model capsule fit]', {
        radius: capsuleFit.radius,
        halfSegment: capsuleFit.halfSegment,
        centerWorld: capsuleFit.centerWorld.toArray(),
        capsuleWorldPosition: capsuleFit.mesh.getWorldPosition(new THREE.Vector3()).toArray(),
      });
    }

    return {
      characterName: rootGroup.name,
      detectedSockets,
      clips,
      boneNames: skeleton.bones.map((b) => b.name),
      warning,
      rigValid,
    };
  }

  // === PHASE R: QUICK AUTO-RIG HOOKS ===

  public getBoneHierarchy(): { name: string; parentName: string | null; depth: number }[] {
    const out: { name: string; parentName: string | null; depth: number }[] = [];
    const activeSkeleton = this.pendingTemplateSkeleton?.skeleton ?? this.rig.skeleton;
    for (const b of activeSkeleton.bones) {
      let depth = 0;
      let curr: THREE.Object3D | null = b.parent;
      while (curr && (curr as THREE.Bone).isBone) {
        depth++;
        curr = curr.parent;
      }
      const parentName = b.parent && (b.parent as THREE.Bone).isBone ? b.parent.name : null;
      out.push({ name: b.name, parentName, depth });
    }
    return out;
  }

  public getSkeletonType(): SkeletonType {
    return this.currentSkeletonType;
  }

  public async stageModelForAutoRig(file: File | 'sample'): Promise<ModelAnalysisReport> {
    this.exitPlaytest();
    this.exitPoseAnimateMode();
    this.mixer?.stopAllAction();
    this.mixer = null;
    this.currentAction = null;
    this.activeModelHasValidRig = false;
    this.hitboxes.dispose();
    this.stagedOldHelperVisibility = this.skeletonHelper?.visible ?? null;
    if (this.skeletonHelper) this.skeletonHelper.visible = false;
    let group: THREE.Group;
    let modelName: string;
    let importedClips: THREE.AnimationClip[] = [];

    if (file === 'sample') {
      group = buildUnriggedSampleMesh();
      modelName = 'Unrigged_Knight_Mesh';
    } else {
      const buffer = await file.arrayBuffer();
      const loader = new GLTFLoader();
      const gltf = await new Promise<any>((resolve, reject) => {
        loader.parse(buffer, '', resolve, reject);
      });
      importedClips = Array.isArray(gltf.animations) ? gltf.animations : [];
      modelName = file.name.replace(/\.(glb|gltf)$/i, '');
      group = normalizeImportedModelPivot(gltf.scene as THREE.Group, modelName);
    }

    group.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
      }
    });

    const report = analyzeImportedModel(group, modelName);

    // Clear previous staged raw model if any
    this.clearPendingTemplatePreview();
    if (this.pendingRawModel) {
      this.scene.remove(this.pendingRawModel);
    }
    this.pendingRawModel = group;
    this.pendingRawClips = importedClips;
    this.rig.rootGroup.visible = false;
    this.scene.add(group);
    this.updateImportedModelCapsule(group);
    const stagedBones: THREE.Bone[] = [];
    group.traverse((obj) => {
      if ((obj as THREE.Bone).isBone) stagedBones.push(obj as THREE.Bone);
    });
    const stagedSkeleton = new THREE.Skeleton(stagedBones);
    this.logImportedModelDiagnostics(group, stagedSkeleton, importedClips);
    return report;
  }

  public previewAutoRigSkeleton(
    skeletonType: SkeletonType,
    templateOptions?: { templateId?: RigTemplateId; extras?: RigExtras; headStiffness?: number }
  ) {
    const targetGroup = this.pendingRawModel;
    if (!targetGroup) throw new Error('Nạp model trước khi dựng template rig.');
    if (skeletonType === 'none') throw new Error('Chọn template hoặc dùng skeleton có sẵn.');
    this.clearPendingTemplatePreview();
    const report = analyzeImportedModel(targetGroup, targetGroup.name);
    const bounds = getRigModelBounds(targetGroup);
    const center = bounds.getCenter(new THREE.Vector3());
    const modelHeight = bounds.getSize(new THREE.Vector3()).y;
    const preview = buildTemplateSkeleton(skeletonType, Math.max(0.6, modelHeight || report.heightMeters || 1.75), {
      ...templateOptions,
      rootOrigin: bounds.isEmpty() ? [0, 0, 0] : [center.x, bounds.min.y, center.z],
    });
    targetGroup.add(preview.rootBone);
    targetGroup.updateMatrixWorld(true);
    this.updateImportedModelCapsule(targetGroup);
    this.pendingTemplateSkeleton = preview;
    this.stagedSkeletonHelper = new THREE.SkeletonHelper(targetGroup);
    this.stagedSkeletonHelper.visible = true;
    this.scene.add(this.stagedSkeletonHelper);
    this.rigEditor.setRig(targetGroup, preview.skeleton, this.stagedSkeletonHelper, this.pendingRawClips);
    this.callbacks.onRigStructureChanged?.();
  }

  private clearPendingTemplatePreview(removeBone = true) {
    if (removeBone && this.pendingTemplateSkeleton?.rootBone.parent) {
      this.pendingTemplateSkeleton.rootBone.removeFromParent();
    }
    if (this.stagedSkeletonHelper) {
      this.scene.remove(this.stagedSkeletonHelper);
      this.stagedSkeletonHelper.dispose();
      this.stagedSkeletonHelper = null;
    }
    this.pendingTemplateSkeleton = null;
  }

  public cancelStagedAutoRig() {
    this.clearPendingTemplatePreview();
    if (this.pendingRawModel) {
      this.scene.remove(this.pendingRawModel);
      this.pendingRawModel = null;
    }
    this.pendingRawClips = [];
    this.rig.rootGroup.visible = true;
    this.activeModelHasValidRig = hasValidRig(this.rig.rootGroup);
    this.mixer = this.activeModelHasValidRig ? new THREE.AnimationMixer(this.rig.rootGroup) : null;
    if (this.skeletonHelper && this.stagedOldHelperVisibility !== null) {
      this.skeletonHelper.visible = this.stagedOldHelperVisibility;
    }
    this.stagedOldHelperVisibility = null;
    this.updateImportedModelCapsule(this.rig.rootGroup);
    if (this.skeletonHelper) this.rigEditor.setRig(this.rig.rootGroup, this.rig.skeleton, this.skeletonHelper, this.rig.clips);
    if (this.activeModelHasValidRig) this.selectClip(this.currentClipName);
    this.callbacks.onRigStructureChanged?.();
  }

  public executeAutoRig(
    skeletonType: SkeletonType,
    useExistingSkeleton = false,
    templateOptions?: { templateId?: RigTemplateId; extras?: RigExtras; headStiffness?: number }
  ): {
    summary: RigQualitySummary;
    boneNames: string[];
    clips: THREE.AnimationClip[];
    characterName: string;
  } {
    const targetGroup = this.pendingRawModel ?? this.rig.rootGroup;
    let skeleton: THREE.Skeleton;
    let summary: RigQualitySummary;
    let nextSkeletonType = skeletonType;
    const clips = this.pendingRawClips.length > 0 ? this.pendingRawClips : this.rig.clips.map((clip) => clip.clone());
    const clipSourceSkeleton = this.pendingRawClips.length > 0
      ? inspectExistingSkeleton(targetGroup).skeleton ?? this.rig.skeleton
      : this.rig.skeleton;

    if (useExistingSkeleton) {
      this.clearPendingTemplatePreview();
      const inspection = inspectExistingSkeleton(targetGroup);
      if (inspection.blockingIssues.length > 0 || !inspection.skeleton) {
        throw new Error(inspection.blockingIssues.join(' '));
      }
      skeleton = inspection.skeleton;
      resetSkeletonToBindPose(targetGroup, skeleton);
      const mappingWarnings = mapExistingBoneNamesToStandard(skeleton, clips);
      retargetClipRotationsToSkeleton(clipSourceSkeleton, skeleton, clips);
      retargetClipTranslationsToSkeleton(skeleton, clips);
      summary = {
        boneCount: skeleton.bones.length,
        skinnedMeshCount: inspection.skinnedMeshCount,
        softSkinnedMeshCount: inspection.skinnedMeshCount,
        rigidMeshCount: 0,
        unskinnedMeshNames: [],
        skeletonType: 'human',
        valid: true,
        dominantVertexCounts: inspection.dominantVertexCounts,
        blockingIssues: [],
        warnings: [...inspection.warnings, ...mappingWarnings],
      };
      nextSkeletonType = 'human';
    } else {
      if (skeletonType === 'none') {
        throw new Error('Chưa chọn template. Hãy chọn template hoặc dùng skeleton có sẵn.');
      }
      this.rigEditor.prepareForSkinning();
      const result = autoWeightSkinGroup(targetGroup, skeletonType, {
        ...templateOptions,
        templateSkeleton: this.pendingTemplateSkeleton ?? undefined,
      });
      skeleton = result.skeleton;
      retargetClipRotationsToSkeleton(clipSourceSkeleton, skeleton, clips);
      retargetClipTranslationsToSkeleton(skeleton, clips, true);
      summary = result.summary;
      if (!summary.valid) {
        throw new Error(summary.blockingIssues?.join(' ') || 'Kiểm tra chất lượng rig thất bại.');
      }
      this.clearPendingTemplatePreview(false);
    }

    const trackDiagnostics = remapAnimationTracksToSkeleton(skeleton, clips);
    summary.warnings ??= [];
    summary.warnings.push(...describeClipTrackCompatibility(trackDiagnostics));

    if (this.importedModelCapsule) {
      this.importedModelCapsule.removeFromParent();
      this.importedModelCapsule.geometry.dispose();
      const capsuleMaterials = Array.isArray(this.importedModelCapsule.material)
        ? this.importedModelCapsule.material
        : [this.importedModelCapsule.material];
      capsuleMaterials.forEach((material) => material.dispose());
      this.importedModelCapsule = null;
    }
    const riggedRoot = cloneSkeleton(targetGroup) as THREE.Group;
    let clonedSkeleton: THREE.Skeleton | null = null;
    riggedRoot.traverse((object) => {
      if (!clonedSkeleton && (object as THREE.SkinnedMesh).isSkinnedMesh) {
        clonedSkeleton = (object as THREE.SkinnedMesh).skeleton;
      }
    });
    if (!clonedSkeleton || !hasValidRig(riggedRoot)) {
      throw new Error('Model chÆ°a cÃ³ rig há»£p lá»‡ sau Auto-Rig.');
    }
    skeleton = clonedSkeleton;
    resetSkeletonToBindPose(riggedRoot, skeleton);

    this.exitPlaytest();
    this.exitPoseAnimateMode();
    this.transformControls.detach();
    this.hitboxes.dispose();
    this.sockets.dispose();
    this.playtest?.dispose();
    this.playtest = null;
    this.mixer?.stopAllAction();
    this.mixer = null;
    if (this.skeletonHelper) {
      this.scene.remove(this.skeletonHelper);
      this.skeletonHelper.dispose();
      this.skeletonHelper = null;
    }
    this.stagedOldHelperVisibility = null;
    this.scene.remove(targetGroup);
    this.scene.remove(this.rig.rootGroup);
    this.scene.add(riggedRoot);

    this.pendingRawModel = null;
    this.pendingRawClips = [];
    this.currentSkeletonType = nextSkeletonType;
    riggedRoot.visible = true;
    const bonesByName: Record<string, THREE.Bone> = {};
    for (const b of skeleton.bones) bonesByName[b.name] = b;

    const preservedClips = clips;
    this.rig = {
      rootGroup: riggedRoot,
      skeletonRootBone: skeleton.bones[0],
      skeleton,
      bonesByName,
      clips: preservedClips,
      characterName: riggedRoot.name || 'Rigged_Character',
    };
    this.activeModelHasValidRig = true;
    this.updateImportedModelCapsule(riggedRoot);
    this.logImportedModelDiagnostics(riggedRoot, skeleton, clips, trackDiagnostics);

    this.skeletonHelper = new THREE.SkeletonHelper(riggedRoot);
    this.skeletonHelper.visible = true;
    this.scene.add(this.skeletonHelper);

    this.mixer = new THREE.AnimationMixer(riggedRoot);
    this.sockets = new WeaponSockets(skeleton, 'default');
    this.sockets.adoptSocketsFromImportedRoot(riggedRoot);
    this.poseController.setSkeleton(skeleton, nextSkeletonType);
    this.rigEditor.setRig(riggedRoot, skeleton, this.skeletonHelper, preservedClips);

    const idle = preservedClips.find((c) => /idle/i.test(c.name)) ?? preservedClips[0];
    if (idle) this.selectClip(idle.name);

    return {
      summary,
      boneNames: skeleton.bones.map((b) => b.name),
      clips: preservedClips,
      characterName: this.rig.characterName,
    };
  }

  // === PHASE K & K+: POSE & KEYFRAME ANIMATOR HOOKS ===

  public enterPoseAnimateMode() {
    if (this.inPoseAnimate || !this.hasValidRig() || !this.mixer) return;
    this.inPoseAnimate = true;
    this.exitPlaytest();
    this.hitboxes.setVisible(false);
    this.sockets.setGizmosVisible(false);
    // Pause main AnimationPlayer mixer so it never overwrites the user's pose
    if (this.currentAction) this.currentAction.paused = true;
    this.mixer.stopAllAction();
    this.authoredPreviewPlaying = false;
    this.poseController.enter();
  }

  public exitPoseAnimateMode() {
    if (!this.inPoseAnimate) return;
    this.inPoseAnimate = false;
    this.authoredPreviewPlaying = false;
    this.authoredPreviewAction?.stop();
    this.authoredPreviewAction = null;
    this.poseController.exit();
    this.hitboxes.setVisible(true);
    this.sockets.setGizmosVisible(true);
    // Restore AnimationPlayer cleanly
    this.selectClip(this.currentClipName);
  }

  public setAuthoredPreview(clip: THREE.AnimationClip, playing: boolean, frame: number) {
    if (!this.inPoseAnimate || !this.mixer) return;
    this.authoredPreviewPlaying = playing;

    this.mixer.stopAllAction();
    this.authoredPreviewAction = this.mixer.clipAction(clip);
    this.authoredPreviewAction.reset();
    this.authoredPreviewAction.setLoop(THREE.LoopRepeat, Infinity);
    this.authoredPreviewAction.time = Math.max(0, Math.min(clip.duration, frame / 30));
    this.authoredPreviewAction.play();
    this.authoredPreviewAction.paused = !playing;
    this.mixer.update(0);
    this.poseController.tickSync();
  }

  public saveAuthoredClipToLibrary(clip: THREE.AnimationClip): { name: string; duration: number }[] {
    const norm = normalizeClipName(clip.name);
    const cloned = clip.clone();
    cloned.name = norm;
    const idx = this.rig.clips.findIndex((c) => normalizeClipName(c.name) === norm);
    if (idx >= 0) {
      this.rig.clips[idx] = cloned;
    } else {
      this.rig.clips.push(cloned);
    }
    return this.rig.clips.map((c) => ({ name: normalizeClipName(c.name), duration: c.duration }));
  }

  public renameClipInLibrary(oldName: string, newName: string) {
    const oldNorm = normalizeClipName(oldName);
    const newNorm = normalizeClipName(newName);
    const clip = this.rig.clips.find((c) => normalizeClipName(c.name) === oldNorm);
    if (clip && newNorm) {
      clip.name = newNorm;
      if (this.currentClipName === oldNorm) this.currentClipName = newNorm;
    }
  }

  public duplicateClipInLibrary(sourceName: string, newName: string): THREE.AnimationClip | null {
    const srcNorm = normalizeClipName(sourceName);
    const newNorm = normalizeClipName(newName);
    const src = this.rig.clips.find((c) => normalizeClipName(c.name) === srcNorm);
    if (!src || !newNorm) return null;
    const copy = src.clone();
    copy.name = newNorm;
    this.rig.clips.push(copy);
    return copy;
  }

  public deleteClipFromLibrary(clipName: string) {
    const norm = normalizeClipName(clipName);
    const idx = this.rig.clips.findIndex((c) => normalizeClipName(c.name) === norm);
    if (idx >= 0) {
      const [removed] = this.rig.clips.splice(idx, 1);
      this.mixer?.uncacheClip(removed);
    }
  }

  public trimClipInLibrary(
    clipName: string,
    startSec: number,
    endSec: number
  ): THREE.AnimationClip | null {
    const norm = normalizeClipName(clipName);
    const idx = this.rig.clips.findIndex((c) => normalizeClipName(c.name) === norm);
    if (idx < 0) return null;
    const src = this.rig.clips[idx];
    const clampedStart = Math.max(0, Math.min(src.duration - 0.05, startSec));
    const clampedEnd = Math.max(clampedStart + 0.05, Math.min(src.duration, endSec));
    const newDuration = Number((clampedEnd - clampedStart).toFixed(4));

    const trimmedTracks: THREE.KeyframeTrack[] = [];
    for (const track of src.tracks) {
      const valueSize = track.getValueSize();
      const times: number[] = [];
      const values: number[] = [];

      // Sample exact start boundary
      const startSample = this.sampleTrackAtTime(track, clampedStart, valueSize);
      times.push(0);
      values.push(...startSample);

      for (let i = 0; i < track.times.length; i++) {
        const t = track.times[i];
        if (t > clampedStart + 1e-4 && t < clampedEnd - 1e-4) {
          times.push(Number((t - clampedStart).toFixed(4)));
          for (let k = 0; k < valueSize; k++) {
            values.push(track.values[i * valueSize + k]);
          }
        }
      }

      // Sample exact end boundary
      const endSample = this.sampleTrackAtTime(track, clampedEnd, valueSize);
      times.push(newDuration);
      values.push(...endSample);

      const TrackCtor = track.constructor as new (
        name: string,
        times: ArrayLike<number>,
        values: ArrayLike<number>
      ) => THREE.KeyframeTrack;
      trimmedTracks.push(new TrackCtor(track.name, times, values));
    }

    const trimmed = new THREE.AnimationClip(src.name, newDuration, trimmedTracks);
    this.mixer?.uncacheClip(src);
    this.rig.clips[idx] = trimmed;
    return trimmed;
  }

  private sampleTrackAtTime(
    track: THREE.KeyframeTrack,
    timeSec: number,
    valueSize: number
  ): number[] {
    if (track.times.length === 0) return new Array(valueSize).fill(0);
    if (timeSec <= track.times[0]) {
      return Array.from(track.values.slice(0, valueSize));
    }
    const lastIdx = track.times.length - 1;
    if (timeSec >= track.times[lastIdx]) {
      return Array.from(track.values.slice(lastIdx * valueSize, (lastIdx + 1) * valueSize));
    }
    const interp = track.createInterpolant();
    const out = interp.evaluate(timeSec);
    return Array.from(out.slice(0, valueSize));
  }

  public async importExternalClipFile(file: File): Promise<{
    clips: THREE.AnimationClip[];
    matchedTracks: number;
    totalTracks: number;
    warnings: string[];
  }> {
    if (!this.hasValidRig()) {
      throw new Error('Cần rig nhân vật trước khi nhập animation clip.');
    }
    const buffer = await file.arrayBuffer();
    const lower = file.name.toLowerCase();
    let rawClips: THREE.AnimationClip[] = [];

    if (lower.endsWith('.fbx')) {
      const fbxLoader = new FBXLoader();
      const fbxGroup = fbxLoader.parse(buffer, '');
      rawClips = Array.isArray((fbxGroup as { animations?: THREE.AnimationClip[] }).animations)
        ? (fbxGroup as { animations: THREE.AnimationClip[] }).animations
        : [];
    } else {
      const gltfLoader = new GLTFLoader();
      const gltf = await new Promise<{ animations?: THREE.AnimationClip[] }>((resolve, reject) => {
        gltfLoader.parse(buffer, '', resolve, reject);
      });
      rawClips = Array.isArray(gltf.animations) ? gltf.animations : [];
    }

    if (rawClips.length === 0) {
      throw new Error(`Không tìm thấy animation clip nào trong "${file.name}".`);
    }

    const clonedClips = rawClips.map((c, idx) => {
      const clone = c.clone();
      clone.name = normalizeClipName(
        c.name && c.name !== 'mixamo.com'
          ? c.name
          : `${file.name.replace(/\.(glb|gltf|fbx)$/i, '')}_${idx + 1}`
      );
      return clone;
    });

    const diagnostics = remapAnimationTracksToSkeleton(this.rig.skeleton, clonedClips);
    let matchedTracks = 0;
    let totalTracks = 0;
    for (const d of diagnostics) {
      matchedTracks += d.matchedTrackCount;
      totalTracks += d.totalTrackCount;
    }
    const warnings = describeClipTrackCompatibility(diagnostics);

    for (const clip of clonedClips) {
      this.saveAuthoredClipToLibrary(clip);
    }

    return {
      clips: clonedClips,
      matchedTracks,
      totalTracks,
      warnings,
    };
  }

  public applySocketDefs(defs: SocketDef[]) {
    this.sockets.applySocketDefs(defs);
  }

  private emitPlayback() {
    const dur = this.currentAction?.getClip().duration ?? 1;
    const t = this.currentAction?.time ?? 0;
    this.callbacks.onPlaybackTick({
      clipName: this.currentClipName,
      currentTime: t,
      duration: dur,
      isPlaying: this.isPlaying,
    });
  }

  private handleResize = () => {
    if (this.disposed) return;
    const w = this.container.clientWidth || 1280;
    const h = this.container.clientHeight || 720;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  };

  private afterDraw(cb: () => void) {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.disposed) return;
      const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 80);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  private tick = () => {
    if (this.disposed) return;
    const now = performance.now();
    const capsuleModel = this.importedModelCapsule?.parent;
    if (capsuleModel) {
      capsuleModel.getWorldScale(this.currentImportedModelScale);
      if (capsuleModel && this.currentImportedModelScale.distanceToSquared(this.importedModelCapsuleScale) > 1e-12) {
        this.updateImportedModelCapsule(capsuleModel);
      }
    }
    this.rigEditor?.tick();
    const realDelta = Math.min(0.05, Math.max(0.0001, (now - this.lastTimestamp) / 1000));
    this.lastTimestamp = now;
    const instFps = 1 / Math.max(0.001, realDelta);
    this.currentFps = this.currentFps * 0.9 + instFps * 0.1;

    if (this.inPlaytest && this.playtest) {
      this.playtest.update(realDelta);
    } else if (this.inPoseAnimate) {
      this.controls.update();
      if (this.authoredPreviewAction) this.mixer?.update(this.authoredPreviewPlaying ? realDelta : 0);
      if (this.authoredPreviewPlaying && this.authoredPreviewAction) {
        const clip = this.authoredPreviewAction.getClip();
        if (this.authoredPreviewAction.time >= clip.duration) {
          this.authoredPreviewAction.time = 0;
        }
        this.poseController.tickSync();
        this.callbacks.onPlaybackTick({
          clipName: clip.name,
          currentTime: this.authoredPreviewAction.time,
          duration: clip.duration,
          isPlaying: true,
        });
      }
    } else {
      this.controls.update();
      this.mixer?.update(this.currentAction && this.isPlaying ? realDelta * this.playbackSpeed : 0);

      if (this.currentAction) {
        const clip = this.currentAction.getClip();
        const duration = clip.duration;

        if (this.isPlaying) {
          if (this.currentAction.time >= duration) {
            this.currentAction.time = 0;
          }
        }

        const currTime = this.currentAction.time;
        this.hitboxes.syncMove(this.currentMove, this.sockets, currTime, duration);
        this.vfx.update(realDelta, this.prevClipTime, currTime, duration, this.isPlaying);
        this.prevClipTime = currTime;

        if (this.isPlaying) {
          this.emitPlayback();
        }
      }
    }

    this.renderer.render(this.scene, this.camera);
    if (this.isSoftwareGl) {
      this.afterDraw(this.tick);
    } else {
      this.frameId = requestAnimationFrame(this.tick);
    }
  };

  public dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    clearTimeout(this.frameId);
    window.removeEventListener('resize', this.handleResize);

    const canvas = this.renderer.domElement;
    canvas.removeEventListener('webglcontextlost', this.handleContextLost);
    canvas.removeEventListener('webglcontextrestored', this.handleContextRestored);

    this.poseController.dispose();
    this.rigEditor.dispose();
    this.playtest?.dispose();
    this.hitboxes.dispose();
    this.sockets.dispose();
    if (this.importedModelCapsule) {
      this.importedModelCapsule.removeFromParent();
      this.importedModelCapsule.geometry.dispose();
      const materials = Array.isArray(this.importedModelCapsule.material)
        ? this.importedModelCapsule.material
        : [this.importedModelCapsule.material];
      materials.forEach((material) => material.dispose());
      this.importedModelCapsule = null;
    }
    this.vfx.dispose();
    this.transformControls.dispose();
    this.controls.dispose();
    this.floorTexture.dispose();
    this.envRT.dispose();
    this.renderer.dispose();

    if (canvas.parentElement === this.container) {
      this.container.removeChild(canvas);
    }
  }
}
