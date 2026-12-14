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
import type { RigGroup, RigGroupKind, RigGroupLimits, RigGroupPhysics } from '../rigging/RigGroups';
import { PoseController } from '../animator/PoseController';
import {
  describeClipTrackCompatibility,
  findBoneForAnimationTrack,
  remapAnimationTracksToSkeleton,
  type ClipTrackRemapDiagnostic,
} from '../rigging/BoneNameUtils';
import { fitImportedModelCapsule } from '../rigging/ImportedModelCapsule';
import { hasValidRig, inspectAnimationRig } from '../rigging/RigValidation';
import { runS0SanitizeFromBuffer, sanitizeObject3D } from '../pipeline/s0Sanitize';
import { runS1Normalize } from '../pipeline/s1Normalize';
import { runS2Analyze } from '../pipeline/s2Analyze';
import { runS3Capsule } from '../pipeline/s3Capsule';
import { runS4Landmarks, type LandmarkOverrides } from '../pipeline/s4Landmarks';
import { buildThreeSkeletonFromFit, runS5SkeletonFit } from '../pipeline/s5SkeletonFit';
import {
  applyWeightDelta,
  applyWeightPaintStrokeMath,
  computeWeightHeatmapColors,
} from '../pipeline/s6Math';
import { evaluateQualityDoctorMath } from '../pipeline/s7Math';
import {
  buildPipelineProofClips,
  buildSkinnedGroupFromPipeline,
  exportPipelineCharacterPackage,
  importPipelineCharacterPackage,
} from '../pipeline/s8Package';
import { pipelineWorker } from '../pipeline/PipelineWorkerClient';
import type {
  BodyAnalysis,
  CapsuleFit,
  CapsuleOverrides,
  CharacterProfile,
  CleanMesh,
  DeformationPoseId,
  LandmarkName,
  Landmarks,
  NormalizedMesh,
  NormalizeOptions,
  QualityReport,
  SkeletonFit,
  SkinOptions,
  SkinResult,
  StageResult,
  WeightPaintDelta,
  WeightPaintTool,
  WorkerProgressCallback,
} from '../pipeline/types';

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
  onLandmarkSelected?: (landmarkName: LandmarkName | null) => void;
  onLandmarkChanged?: (
    landmarkName: LandmarkName,
    pos: [number, number, number],
    mirroredPair?: { name: LandmarkName; pos: [number, number, number] }
  ) => void;
  onQualityReportChanged?: (report: QualityReport | null, undoCount: number, redoCount: number) => void;
  onWeightPaintHistoryChanged?: (undoCount: number, redoCount: number) => void;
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

  // Phase P1 & P2 Pipeline state & viewport overlays
  private pipelineOverlayGroup: THREE.Group | null = null;
  private p1CleanMesh: CleanMesh | null = null;
  private p1NormalizedMesh: NormalizedMesh | null = null;
  private p1CapsuleFit: CapsuleFit | null = null;
  private p1BodyAnalysis: BodyAnalysis | null = null;
  private p1ShowFacingArrow = true;
  private p1ShowCapsule = true;
  private p1ShowOldBbox = false;

  private p2BodyAnalysis: BodyAnalysis | null = null;
  private p2Landmarks: Landmarks | null = null;
  private p2SkeletonFit: SkeletonFit | null = null;
  private p2LandmarkOverrides: LandmarkOverrides = {};
  private p2ArmsConfirmed = false;
  private p2EditLandmarksEnabled = false;
  private p2MirrorLandmarks = true;
  private p2ShowLandmarks = true;
  private p2ShowSkeleton = true;
  private p2SelectedLandmark: LandmarkName | null = null;
  private p2DraggingLandmark: LandmarkName | null = null;
  private p2DragPlane = new THREE.Plane();
  private p2LandmarkMeshes = new Map<
    LandmarkName,
    THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>
  >();
  private p2Raycaster = new THREE.Raycaster();
  private p2Pointer = new THREE.Vector2();

  // Phase P3-P5 Skinning, Quality Doctor, Heatmap & Weight Paint state
  private p3SkinResult: SkinResult | null = null;
  private p4QualityReport: QualityReport | null = null;
  private p3SkinnedMesh: THREE.SkinnedMesh | null = null;
  private p3HeatmapBone: string | null = null;
  private p3SavedVertexColors = new Map<THREE.Material, boolean>();
  private p3SavedColorAttr: THREE.BufferAttribute | null = null;
  private p3HadSavedColorAttr = false;
  private p5WeightPaintEnabled = false;
  private p5PaintTool: WeightPaintTool = 'add';
  private p5PaintBoneName = 'chest';
  private p5PaintRadius = 0.14;
  private p5PaintStrength = 0.6;
  private p5PaintMirrorX = true;
  private p5WeightUndoStack: WeightPaintDelta[][] = [];
  private p5WeightRedoStack: WeightPaintDelta[][] = [];
  private p5ActiveStrokeDeltas: WeightPaintDelta[] = [];
  private p5IsPainting = false;
  private p5ProofTimers: number[] = [];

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
    canvas.addEventListener('pointerdown', this.handleLandmarkPointerDown);
    canvas.addEventListener('pointermove', this.handleLandmarkPointerMove);
    canvas.addEventListener('pointerup', this.handleLandmarkPointerUp);
    canvas.addEventListener('pointerdown', this.handleWeightPaintPointerDown);
    canvas.addEventListener('pointermove', this.handleWeightPaintPointerMove);
    canvas.addEventListener('pointerup', this.handleWeightPaintPointerUp);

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
          if (!this.pendingTemplateSkeleton && this.rig?.skeleton) {
            const bonesByName: Record<string, THREE.Bone> = {};
            for (const b of this.rig.skeleton.bones) bonesByName[b.name] = b;
            this.rig.bonesByName = bonesByName;
            this.poseController.setSkeleton(this.rig.skeleton, this.currentSkeletonType);
          }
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
  public dissolveRigBone(name: string) { this.rigEditor.dissolveBone(name); }
  public syncRigBoneInverses(rootBoneName?: string) { this.rigEditor.syncBoneInverses(rootBoneName); }
  public getRigGroups(): RigGroup[] { return this.rigEditor.getGroups(); }
  public setRigGroups(groups: RigGroup[]) { return this.rigEditor.setGroups(groups); }
  public createRigGroup(input: Omit<RigGroup, 'id'> & { id?: string }) { return this.rigEditor.createGroup(input); }
  public createRigGroupFromChain(
    rootBoneName: string,
    overrides?: {
      name?: string;
      aliases?: string[];
      kind?: RigGroupKind;
      physics?: RigGroupPhysics;
      limits?: RigGroupLimits;
    }
  ) {
    return this.rigEditor.createGroupFromChain(rootBoneName, overrides);
  }
  public updateRigGroup(groupId: string, patch: Partial<Omit<RigGroup, 'id'>>) {
    return this.rigEditor.updateGroup(groupId, patch);
  }
  public deleteRigGroup(groupId: string) { this.rigEditor.deleteGroup(groupId); }
  public suggestRigGroups() { return this.rigEditor.suggestGroups(); }
  public applySuggestedRigGroups() { return this.rigEditor.applySuggestedGroups(); }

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
    this.disposeGroupGeometriesSafe(this.rig.rootGroup);
    this.clearPhase1Artifacts(true);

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

  private disposePipelineOverlays() {
    this.p2LandmarkMeshes.clear();
    if (!this.pipelineOverlayGroup) return;
    this.scene.remove(this.pipelineOverlayGroup);
    this.pipelineOverlayGroup.traverse((obj) => {
      const m = obj as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
      const mat = (m as { material?: THREE.Material | THREE.Material[] }).material;
      if (mat) {
        const list = Array.isArray(mat) ? mat : [mat];
        for (const item of list) {
          const spriteMat = item as THREE.SpriteMaterial;
          if (spriteMat.map) spriteMat.map.dispose();
          item.dispose();
        }
      }
    });
    this.pipelineOverlayGroup = null;
  }

  private clearPhase1Artifacts(disposeMaterials = true) {
    this.disposePipelineOverlays();
    if (this.p1NormalizedMesh) {
      this.p1NormalizedMesh.geometry.dispose();
      this.p1NormalizedMesh = null;
    }
    if (this.p1CleanMesh) {
      this.p1CleanMesh.geometry.dispose();
      if (disposeMaterials) {
        for (const mat of this.p1CleanMesh.materials) {
          const std = mat as THREE.MeshStandardMaterial;
          std.map?.dispose();
          std.normalMap?.dispose();
          std.roughnessMap?.dispose();
          std.metalnessMap?.dispose();
          std.dispose();
        }
      }
      this.p1CleanMesh = null;
    }
    this.p1CapsuleFit = null;
    this.p1BodyAnalysis = null;
    this.p2BodyAnalysis = null;
    this.p2Landmarks = null;
    this.p2SkeletonFit = null;
    this.p2LandmarkOverrides = {};
    this.p2ArmsConfirmed = false;
    this.p2SelectedLandmark = null;
    this.p2DraggingLandmark = null;

    this.clearProofTimers();
    this.p3SkinResult = null;
    this.p4QualityReport = null;
    this.p3SkinnedMesh = null;
    this.p3HeatmapBone = null;
    this.p3SavedVertexColors.clear();
    this.p3SavedColorAttr = null;
    this.p3HadSavedColorAttr = false;
    this.p5WeightPaintEnabled = false;
    this.p5IsPainting = false;
    this.p5ActiveStrokeDeltas = [];
    this.p5WeightUndoStack = [];
    this.p5WeightRedoStack = [];
  }

  private clearProofTimers() {
    for (const id of this.p5ProofTimers) {
      window.clearTimeout(id);
    }
    this.p5ProofTimers = [];
  }

  private disposeGroupGeometriesSafe(root: THREE.Object3D, keepMaterials: Set<THREE.Material> = new Set()) {
    const disposedGeos = new Set<THREE.BufferGeometry>();
    const disposedMats = new Set<THREE.Material>();
    root.traverse((obj) => {
      const m = obj as THREE.Mesh;
      if (m.geometry && !disposedGeos.has(m.geometry)) {
        disposedGeos.add(m.geometry);
        m.geometry.dispose();
      }
      const mat = (m as { material?: THREE.Material | THREE.Material[] }).material;
      if (mat) {
        const list = Array.isArray(mat) ? mat : [mat];
        for (const item of list) {
          if (!keepMaterials.has(item) && !disposedMats.has(item)) {
            disposedMats.add(item);
            item.dispose();
          }
        }
      }
    });
  }

  private createFacingLabelSprite(text: string): THREE.Sprite {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.roundRect(6, 6, 244, 52, 12);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#e0f2fe';
      ctx.font = 'bold 24px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, 128, 33);
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true });
    const sprite = new THREE.Sprite(mat);
    sprite.scale.set(0.62, 0.16, 1);
    return sprite;
  }

  private rebuildPhase1Overlays() {
    this.disposePipelineOverlays();
    const capsule = this.p1CapsuleFit;
    const norm = this.p1NormalizedMesh;
    if (!capsule && !norm) return;

    const group = new THREE.Group();
    group.name = 'Phase1PipelineOverlays';

    if (capsule && this.p1ShowCapsule) {
      const capGeo = new THREE.CapsuleGeometry(capsule.radius, capsule.halfSegment * 2, 10, 24);
      const capMat = new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.18,
        depthWrite: false,
      });
      const capMesh = new THREE.Mesh(capGeo, capMat);
      capMesh.position.set(capsule.center[0], capsule.center[1], capsule.center[2]);
      capMesh.renderOrder = 10;
      group.add(capMesh);

      const wireMat = new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        wireframe: true,
        transparent: true,
        opacity: 0.42,
        depthWrite: false,
      });
      const wireMesh = new THREE.Mesh(capGeo.clone(), wireMat);
      wireMesh.position.copy(capMesh.position);
      group.add(wireMesh);

      if (this.p1ShowOldBbox) {
        const bboxHalfSeg = Math.max(
          0,
          capsule.bboxComparison.height * 0.5 - capsule.bboxComparison.radius
        );
        const oldGeo = new THREE.CapsuleGeometry(
          capsule.bboxComparison.radius,
          bboxHalfSeg * 2,
          8,
          16
        );
        const oldWire = new THREE.Mesh(
          oldGeo,
          new THREE.MeshBasicMaterial({
            color: 0xf59e0b,
            wireframe: true,
            transparent: true,
            opacity: 0.55,
            depthWrite: false,
          })
        );
        oldWire.position.set(
          capsule.bboxComparison.center[0],
          capsule.bboxComparison.center[1],
          capsule.bboxComparison.center[2]
        );
        group.add(oldWire);
      }
    }

    if (this.p1ShowFacingArrow && norm) {
      const h = norm.heightMeters || 1.8;
      const r = capsule?.radius ?? 0.25;
      const origin = new THREE.Vector3(
        capsule?.centerXZ[0] ?? 0,
        h * 0.58,
        (capsule?.centerXZ[1] ?? 0) + r * 0.45
      );
      const len = Math.max(0.55, r * 2.2);
      const arrow = new THREE.ArrowHelper(
        new THREE.Vector3(0, 0, 1),
        origin,
        len,
        0x22d3ee,
        Math.min(0.22, len * 0.35),
        0.13
      );
      group.add(arrow);

      const label = this.createFacingLabelSprite('Mặt trước (+Z)');
      label.position.set(origin.x, origin.y + 0.17, origin.z + len * 0.65);
      label.renderOrder = 20;
      group.add(label);
    }

    if (this.p2ShowSkeleton && this.p2SkeletonFit) {
      const fit = this.p2SkeletonFit;
      const offendingSet = new Set<string>();
      for (const chk of fit.sanityChecks) {
        if (chk.status === 'FAIL' && chk.offendingBones) {
          for (const b of chk.offendingBones) offendingSet.add(b.split(' ')[0].split('.')[0]);
        }
      }
      const linePositions: number[] = [];
      const lineColors: number[] = [];
      const colorTmp = new THREE.Color();
      const sphereRadius = Math.max(0.011, (norm?.heightMeters ?? 1.8) * 0.0085);

      for (const bone of fit.bones) {
        const isOffending = offendingSet.has(bone.name);
        const hex = isOffending
          ? 0xef4444
          : bone.confidence < 0.7
            ? 0xf97316
            : 0x22d3ee;
        colorTmp.setHex(hex);

        const jointMesh = new THREE.Mesh(
          new THREE.SphereGeometry(sphereRadius, 10, 8),
          new THREE.MeshBasicMaterial({
            color: hex,
            depthTest: false,
            transparent: true,
            opacity: 0.92,
          })
        );
        jointMesh.position.set(bone.head[0], bone.head[1], bone.head[2]);
        jointMesh.renderOrder = 26;
        group.add(jointMesh);

        linePositions.push(
          bone.head[0],
          bone.head[1],
          bone.head[2],
          bone.tail[0],
          bone.tail[1],
          bone.tail[2]
        );
        lineColors.push(
          colorTmp.r,
          colorTmp.g,
          colorTmp.b,
          colorTmp.r,
          colorTmp.g,
          colorTmp.b
        );
      }

      if (linePositions.length > 0) {
        const lineGeo = new THREE.BufferGeometry();
        lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(linePositions, 3));
        lineGeo.setAttribute('color', new THREE.Float32BufferAttribute(lineColors, 3));
        const lineMat = new THREE.LineBasicMaterial({
          vertexColors: true,
          depthTest: false,
          transparent: true,
          opacity: 0.95,
        });
        const segs = new THREE.LineSegments(lineGeo, lineMat);
        segs.renderOrder = 25;
        group.add(segs);
      }
    }

    if (this.p2ShowLandmarks && this.p2Landmarks) {
      const lmRadius = Math.max(0.016, (norm?.heightMeters ?? 1.8) * 0.013);
      for (const name of Object.keys(this.p2Landmarks.points) as LandmarkName[]) {
        const pt = this.p2Landmarks.points[name];
        const isSelected = this.p2SelectedLandmark === name;
        const hex = isSelected
          ? 0xfacc15
          : pt.confidence < 0.7
            ? 0xf97316
            : pt.userEdited
              ? 0x38bdf8
              : 0x10b981;
        const sphere = new THREE.Mesh(
          new THREE.SphereGeometry(isSelected ? lmRadius * 1.35 : lmRadius, 14, 10),
          new THREE.MeshBasicMaterial({
            color: hex,
            depthTest: false,
            transparent: true,
            opacity: 0.95,
          })
        );
        sphere.position.set(pt.pos[0], pt.pos[1], pt.pos[2]);
        sphere.userData.landmarkName = name;
        sphere.renderOrder = 32;
        group.add(sphere);
        this.p2LandmarkMeshes.set(name, sphere);
      }
    }

    this.pipelineOverlayGroup = group;
    this.scene.add(group);
  }

  private getMirrorLandmarkPair(name: LandmarkName): LandmarkName | null {
    if (name.endsWith('_l')) return `${name.slice(0, -2)}_r` as LandmarkName;
    if (name.endsWith('_r')) return `${name.slice(0, -2)}_l` as LandmarkName;
    return null;
  }

  private updateLandmarkRayCoords(ev: PointerEvent) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.p2Pointer.x = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    this.p2Pointer.y = -((ev.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
    this.p2Raycaster.setFromCamera(this.p2Pointer, this.camera);
  }

  private handleLandmarkPointerDown = (ev: PointerEvent) => {
    if (!this.p2EditLandmarksEnabled || !this.p2ShowLandmarks || this.p2LandmarkMeshes.size === 0) {
      return;
    }
    this.updateLandmarkRayCoords(ev);
    const meshes = Array.from(this.p2LandmarkMeshes.values());
    const hits = this.p2Raycaster.intersectObjects(meshes, false);
    if (hits.length === 0) return;

    const hitMesh = hits[0].object as THREE.Mesh;
    const lmName = hitMesh.userData.landmarkName as LandmarkName | undefined;
    if (!lmName) return;

    ev.stopPropagation();
    this.p2SelectedLandmark = lmName;
    this.p2DraggingLandmark = lmName;
    this.controls.enabled = false;
    const camDir = this.camera.getWorldDirection(new THREE.Vector3());
    this.p2DragPlane.setFromNormalAndCoplanarPoint(camDir, hitMesh.position.clone());
    this.callbacks.onLandmarkSelected?.(lmName);
    this.rebuildPhase1Overlays();
  };

  private handleLandmarkPointerMove = (ev: PointerEvent) => {
    if (!this.p2DraggingLandmark || !this.p2Landmarks) return;
    this.updateLandmarkRayCoords(ev);

    let nextPos: THREE.Vector3 | null = null;
    if (this.pendingRawModel) {
      const targetMeshes: THREE.Object3D[] = [];
      this.pendingRawModel.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh && !obj.userData?.is_combat_gizmo) {
          targetMeshes.push(obj);
        }
      });
      const surfaceHits = this.p2Raycaster.intersectObjects(targetMeshes, false);
      if (surfaceHits.length > 0) {
        nextPos = surfaceHits[0].point.clone();
      }
    }
    if (!nextPos) {
      const fallback = new THREE.Vector3();
      if (this.p2Raycaster.ray.intersectPlane(this.p2DragPlane, fallback)) {
        nextPos = fallback;
      }
    }
    if (!nextPos) return;

    const name = this.p2DraggingLandmark;
    const posTuple: [number, number, number] = [
      Number(nextPos.x.toFixed(4)),
      Number(nextPos.y.toFixed(4)),
      Number(nextPos.z.toFixed(4)),
    ];
    this.p2Landmarks.points[name] = {
      pos: posTuple,
      confidence: 1,
      userEdited: true,
    };
    this.p2LandmarkOverrides[name] = { pos: posTuple, userEdited: true };

    const sphere = this.p2LandmarkMeshes.get(name);
    if (sphere) sphere.position.set(posTuple[0], posTuple[1], posTuple[2]);

    const symX = this.p2Landmarks.symmetryPlaneX ?? 0;
    const mirrorName = this.p2MirrorLandmarks ? this.getMirrorLandmarkPair(name) : null;
    if (mirrorName && this.p2Landmarks.points[mirrorName]) {
      const mPos: [number, number, number] = [
        Number((2 * symX - posTuple[0]).toFixed(4)),
        posTuple[1],
        posTuple[2],
      ];
      this.p2Landmarks.points[mirrorName] = {
        pos: mPos,
        confidence: 1,
        userEdited: true,
      };
      this.p2LandmarkOverrides[mirrorName] = { pos: mPos, userEdited: true };
      const mSphere = this.p2LandmarkMeshes.get(mirrorName);
      if (mSphere) mSphere.position.set(mPos[0], mPos[1], mPos[2]);
    }
  };

  private handleLandmarkPointerUp = () => {
    if (!this.p2DraggingLandmark) return;
    const name = this.p2DraggingLandmark;
    this.p2DraggingLandmark = null;
    this.controls.enabled = true;
    const pt = this.p2Landmarks?.points[name];
    if (pt) {
      const mirrorName = this.p2MirrorLandmarks ? this.getMirrorLandmarkPair(name) : null;
      const mirrorPt = mirrorName ? this.p2Landmarks?.points[mirrorName] : undefined;
      this.callbacks.onLandmarkChanged?.(
        name,
        pt.pos,
        mirrorName && mirrorPt ? { name: mirrorName, pos: mirrorPt.pos } : undefined
      );
    }
  };

  private attachNormalizedPipelinePreview(clean: CleanMesh, norm: NormalizedMesh, capsule: CapsuleFit) {
    if (this.pendingRawModel) {
      this.scene.remove(this.pendingRawModel);
      this.pendingRawModel = null;
    }
    const group = new THREE.Group();
    group.name = clean.sourceName || 'Pipeline_Normalized_Model';
    const baseMat =
      clean.materials[0] ??
      new THREE.MeshStandardMaterial({
        color: 0x94a3b8,
        roughness: 0.65,
        metalness: 0.15,
      });
    const mesh = new THREE.Mesh(norm.geometry.clone(), baseMat);
    mesh.name = `${clean.sourceName || 'Body'}_Normalized`;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);

    group.userData.importNormalizationScale = norm.scaleFactor;
    group.userData.importOriginalPivot = [0, 0, 0];

    this.pendingRawModel = group;
    this.pendingRawClips = clean.existingClips ? [...clean.existingClips] : [];
    this.rig.rootGroup.visible = false;
    this.scene.add(group);
    this.updateImportedModelCapsule(group);
    // Sync StudioEngine capsule userData directly with robust P1 capsule
    if (this.importedModelCapsule) {
      this.importedModelCapsule.userData.radius = capsule.radius;
      this.importedModelCapsule.userData.halfSegment = capsule.halfSegment;
      this.importedModelCapsule.position.set(capsule.center[0], capsule.center[1], capsule.center[2]);
    }
    this.rebuildPhase1Overlays();
  }

  public async stageRawModelWithPipeline(
    source: File | 'sample' | 'mau_tho',
    options?: NormalizeOptions,
    onProgress?: WorkerProgressCallback
  ): Promise<{
    cleanResult: StageResult<CleanMesh>;
    normalizeResult?: StageResult<NormalizedMesh>;
    capsuleResult?: StageResult<{ analysis: BodyAnalysis; capsule: CapsuleFit }>;
    report?: ModelAnalysisReport;
  }> {
    this.exitPlaytest();
    this.exitPoseAnimateMode();
    this.mixer?.stopAllAction();
    this.mixer = null;
    this.currentAction = null;
    this.activeModelHasValidRig = false;
    this.hitboxes.dispose();
    this.stagedOldHelperVisibility = this.skeletonHelper?.visible ?? null;
    if (this.skeletonHelper) this.skeletonHelper.visible = false;
    this.clearPendingTemplatePreview();
    this.clearPhase1Artifacts();

    let cleanResult: StageResult<CleanMesh>;
    if (source === 'sample') {
      const sample = buildUnriggedSampleMesh();
      cleanResult = await sanitizeObject3D(sample, 'Unrigged_Knight_Mesh', {
        inputHash: 'sample_unrigged_knight_v1',
        useWorker: true,
        onProgress,
      });
    } else if (source === 'mau_tho') {
      const resp = await fetch('/testdata/mau_tho.glb');
      if (!resp.ok || (resp.headers.get('content-type') || '').includes('text/html')) {
        throw new Error('Không tìm thấy /testdata/mau_tho.glb trong thư mục public/testdata/.');
      }
      const buffer = await resp.arrayBuffer();
      cleanResult = await runS0SanitizeFromBuffer(buffer, 'mau_tho.glb', {
        useWorker: true,
        onProgress,
      });
    } else {
      const buffer = await source.arrayBuffer();
      cleanResult = await runS0SanitizeFromBuffer(buffer, source.name, {
        useWorker: true,
        onProgress,
      });
    }

    if (!cleanResult.ok || !cleanResult.data) {
      return { cleanResult };
    }

    const clean = cleanResult.data;
    this.p1CleanMesh = clean;

    const normalizeResult = await runS1Normalize(clean, options ?? { targetHeightMeters: 1.8 }, {
      useWorker: true,
      onProgress,
    });
    if (!normalizeResult.ok || !normalizeResult.data) {
      return { cleanResult, normalizeResult };
    }
    this.p1NormalizedMesh = normalizeResult.data;

    const capsuleResult = await runS3Capsule(normalizeResult.data, undefined, {
      useWorker: true,
      onProgress,
    });
    if (!capsuleResult.ok || !capsuleResult.data) {
      return { cleanResult, normalizeResult, capsuleResult };
    }
    this.p1BodyAnalysis = capsuleResult.data.analysis;
    this.p1CapsuleFit = capsuleResult.data.capsule;

    this.attachNormalizedPipelinePreview(clean, normalizeResult.data, capsuleResult.data.capsule);
    const report = analyzeImportedModel(this.pendingRawModel!, clean.sourceName);
    report.triangleCount = clean.triCount;
    report.meshCount = clean.meshCount;
    report.existingBoneCount = clean.existingBones?.length ?? 0;
    report.skinnedMeshCount = clean.existingSkinnedMeshCount ?? 0;

    return { cleanResult, normalizeResult, capsuleResult, report };
  }

  public async runPhase2Pipeline(
    options?: {
      overrides?: LandmarkOverrides;
      armsConfirmed?: boolean;
      mirrorEnforce?: boolean;
      resetEdits?: boolean;
    },
    onProgress?: WorkerProgressCallback
  ): Promise<{
    analysisResult: StageResult<BodyAnalysis>;
    landmarksResult?: StageResult<Landmarks>;
    skeletonFitResult?: StageResult<SkeletonFit>;
  }> {
    if (!this.p1NormalizedMesh || !this.p1BodyAnalysis) {
      throw new Error('Cần hoàn tất S1 Normalize và S3 Capsule trước khi chạy Phase 2.');
    }
    if (options?.resetEdits) {
      this.p2LandmarkOverrides = {};
      this.p2ArmsConfirmed = false;
    } else {
      if (options?.overrides) {
        this.p2LandmarkOverrides = { ...options.overrides };
      }
      if (options?.armsConfirmed !== undefined) {
        this.p2ArmsConfirmed = options.armsConfirmed;
      }
    }

    const analysisResult = await runS2Analyze(this.p1NormalizedMesh, this.p1BodyAnalysis, {
      useWorker: true,
      onProgress,
    });
    if (!analysisResult.ok || !analysisResult.data) {
      return { analysisResult };
    }
    this.p2BodyAnalysis = analysisResult.data;

    const landmarksResult = await runS4Landmarks(
      this.p1NormalizedMesh,
      analysisResult.data,
      this.p2LandmarkOverrides,
      {
        mirrorEnforce: options?.mirrorEnforce,
        armsConfirmed: this.p2ArmsConfirmed,
        onProgress,
      }
    );
    if (!landmarksResult.ok || !landmarksResult.data) {
      return { analysisResult, landmarksResult };
    }
    this.p2Landmarks = landmarksResult.data;

    const skeletonFitResult = await runS5SkeletonFit(
      this.p1NormalizedMesh,
      analysisResult.data,
      landmarksResult.data,
      { onProgress }
    );
    if (skeletonFitResult.data) {
      this.p2SkeletonFit = skeletonFitResult.data;
    }
    this.rebuildPhase1Overlays();

    return { analysisResult, landmarksResult, skeletonFitResult };
  }

  public async rebuildSkeletonFromLandmarks(
    overrides?: LandmarkOverrides,
    options?: { armsConfirmed?: boolean; mirrorEnforce?: boolean }
  ): Promise<{
    landmarksResult: StageResult<Landmarks>;
    skeletonFitResult: StageResult<SkeletonFit>;
  }> {
    if (!this.p1NormalizedMesh) {
      throw new Error('Chưa có mô hình chuẩn hoá để dựng lại skeleton.');
    }
    if (!this.p2BodyAnalysis) {
      const full = await this.runPhase2Pipeline({ overrides, ...options });
      if (!full.landmarksResult || !full.skeletonFitResult) {
        throw new Error('Không thể chạy S2/S4/S5 từ landmark.');
      }
      return {
        landmarksResult: full.landmarksResult,
        skeletonFitResult: full.skeletonFitResult,
      };
    }

    if (overrides !== undefined) {
      this.p2LandmarkOverrides = { ...overrides };
    }
    if (options?.armsConfirmed !== undefined) {
      this.p2ArmsConfirmed = options.armsConfirmed;
    }

    const landmarksResult = await runS4Landmarks(
      this.p1NormalizedMesh,
      this.p2BodyAnalysis,
      this.p2LandmarkOverrides,
      {
        mirrorEnforce: options?.mirrorEnforce,
        armsConfirmed: this.p2ArmsConfirmed,
      }
    );
    if (landmarksResult.data) {
      this.p2Landmarks = landmarksResult.data;
    }
    const skeletonFitResult = await runS5SkeletonFit(
      this.p1NormalizedMesh,
      this.p2BodyAnalysis,
      landmarksResult.data!
    );
    if (skeletonFitResult.data) {
      this.p2SkeletonFit = skeletonFitResult.data;
    }
    this.rebuildPhase1Overlays();
    return { landmarksResult, skeletonFitResult };
  }

  public setPhase2OverlayOptions(opts: {
    editLandmarksEnabled?: boolean;
    mirrorLandmarks?: boolean;
    showLandmarks?: boolean;
    showSkeleton?: boolean;
    selectedLandmark?: LandmarkName | null;
  }) {
    if (opts.editLandmarksEnabled !== undefined) {
      this.p2EditLandmarksEnabled = opts.editLandmarksEnabled;
      if (!opts.editLandmarksEnabled) this.controls.enabled = true;
    }
    if (opts.mirrorLandmarks !== undefined) this.p2MirrorLandmarks = opts.mirrorLandmarks;
    if (opts.showLandmarks !== undefined) this.p2ShowLandmarks = opts.showLandmarks;
    if (opts.showSkeleton !== undefined) this.p2ShowSkeleton = opts.showSkeleton;
    if (opts.selectedLandmark !== undefined) this.p2SelectedLandmark = opts.selectedLandmark;
    this.rebuildPhase1Overlays();
  }

  public openRigEditorFromPipelineSkeleton(): { boneCount: number } {
    const targetGroup = this.pendingRawModel;
    if (!targetGroup || !this.p2SkeletonFit) {
      throw new Error('Cần chạy S5 Skeleton Fit trước khi mở Rig Editor.');
    }
    this.clearPendingTemplatePreview();
    const built = buildThreeSkeletonFromFit(this.p2SkeletonFit);
    targetGroup.add(built.rootBone);
    targetGroup.updateMatrixWorld(true);
    this.updateImportedModelCapsule(targetGroup);
    this.pendingTemplateSkeleton = built;
    this.stagedSkeletonHelper = new THREE.SkeletonHelper(targetGroup);
    this.stagedSkeletonHelper.visible = true;
    this.scene.add(this.stagedSkeletonHelper);

    // Hide landmark/skeleton fit preview lines when Rig Editor handles take over cleanly
    this.p2EditLandmarksEnabled = false;
    this.p2ShowSkeleton = false;
    this.rebuildPhase1Overlays();

    this.rigEditor.setRig(
      targetGroup,
      built.skeleton,
      this.stagedSkeletonHelper,
      this.pendingRawClips
    );
    this.rigEditor.setEnabled(true);
    this.callbacks.onRigStructureChanged?.();
    return { boneCount: built.skeleton.bones.length };
  }

  public async reorientPipelineS1(
    options: NormalizeOptions,
    capsuleOverrides?: CapsuleOverrides,
    onProgress?: WorkerProgressCallback
  ): Promise<{
    normalizeResult?: StageResult<NormalizedMesh>;
    capsuleResult?: StageResult<{ analysis: BodyAnalysis; capsule: CapsuleFit }>;
  }> {
    if (!this.p1CleanMesh) {
      throw new Error('Chưa có mô hình sạch (S0) để chuẩn hoá lại.');
    }
    const normalizeResult = await runS1Normalize(this.p1CleanMesh, options, {
      useWorker: true,
      onProgress,
    });
    if (!normalizeResult.ok || !normalizeResult.data) {
      return { normalizeResult };
    }
    if (this.p1NormalizedMesh && this.p1NormalizedMesh !== normalizeResult.data) {
      this.p1NormalizedMesh.geometry.dispose();
    }
    this.p1NormalizedMesh = normalizeResult.data;

    const capsuleResult = await runS3Capsule(normalizeResult.data, capsuleOverrides, {
      useWorker: true,
      onProgress,
    });
    if (capsuleResult.ok && capsuleResult.data) {
      this.p1BodyAnalysis = capsuleResult.data.analysis;
      this.p1CapsuleFit = capsuleResult.data.capsule;
      this.p2BodyAnalysis = null;
      this.p2Landmarks = null;
      this.p2SkeletonFit = null;
      this.p2LandmarkOverrides = {};
      this.attachNormalizedPipelinePreview(
        this.p1CleanMesh,
        normalizeResult.data,
        capsuleResult.data.capsule
      );
    }
    return { normalizeResult, capsuleResult };
  }

  public async refitPipelineCapsule(
    overrides?: CapsuleOverrides,
    onProgress?: WorkerProgressCallback
  ): Promise<StageResult<{ analysis: BodyAnalysis; capsule: CapsuleFit }>> {
    if (!this.p1NormalizedMesh) {
      throw new Error('Chưa có mô hình đã chuẩn hoá (S1) để Fit lại capsule.');
    }
    const res = await runS3Capsule(this.p1NormalizedMesh, overrides, {
      useWorker: true,
      onProgress,
    });
    if (res.ok && res.data) {
      this.p1BodyAnalysis = res.data.analysis;
      this.p1CapsuleFit = res.data.capsule;
      if (this.importedModelCapsule) {
        this.importedModelCapsule.userData.radius = res.data.capsule.radius;
        this.importedModelCapsule.userData.halfSegment = res.data.capsule.halfSegment;
        this.importedModelCapsule.position.set(
          res.data.capsule.center[0],
          res.data.capsule.center[1],
          res.data.capsule.center[2]
        );
      }
      this.rebuildPhase1Overlays();
    }
    return res;
  }

  public setPipelineOverlayOptions(opts: {
    showFacingArrow?: boolean;
    showCapsule?: boolean;
    showOldBbox?: boolean;
  }) {
    if (opts.showFacingArrow !== undefined) this.p1ShowFacingArrow = opts.showFacingArrow;
    if (opts.showCapsule !== undefined) this.p1ShowCapsule = opts.showCapsule;
    if (opts.showOldBbox !== undefined) this.p1ShowOldBbox = opts.showOldBbox;
    this.rebuildPhase1Overlays();
  }

  public cancelPipelineWork() {
    pipelineWorker.cancelAll();
  }

  public useExistingSkeletonFromPipeline() {
    if (!this.p1CleanMesh?.existingSkeletonRoot || !this.p1NormalizedMesh) {
      throw new Error('Không tìm thấy skeleton sẵn có trong mô hình.');
    }
    const sourceClone = cloneSkeleton(this.p1CleanMesh.existingSkeletonRoot) as THREE.Group;
    const wrapper = new THREE.Group();
    wrapper.name = this.p1CleanMesh.sourceName || 'ExistingRig_Normalized';
    this.p1NormalizedMesh.transformApplied.decompose(
      sourceClone.position,
      sourceClone.quaternion,
      sourceClone.scale
    );
    sourceClone.updateMatrixWorld(true);
    wrapper.add(sourceClone);
    wrapper.updateMatrixWorld(true);
    if (this.pendingRawModel) {
      this.scene.remove(this.pendingRawModel);
    }
    this.pendingRawModel = wrapper;
    this.scene.add(wrapper);
    return this.executeAutoRig('human', true);
  }

  public cancelStagedAutoRig() {
    this.clearPendingTemplatePreview();
    this.clearPhase1Artifacts();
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

    const savedP1Capsule = this.p1CapsuleFit;
    this.clearPhase1Artifacts(false);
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
    const updatedCapsule = this.importedModelCapsule as THREE.Mesh | null;
    if (savedP1Capsule && updatedCapsule) {
      updatedCapsule.userData.radius = savedP1Capsule.radius;
      updatedCapsule.userData.halfSegment = savedP1Capsule.halfSegment;
      updatedCapsule.position.set(
        savedP1Capsule.center[0],
        savedP1Capsule.center[1],
        savedP1Capsule.center[2]
      );
    }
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

  // === PHASE P3-P5: S6 GEO-VOXEL SKIN, S7 QUALITY DOCTOR, HEATMAP, WEIGHT PAINT, S8 PACKAGE ===

  public getPipelineArtifacts() {
    return {
      cleanMesh: this.p1CleanMesh,
      normalizedMesh: this.p1NormalizedMesh,
      capsuleFit: this.p1CapsuleFit,
      analysis: this.p2BodyAnalysis ?? this.p1BodyAnalysis,
      landmarks: this.p2Landmarks,
      skeletonFit: this.p2SkeletonFit,
      skinResult: this.p3SkinResult,
      qualityReport: this.p4QualityReport,
    };
  }

  public async runPhase3Skinning(
    options?: SkinOptions,
    onProgress?: WorkerProgressCallback
  ): Promise<{
    skinResult: SkinResult;
    qualityReport: QualityReport;
    boneNames: string[];
    clips: THREE.AnimationClip[];
    characterName: string;
    socketNames: string[];
  }> {
    if (!this.p1NormalizedMesh || !this.p1CapsuleFit || !this.p2Landmarks || !this.p2SkeletonFit) {
      throw new Error('Cần hoàn tất Phase 1 (Normalize/Capsule) và Phase 2 (Landmark/Skeleton) trước khi Skin.');
    }

    const pos = this.p1NormalizedMesh.geometry.getAttribute('position').array as Float32Array;
    const idx = (this.p1NormalizedMesh.geometry.getIndex()?.array as Uint32Array | undefined) ?? null;

    const skinResult = await pipelineWorker.runSkinning(
      {
        positions: pos,
        indices: idx,
        vertexComponentIds: this.p1NormalizedMesh.vertexComponentIds,
        rigidParts: this.p1NormalizedMesh.rigidParts,
        skeletonFit: this.p2SkeletonFit,
        landmarks: this.p2Landmarks,
        options,
      },
      true,
      onProgress
    );

    const charName = this.p1CleanMesh?.sourceName || 'BladeForge_Character';
    const baseMaterial = this.p1CleanMesh?.materials[0];

    const built = buildSkinnedGroupFromPipeline({
      characterName: charName,
      norm: this.p1NormalizedMesh,
      capsule: this.p1CapsuleFit,
      skeletonFit: this.p2SkeletonFit,
      skinResult,
      material: baseMaterial,
    });

    // Clear staged preview & dispose previous skinned geometries cleanly (keep p1CleanMesh materials!)
    this.clearProofTimers();
    this.clearPendingTemplatePreview();
    const keepMats = new Set<THREE.Material>(this.p1CleanMesh?.materials ?? []);
    if (this.pendingRawModel) {
      this.scene.remove(this.pendingRawModel);
      this.disposeGroupGeometriesSafe(this.pendingRawModel, keepMats);
      this.pendingRawModel = null;
    }

    this.exitPlaytest();
    this.exitPoseAnimateMode();
    this.transformControls.detach();
    this.hitboxes.dispose();
    this.sockets.dispose();
    this.playtest?.dispose();
    this.playtest = null;
    this.mixer?.stopAllAction();
    this.mixer = null;
    this.currentAction = null;
    if (this.skeletonHelper) {
      this.scene.remove(this.skeletonHelper);
      this.skeletonHelper.dispose();
      this.skeletonHelper = null;
    }

    // Restore heatmap state cleanly before swapping
    this.p3SavedVertexColors.clear();
    this.p3SavedColorAttr = null;
    this.p3HadSavedColorAttr = false;

    this.scene.remove(this.rig.rootGroup);
    this.disposeGroupGeometriesSafe(this.rig.rootGroup, keepMats);

    this.scene.add(built.rootGroup);

    const preservedClips =
      this.pendingRawClips.length > 0
        ? [
            ...built.clips,
            ...this.pendingRawClips.filter(
              (c) => !built.clips.some((bc) => normalizeClipName(bc.name) === normalizeClipName(c.name))
            ),
          ]
        : built.clips;

    remapAnimationTracksToSkeleton(built.skeleton, preservedClips);

    const bonesByName: Record<string, THREE.Bone> = {};
    for (const b of built.skeleton.bones) bonesByName[b.name] = b;

    this.rig = {
      rootGroup: built.rootGroup,
      skeletonRootBone: built.skeleton.bones[0],
      skeleton: built.skeleton,
      bonesByName,
      clips: preservedClips,
      characterName: built.rootGroup.name,
    };

    this.p3SkinnedMesh = built.skinnedMesh;
    this.p3SkinResult = skinResult;
    this.p5WeightUndoStack = [];
    this.p5WeightRedoStack = [];
    this.p5ActiveStrokeDeltas = [];
    this.p5IsPainting = false;
    this.currentSkeletonType = 'human';

    // Keep P1 overlays clean: turn off Stage-1/2 preview lines once skinned skeleton is active
    this.p1ShowCapsule = false;
    this.p1ShowFacingArrow = false;
    this.p2EditLandmarksEnabled = false;
    this.p2ShowSkeleton = false;
    this.p2ShowLandmarks = false;
    this.rebuildPhase1Overlays();

    this.updateImportedModelCapsule(built.rootGroup);
    if (this.importedModelCapsule && this.p1CapsuleFit) {
      this.importedModelCapsule.userData.radius = this.p1CapsuleFit.radius;
      this.importedModelCapsule.userData.halfSegment = this.p1CapsuleFit.halfSegment;
      this.importedModelCapsule.position.set(
        this.p1CapsuleFit.center[0],
        this.p1CapsuleFit.center[1],
        this.p1CapsuleFit.center[2]
      );
    }

    this.skeletonHelper = new THREE.SkeletonHelper(built.rootGroup);
    this.skeletonHelper.visible = false;
    this.scene.add(this.skeletonHelper);

    this.mixer = new THREE.AnimationMixer(built.rootGroup);
    this.sockets = new WeaponSockets(built.skeleton, 'default');
    this.sockets.adoptSocketsFromImportedRoot(built.rootGroup);
    this.poseController.setSkeleton(built.skeleton, 'human');
    this.rigEditor.setRig(built.rootGroup, built.skeleton, this.skeletonHelper, preservedClips);

    if (this.p3HeatmapBone) {
      this.applySkinHeatmap(this.p3HeatmapBone);
    }

    const qualityReport = this.recomputeQualityDoctor()!;
    this.activeModelHasValidRig = qualityReport.grade !== 'Fail';

    const idleClip = preservedClips.find((c) => /idle/i.test(c.name)) ?? preservedClips[0];
    if (idleClip) {
      this.isPlaying = false;
      this.selectClip(idleClip.name);
      this.seekTime(0);
    }

    this.callbacks.onRigStructureChanged?.();
    this.callbacks.onWeightPaintHistoryChanged?.(0, 0);

    return {
      skinResult,
      qualityReport,
      boneNames: built.skeleton.bones.map((b) => b.name),
      clips: preservedClips,
      characterName: built.rootGroup.name,
      socketNames: built.socketDefs.map((s) => s.name),
    };
  }

  public recomputeQualityDoctor(): QualityReport | null {
    if (
      !this.p1NormalizedMesh ||
      !this.p1CapsuleFit ||
      !this.p2Landmarks ||
      !this.p2SkeletonFit ||
      !this.p3SkinResult
    ) {
      return null;
    }
    const report = evaluateQualityDoctorMath({
      norm: this.p1NormalizedMesh,
      capsule: this.p1CapsuleFit,
      landmarks: this.p2Landmarks,
      skeletonFit: this.p2SkeletonFit,
      skinResult: this.p3SkinResult,
    });
    this.p4QualityReport = report;
    this.activeModelHasValidRig = report.grade !== 'Fail';
    this.callbacks.onQualityReportChanged?.(
      report,
      this.p5WeightUndoStack.length,
      this.p5WeightRedoStack.length
    );
    return report;
  }

  public renderPoseThumbnails(): Record<DeformationPoseId, string> {
    const result = {} as Record<DeformationPoseId, string>;
    const poses: {
      id: DeformationPoseId;
      rotations: Record<string, [number, number, number]>;
    }[] = [
      { id: 'arm_raise_l_90', rotations: { upper_arm_l: [0, 0, Math.PI / 2] } },
      { id: 'elbow_bend_90', rotations: { forearm_l: [0, Math.PI / 2, 0] } },
      { id: 'knee_bend_90', rotations: { shin_l: [-Math.PI / 2, 0, 0] } },
      { id: 'spine_bend_30', rotations: { spine: [Math.PI / 9, 0, 0], chest: [Math.PI / 18, 0, 0] } },
      { id: 'head_yaw_60', rotations: { head: [0, Math.PI / 3, 0] } },
      { id: 'hip_abduction_30', rotations: { thigh_l: [0, 0, Math.PI / 6] } },
    ];

    if (
      !this.p1NormalizedMesh ||
      !this.p1CapsuleFit ||
      !this.p2SkeletonFit ||
      !this.p3SkinResult
    ) {
      return result;
    }

    const size = 120;
    const rt = new THREE.WebGLRenderTarget(size, size, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
    });
    const thumbScene = new THREE.Scene();
    thumbScene.background = new THREE.Color(0x0f131b);
    const hemi = new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 1.0);
    const dir = new THREE.DirectionalLight(0xffffff, 1.8);
    dir.position.set(2.5, 4.0, 3.5);
    thumbScene.add(hemi, dir);

    const h = Math.max(0.5, this.p1NormalizedMesh.heightMeters || 1.8);
    const cam = new THREE.PerspectiveCamera(36, 1, 0.05, 30);
    cam.position.set(0.55 * h, h * 0.58, h * 1.85);
    cam.lookAt(0, h * 0.5, 0);

    const thumbMat = new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      roughness: 0.55,
      metalness: 0.15,
    });

    const built = buildSkinnedGroupFromPipeline({
      characterName: 'DoctorThumb',
      norm: this.p1NormalizedMesh,
      capsule: this.p1CapsuleFit,
      skeletonFit: this.p2SkeletonFit,
      skinResult: this.p3SkinResult,
      material: thumbMat,
    });
    thumbScene.add(built.rootGroup);

    const restQuats = new Map<string, THREE.Quaternion>();
    for (const b of built.skeleton.bones) {
      restQuats.set(b.name, b.quaternion.clone());
    }

    const pixels = new Uint8Array(size * size * 4);
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    const prevTarget = this.renderer.getRenderTarget();

    try {
      for (const pose of poses) {
        // Reset rest pose
        for (const b of built.skeleton.bones) {
          const rq = restQuats.get(b.name);
          if (rq) b.quaternion.copy(rq);
        }
        // Apply pose delta
        for (const [bName, [rx, ry, rz]] of Object.entries(pose.rotations)) {
          const b = built.skeleton.bones.find((x) => x.name === bName);
          if (b) {
            const dq = new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'XYZ'));
            b.quaternion.multiply(dq).normalize();
          }
        }
        built.rootGroup.updateMatrixWorld(true);
        built.skeleton.update();

        this.renderer.setRenderTarget(rt);
        this.renderer.clear();
        this.renderer.render(thumbScene, cam);
        this.renderer.readRenderTargetPixels(rt, 0, 0, size, size, pixels);

        if (ctx) {
          const img = ctx.createImageData(size, size);
          for (let y = 0; y < size; y++) {
            const srcRow = (size - 1 - y) * size * 4;
            const dstRow = y * size * 4;
            for (let x = 0; x < size * 4; x++) {
              img.data[dstRow + x] = pixels[srcRow + x];
            }
          }
          ctx.putImageData(img, 0, 0);
          result[pose.id] = canvas.toDataURL('image/png');
        }
      }
    } finally {
      this.renderer.setRenderTarget(prevTarget);
      built.skinnedMesh.geometry.dispose();
      thumbMat.dispose();
      rt.dispose();
    }

    return result;
  }

  public playProofAnimation() {
    if (!this.hasValidRig() || !this.mixer) return;
    this.clearProofTimers();

    // Ensure Idle, Walk, Slash clips are present
    const ensureProof = () => {
      const generated = buildPipelineProofClips(this.rig.skeleton);
      for (const g of generated) {
        if (!this.rig.clips.some((c) => normalizeClipName(c.name) === normalizeClipName(g.name))) {
          this.rig.clips.push(g);
        }
      }
    };
    ensureProof();

    const findClip = (re: RegExp) =>
      this.rig.clips.find((c) => re.test(c.name))?.name ?? this.rig.clips[0]?.name;

    const idleName = findClip(/idle/i);
    const walkName = findClip(/walk|run/i);
    const slashName = findClip(/slash/i);

    this.setPlaying(true);
    if (idleName) this.selectClip(idleName);

    const t1 = window.setTimeout(() => {
      if (!this.disposed && walkName) {
        this.setPlaying(true);
        this.selectClip(walkName);
      }
    }, 1000);

    const t2 = window.setTimeout(() => {
      if (!this.disposed && slashName) {
        this.setPlaying(true);
        this.selectClipWithOptions(slashName, { loop: false, speed: 1 });
      }
    }, 2000);

    const t3 = window.setTimeout(() => {
      if (!this.disposed && idleName) {
        this.selectClip(idleName);
      }
    }, 3000);

    this.p5ProofTimers.push(t1, t2, t3);
  }

  public applySkinHeatmap(boneName: string | null) {
    this.p3HeatmapBone = boneName;
    const mesh = this.p3SkinnedMesh;
    if (!mesh || !this.p3SkinResult) return;

    const geo = mesh.geometry;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];

    if (!boneName) {
      if (this.p3HadSavedColorAttr && this.p3SavedColorAttr) {
        geo.setAttribute('color', this.p3SavedColorAttr);
      } else {
        geo.deleteAttribute('color');
      }
      this.p3SavedColorAttr = null;
      this.p3HadSavedColorAttr = false;
      for (const m of mats) {
        const prev = this.p3SavedVertexColors.get(m);
        if (prev !== undefined) {
          (m as THREE.MeshStandardMaterial).vertexColors = prev;
          m.needsUpdate = true;
        }
      }
      this.p3SavedVertexColors.clear();
      return;
    }

    const boneIdx = this.p3SkinResult.boneNames.indexOf(boneName);
    if (boneIdx < 0) return;

    if (!this.p3HadSavedColorAttr && this.p3SavedVertexColors.size === 0) {
      const existingColor = geo.getAttribute('color');
      if (existingColor instanceof THREE.BufferAttribute) {
        this.p3SavedColorAttr = existingColor.clone();
        this.p3HadSavedColorAttr = true;
      } else {
        this.p3SavedColorAttr = null;
        this.p3HadSavedColorAttr = false;
      }
      for (const m of mats) {
        this.p3SavedVertexColors.set(m, Boolean((m as THREE.MeshStandardMaterial).vertexColors));
      }
    }

    const colors = computeWeightHeatmapColors(
      this.p3SkinResult.indices,
      this.p3SkinResult.weights,
      boneIdx,
      this.p3SkinResult.vertexCount
    );
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    for (const m of mats) {
      (m as THREE.MeshStandardMaterial).vertexColors = true;
      m.needsUpdate = true;
    }
  }

  public setWeightPaintOptions(opts: {
    enabled?: boolean;
    tool?: WeightPaintTool;
    boneName?: string;
    radius?: number;
    strength?: number;
    mirrorX?: boolean;
  }) {
    if (opts.enabled !== undefined) {
      this.p5WeightPaintEnabled = opts.enabled;
      if (opts.enabled) {
        this.p2EditLandmarksEnabled = false;
        this.controls.enabled = true;
      } else {
        this.p5IsPainting = false;
        this.controls.enabled = true;
      }
    }
    if (opts.tool !== undefined) this.p5PaintTool = opts.tool;
    if (opts.boneName !== undefined) {
      this.p5PaintBoneName = opts.boneName;
      if (this.p3HeatmapBone !== null) {
        this.applySkinHeatmap(opts.boneName);
      }
    }
    if (opts.radius !== undefined) this.p5PaintRadius = Math.max(0.02, opts.radius);
    if (opts.strength !== undefined) this.p5PaintStrength = Math.max(0.05, Math.min(1, opts.strength));
    if (opts.mirrorX !== undefined) this.p5PaintMirrorX = opts.mirrorX;
  }

  public getWeightPaintHistoryCounts() {
    return {
      undoCount: this.p5WeightUndoStack.length,
      redoCount: this.p5WeightRedoStack.length,
    };
  }

  private syncPaintedSkinBuffersToMesh() {
    if (!this.p3SkinnedMesh || !this.p3SkinResult) return;
    const geo = this.p3SkinnedMesh.geometry;
    const idxAttr = geo.getAttribute('skinIndex') as THREE.BufferAttribute | undefined;
    const wtAttr = geo.getAttribute('skinWeight') as THREE.BufferAttribute | undefined;
    if (idxAttr && idxAttr.array instanceof Uint16Array) {
      idxAttr.array.set(this.p3SkinResult.indices);
      idxAttr.needsUpdate = true;
    } else {
      geo.setAttribute(
        'skinIndex',
        new THREE.Uint16BufferAttribute(new Uint16Array(this.p3SkinResult.indices), 4)
      );
    }
    if (wtAttr && wtAttr.array instanceof Float32Array) {
      wtAttr.array.set(this.p3SkinResult.weights);
      wtAttr.needsUpdate = true;
    } else {
      geo.setAttribute(
        'skinWeight',
        new THREE.Float32BufferAttribute(new Float32Array(this.p3SkinResult.weights), 4)
      );
    }
    if (this.p3HeatmapBone) {
      this.applySkinHeatmap(this.p3HeatmapBone);
    }
  }

  public undoWeightPaint(): QualityReport | null {
    const deltas = this.p5WeightUndoStack.pop();
    if (!deltas || !this.p3SkinResult) return this.p4QualityReport;
    applyWeightDelta(this.p3SkinResult.indices, this.p3SkinResult.weights, deltas, 'undo');
    this.p5WeightRedoStack.push(deltas);
    this.syncPaintedSkinBuffersToMesh();
    const report = this.recomputeQualityDoctor();
    this.callbacks.onWeightPaintHistoryChanged?.(
      this.p5WeightUndoStack.length,
      this.p5WeightRedoStack.length
    );
    return report;
  }

  public redoWeightPaint(): QualityReport | null {
    const deltas = this.p5WeightRedoStack.pop();
    if (!deltas || !this.p3SkinResult) return this.p4QualityReport;
    applyWeightDelta(this.p3SkinResult.indices, this.p3SkinResult.weights, deltas, 'redo');
    this.p5WeightUndoStack.push(deltas);
    this.syncPaintedSkinBuffersToMesh();
    const report = this.recomputeQualityDoctor();
    this.callbacks.onWeightPaintHistoryChanged?.(
      this.p5WeightUndoStack.length,
      this.p5WeightRedoStack.length
    );
    return report;
  }

  private applyWeightPaintRayHit(ev: PointerEvent): boolean {
    if (!this.p3SkinnedMesh || !this.p3SkinResult || !this.p1NormalizedMesh) return false;
    this.updateLandmarkRayCoords(ev);
    const hits = this.p2Raycaster.intersectObject(this.p3SkinnedMesh, false);
    if (hits.length === 0) return false;

    const localPt = this.p3SkinnedMesh.worldToLocal(hits[0].point.clone());
    const targetBoneIndex = this.p3SkinResult.boneNames.indexOf(this.p5PaintBoneName);
    if (targetBoneIndex < 0) return false;

    const pos = this.p1NormalizedMesh.geometry.getAttribute('position').array as Float32Array;
    const meshIndices =
      (this.p1NormalizedMesh.geometry.getIndex()?.array as Uint32Array | undefined) ?? null;

    const strokeDeltas = applyWeightPaintStrokeMath({
      positions: pos,
      meshIndices,
      skinIndices: this.p3SkinResult.indices,
      skinWeights: this.p3SkinResult.weights,
      boneNames: this.p3SkinResult.boneNames,
      targetBoneIndex,
      hitPoint: [localPt.x, localPt.y, localPt.z],
      tool: this.p5PaintTool,
      radiusMeters: this.p5PaintRadius,
      strength: this.p5PaintStrength,
      mirrorX: this.p5PaintMirrorX,
    });

    if (strokeDeltas.length > 0) {
      // Merge stroke deltas sequentially by vertexIndex so undo restores exact stroke-start weights
      const merged = new Map<number, WeightPaintDelta>();
      for (const prev of this.p5ActiveStrokeDeltas) {
        merged.set(prev.vertexIndex, prev);
      }
      for (const next of strokeDeltas) {
        const existing = merged.get(next.vertexIndex);
        if (existing) {
          existing.nextIndices = next.nextIndices;
          existing.nextWeights = next.nextWeights;
        } else {
          merged.set(next.vertexIndex, next);
        }
      }
      this.p5ActiveStrokeDeltas = Array.from(merged.values());
      this.syncPaintedSkinBuffersToMesh();
    }
    return true;
  }

  private handleWeightPaintPointerDown = (ev: PointerEvent) => {
    if (
      !this.p5WeightPaintEnabled ||
      this.inPlaytest ||
      this.inPoseAnimate ||
      this.p2EditLandmarksEnabled ||
      ev.button !== 0
    ) {
      return;
    }
    this.p5ActiveStrokeDeltas = [];
    const hit = this.applyWeightPaintRayHit(ev);
    if (!hit) return;
    ev.stopPropagation();
    this.p5IsPainting = true;
    this.controls.enabled = false;
  };

  private handleWeightPaintPointerMove = (ev: PointerEvent) => {
    if (!this.p5IsPainting) return;
    this.applyWeightPaintRayHit(ev);
  };

  private handleWeightPaintPointerUp = () => {
    if (!this.p5IsPainting) return;
    this.p5IsPainting = false;
    this.controls.enabled = true;
    if (this.p5ActiveStrokeDeltas.length > 0) {
      this.p5WeightUndoStack.push(this.p5ActiveStrokeDeltas);
      if (this.p5WeightUndoStack.length > 50) {
        this.p5WeightUndoStack.shift();
      }
      this.p5WeightRedoStack = [];
      this.p5ActiveStrokeDeltas = [];
      this.recomputeQualityDoctor();
      this.callbacks.onWeightPaintHistoryChanged?.(
        this.p5WeightUndoStack.length,
        this.p5WeightRedoStack.length
      );
    }
  };

  public async exportS8Package(): Promise<{
    glbBuffer: ArrayBuffer;
    profileJson: string;
    profile: CharacterProfile;
  }> {
    if (
      !this.p1NormalizedMesh ||
      !this.p1CapsuleFit ||
      !this.p2Landmarks ||
      !this.p2SkeletonFit ||
      !this.p3SkinResult ||
      !this.p4QualityReport
    ) {
      throw new Error('Cần hoàn tất pipeline (đến S7 Quality Doctor) trước khi xuất gói S8.');
    }
    return exportPipelineCharacterPackage({
      characterName: this.rig.characterName || this.p1CleanMesh?.sourceName || 'BladeForge_Character',
      sourceFileName: this.p1CleanMesh?.sourceName || 'character.glb',
      norm: this.p1NormalizedMesh,
      capsule: this.p1CapsuleFit,
      landmarks: this.p2Landmarks,
      skeletonFit: this.p2SkeletonFit,
      quality: this.p4QualityReport,
      skinResult: this.p3SkinResult,
      clips: this.rig.clips,
      material: this.p1CleanMesh?.materials[0],
    });
  }

  public async importS8Package(
    glbFile: File,
    profileFile?: File | null
  ): Promise<{
    profile: CharacterProfile;
    boneNames: string[];
    socketNames: string[];
    clips: THREE.AnimationClip[];
  }> {
    const glbBuffer = await glbFile.arrayBuffer();
    const profileJson = profileFile ? await profileFile.text() : null;
    const res = await importPipelineCharacterPackage(glbBuffer, profileJson);
    if (!res.ok || !res.data) {
      throw new Error(res.errors.join(' ') || 'Không thể nhập gói S8.');
    }

    this.exitPlaytest();
    this.exitPoseAnimateMode();
    this.transformControls.detach();
    this.hitboxes.dispose();
    this.sockets.dispose();
    this.playtest?.dispose();
    this.playtest = null;
    this.mixer?.stopAllAction();
    this.mixer = null;
    this.currentAction = null;
    this.clearPendingTemplatePreview();
    if (this.pendingRawModel) {
      this.scene.remove(this.pendingRawModel);
      this.disposeGroupGeometriesSafe(this.pendingRawModel);
      this.pendingRawModel = null;
    }
    this.pendingRawClips = [];
    this.clearPhase1Artifacts(true);

    if (this.skeletonHelper) {
      this.scene.remove(this.skeletonHelper);
      this.skeletonHelper.dispose();
    }
    this.scene.remove(this.rig.rootGroup);
    this.disposeGroupGeometriesSafe(this.rig.rootGroup);

    const { group, skeleton, boneNames, socketNames, clips, profile } = res.data;
    resetSkeletonToBindPose(group, skeleton);
    const bonesByName: Record<string, THREE.Bone> = {};
    for (const b of skeleton.bones) bonesByName[b.name] = b;

    const rigValid = profile.grade !== 'Fail' && boneNames.length > 0;
    this.rig = {
      rootGroup: group,
      skeletonRootBone: skeleton.bones[0] ?? new THREE.Bone(),
      skeleton,
      bonesByName,
      clips,
      characterName: profile.characterName || group.name || 'Imported_S8_Character',
    };
    this.activeModelHasValidRig = rigValid;
    this.scene.add(group);
    this.skeletonHelper = new THREE.SkeletonHelper(group);
    this.skeletonHelper.visible = false;
    this.scene.add(this.skeletonHelper);

    this.mixer = new THREE.AnimationMixer(group);
    this.sockets = new WeaponSockets(skeleton, 'default', rigValid);
    this.sockets.adoptSocketsFromImportedRoot(group);
    this.poseController.setSkeleton(skeleton, 'human');
    this.rigEditor.setRig(group, skeleton, this.skeletonHelper, clips);

    this.updateImportedModelCapsule(group);
    if (this.importedModelCapsule && profile.capsule) {
      this.importedModelCapsule.userData.radius = profile.capsule.radius;
      this.importedModelCapsule.userData.halfSegment = profile.capsule.halfSegment;
      this.importedModelCapsule.position.set(
        profile.capsule.center[0],
        profile.capsule.center[1],
        profile.capsule.center[2]
      );
    }

    const idleClip = clips.find((c) => /idle/i.test(c.name)) ?? clips[0];
    if (idleClip) this.selectClip(idleClip.name);
    this.callbacks.onRigStructureChanged?.();

    return { profile, boneNames, socketNames, clips };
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
    canvas.removeEventListener('pointerdown', this.handleLandmarkPointerDown);
    canvas.removeEventListener('pointermove', this.handleLandmarkPointerMove);
    canvas.removeEventListener('pointerup', this.handleLandmarkPointerUp);
    canvas.removeEventListener('pointerdown', this.handleWeightPaintPointerDown);
    canvas.removeEventListener('pointermove', this.handleWeightPaintPointerMove);
    canvas.removeEventListener('pointerup', this.handleWeightPaintPointerUp);

    this.clearProofTimers();
    this.poseController.dispose();
    this.rigEditor.dispose();
    this.clearPhase1Artifacts();
    pipelineWorker.dispose();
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
