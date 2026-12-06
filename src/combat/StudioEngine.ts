import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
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
  buildUnriggedSampleMesh,
  type ModelAnalysisReport,
  type RigQualitySummary,
  type SkeletonType,
} from '../rigging/AutoRigWorkflow';
import { PoseController } from '../animator/PoseController';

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
}

export class StudioEngine {
  private container: HTMLElement;
  private callbacks: StudioEngineCallbacks;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private transformControls: TransformControls;
  private isSoftwareGl: boolean;

  private rig: BuiltCharacterRig;
  private skeletonHelper: THREE.SkeletonHelper | null = null;
  private mixer: THREE.AnimationMixer;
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
  private currentSkeletonType: SkeletonType = 'human';

  private frameId = 0;
  private disposed = false;
  private lastTimestamp = 0;
  private currentMove: CombatMoveDef | null = null;
  private allMoves: CombatMoveDef[] = [];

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
    return this.rig.skeleton.bones.map((b) => b.name);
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

  public getRendererMemoryStats() {
    return {
      geometries: this.renderer.info.memory.geometries,
      textures: this.renderer.info.memory.textures,
    };
  }

  public setSkeletonVisible(visible: boolean) {
    if (this.skeletonHelper) this.skeletonHelper.visible = visible;
  }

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
    this.transformControls.detach();
    this.sockets.equipWeaponProp(propId);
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
    const norm = normalizeClipName(clipName);
    const clip = this.rig.clips.find((c) => normalizeClipName(c.name) === norm) ?? this.rig.clips[0];
    if (!clip) return;

    this.currentClipName = normalizeClipName(clip.name);
    this.mixer.stopAllAction();
    this.currentAction = this.mixer.clipAction(clip);
    this.currentAction.reset();
    this.currentAction.setLoop(THREE.LoopRepeat, Infinity);
    this.currentAction.play();
    this.currentAction.paused = !this.isPlaying;
    this.prevClipTime = 0;
    this.vfx.seek(0);
    this.emitPlayback();
  }

  public setPlaying(playing: boolean) {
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
    this.mixer.update(0);
    this.prevClipTime = clamped;
    this.vfx.seek(clamped);
    this.emitPlayback();
  }

  public enterPlaytest() {
    if (this.inPlaytest) return;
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
    } else {
      this.playtest.updateData(this.allMoves, this.derivePlaytestClips());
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
    this.mixer.stopAllAction();
    if (this.skeletonHelper) {
      this.scene.remove(this.skeletonHelper);
      this.skeletonHelper.dispose();
    }
    this.scene.remove(this.rig.rootGroup);

    const rootGroup = gltf.scene as THREE.Group;
    rootGroup.name = file.name.replace(/\.glb$/i, '');
    rootGroup.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
      }
    });

    // Locate skeleton from first SkinnedMesh or collect bones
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
      if (bones.length === 0) {
        const fallbackBone = new THREE.Bone();
        fallbackBone.name = 'root';
        rootGroup.add(fallbackBone);
        bones.push(fallbackBone);
      }
      skeleton = new THREE.Skeleton(bones);
    }

    const clips: THREE.AnimationClip[] =
      gltf.animations && gltf.animations.length > 0 ? gltf.animations : this.rig.clips;

    const bonesByName: Record<string, THREE.Bone> = {};
    for (const b of skeleton.bones) bonesByName[b.name] = b;

    this.rig = {
      rootGroup,
      skeletonRootBone: skeleton.bones[0],
      skeleton,
      bonesByName,
      clips,
      characterName: rootGroup.name,
    };

    this.scene.add(rootGroup);
    this.skeletonHelper = new THREE.SkeletonHelper(rootGroup);
    this.skeletonHelper.visible = false;
    this.scene.add(this.skeletonHelper);

    this.mixer = new THREE.AnimationMixer(rootGroup);
    this.sockets = new WeaponSockets(skeleton, 'default');
    const detectedSockets = this.sockets.adoptSocketsFromImportedRoot(rootGroup);
    this.poseController.setSkeleton(skeleton, this.currentSkeletonType);

    if (clips.length > 0) {
      this.selectClip(clips[0].name);
    }

    return {
      characterName: rootGroup.name,
      detectedSockets,
      clips,
      boneNames: skeleton.bones.map((b) => b.name),
    };
  }

  // === PHASE R: QUICK AUTO-RIG HOOKS ===

  public getBoneHierarchy(): { name: string; parentName: string | null; depth: number }[] {
    const out: { name: string; parentName: string | null; depth: number }[] = [];
    for (const b of this.rig.skeleton.bones) {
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
    let group: THREE.Group;
    let modelName: string;

    if (file === 'sample') {
      group = buildUnriggedSampleMesh();
      modelName = 'Unrigged_Knight_Mesh';
    } else {
      const buffer = await file.arrayBuffer();
      const loader = new GLTFLoader();
      const gltf = await new Promise<any>((resolve, reject) => {
        loader.parse(buffer, '', resolve, reject);
      });
      group = gltf.scene as THREE.Group;
      modelName = file.name.replace(/\.(glb|gltf)$/i, '');
      group.name = modelName;
    }

    group.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
      }
    });

    const report = analyzeImportedModel(group, modelName);

    // Clear previous staged raw model if any
    if (this.pendingRawModel) {
      this.scene.remove(this.pendingRawModel);
    }
    this.pendingRawModel = group;
    this.rig.rootGroup.visible = false;
    this.scene.add(group);
    return report;
  }

  public cancelStagedAutoRig() {
    if (this.pendingRawModel) {
      this.scene.remove(this.pendingRawModel);
      this.pendingRawModel = null;
    }
    this.rig.rootGroup.visible = true;
  }

  public executeAutoRig(skeletonType: SkeletonType): {
    summary: RigQualitySummary;
    boneNames: string[];
    clips: THREE.AnimationClip[];
    characterName: string;
  } {
    const targetGroup = this.pendingRawModel ?? this.rig.rootGroup;
    this.pendingRawModel = null;
    this.currentSkeletonType = skeletonType;

    const { skeleton, summary } = autoWeightSkinGroup(targetGroup, skeletonType);

    if (targetGroup !== this.rig.rootGroup) {
      this.exitPlaytest();
      this.exitPoseAnimateMode();
      this.transformControls.detach();
      this.hitboxes.dispose();
      this.sockets.dispose();
      this.playtest?.dispose();
      this.playtest = null;
      this.mixer.stopAllAction();
      if (this.skeletonHelper) {
        this.scene.remove(this.skeletonHelper);
        this.skeletonHelper.dispose();
      }
      this.scene.remove(this.rig.rootGroup);
    }

    targetGroup.visible = true;
    const bonesByName: Record<string, THREE.Bone> = {};
    for (const b of skeleton.bones) bonesByName[b.name] = b;

    const preservedClips = this.rig.clips;
    this.rig = {
      rootGroup: targetGroup,
      skeletonRootBone: skeleton.bones[0],
      skeleton,
      bonesByName,
      clips: preservedClips,
      characterName: targetGroup.name || 'Rigged_Character',
    };

    this.skeletonHelper = new THREE.SkeletonHelper(targetGroup);
    this.skeletonHelper.visible = true;
    this.scene.add(this.skeletonHelper);

    this.mixer = new THREE.AnimationMixer(targetGroup);
    this.sockets = new WeaponSockets(skeleton, 'default');
    this.poseController.setSkeleton(skeleton, skeletonType);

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
    if (this.inPoseAnimate) return;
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
    if (!this.inPoseAnimate) return;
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
    const realDelta = Math.min(0.05, Math.max(0.0001, (now - this.lastTimestamp) / 1000));
    this.lastTimestamp = now;

    if (this.inPlaytest && this.playtest) {
      this.playtest.update(realDelta);
    } else if (this.inPoseAnimate) {
      this.controls.update();
      if (this.authoredPreviewPlaying && this.authoredPreviewAction) {
        const clip = this.authoredPreviewAction.getClip();
        this.mixer.update(realDelta);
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

      if (this.currentAction) {
        const clip = this.currentAction.getClip();
        const duration = clip.duration;
        const dt = this.isPlaying ? realDelta * this.playbackSpeed : 0;

        if (this.isPlaying) {
          this.mixer.update(dt);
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
    this.playtest?.dispose();
    this.hitboxes.dispose();
    this.sockets.dispose();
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
