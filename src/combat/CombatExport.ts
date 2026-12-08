import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { buildMirroredThreeAnimationClip } from '../animator/ClipBuilder';
import {
  generateMirroredMove,
  getMirroredClipName,
  mapBoneNameForExport,
  normalizeClipName,
  validateCombatFile,
} from './combatMath';
import type { BoneNamingMode, CombatFile, CombatMoveDef, ValidationResult } from './types';
import type { WeaponSockets } from './WeaponSockets';
import type { VfxBinding, VfxPreset } from '../vfx/VfxSystem';
import type { AnimSkill } from '../animation/skills/types';

export interface ExportOptions {
  characterName: string;
  skeletonOnly: boolean;
  boneNaming: BoneNamingMode;
  includeMirroredMoves: boolean;
  selectedClipNames: string[];
}

/**
 * Build a validated CombatFile v1 snapshot ready for JSON export or localStorage draft.
 */
export function buildCombatFileSnapshot(params: {
  characterName: string;
  boneNaming: BoneNamingMode;
  sockets: WeaponSockets;
  moves: CombatMoveDef[];
  vfxPresets: VfxPreset[];
  vfxBindings: VfxBinding[];
  includeMirroredMoves: boolean;
  selectedClipNames: string[];
  animationSkills?: AnimSkill[];
}): CombatFile {
  const selectedNorm = new Set(params.selectedClipNames.map(normalizeClipName));

  // Normalize move animationName and update boneExport according to boneNaming mode
  const exportedMoves: CombatMoveDef[] = params.moves.map((m) => ({
    ...m,
    animationName: normalizeClipName(m.animationName),
    hitboxes: m.hitboxes.map((hb) => ({
      ...hb,
      boneExport: mapBoneNameForExport(hb.bone, params.boneNaming),
    })),
  }));

  if (params.includeMirroredMoves) {
    const extras: CombatMoveDef[] = [];
    for (const m of exportedMoves) {
      const mirrorClip = getMirroredClipName(m.animationName);
      if (selectedNorm.has(mirrorClip)) {
        extras.push(generateMirroredMove(m, mirrorClip));
      }
    }
    exportedMoves.push(...extras);
  }

  params.sockets.setBoneNaming(params.boneNaming);

  return {
    version: 1,
    meta: {
      character: params.characterName || 'Vanguard_Knight',
      skeletonType: 'humanoid',
      unitScale: 1,
      fps: 30,
      timeUnit: 'seconds',
      boneNaming: params.boneNaming,
      createdWith: 'mesh2motion-combat',
    },
    sockets: params.sockets.exportSocketDefs(),
    moves: exportedMoves,
    vfxPresets: params.vfxPresets,
    vfxBindings: params.vfxBindings,
    ...(params.animationSkills?.length
      ? { animationSkills: params.animationSkills.map((skill) => structuredClone(skill)) }
      : {}),
  };
}

/**
 * Validate CombatFile before exporting so no dangling clip references can escape.
 */
export function validateForExport(
  combatFile: CombatFile,
  clips: THREE.AnimationClip[],
  selectedClipNames: string[],
  includeMirroredMoves: boolean
): ValidationResult {
  if (selectedClipNames.length === 0) {
    return {
      valid: false,
      errors: [
        {
          severity: 'error',
          code: 'NO_CLIPS_SELECTED',
          message: 'Chưa chọn animation clip nào để xuất. Hãy tích chọn ít nhất 1 clip.',
        },
      ],
      warnings: [],
    };
  }

  const clipDurations: Record<string, number> = {};
  const selectedSet = new Set(selectedClipNames.map(normalizeClipName));
  for (const c of clips) {
    const norm = normalizeClipName(c.name);
    if (selectedSet.has(norm)) {
      clipDurations[norm] = c.duration;
      if (includeMirroredMoves) {
        clipDurations[getMirroredClipName(norm)] = c.duration;
      }
    }
  }

  const socketNames = combatFile.sockets.map((s) => s.name);
  return validateCombatFile(combatFile, clipDurations, socketNames);
}

/**
 * Export character hierarchy + animations + socket_* nodes as a binary .glb.
 * - Filters out combat gizmos (userData.is_combat_gizmo)
 * - Strips weapon props (userData.is_mesh2motion_prop) when skeletonOnly = true
 * - Keeps socket_* nodes (userData.is_combat_socket === true) intact in both modes
 * - Applies Mixamo bone renaming on a cloned export tree if boneNaming === 'mixamo'
 */
export async function exportCharacterGlb(
  characterRoot: THREE.Object3D,
  clips: THREE.AnimationClip[],
  options: ExportOptions
): Promise<Blob> {
  // Clone root safely via SkeletonUtils-like traversal or export temporary scene
  // Since Three.js GLTFExporter respects `visible` and we shouldn't mutate the live rig permanently,
  // we temporarily hide gizmos (and props if skeletonOnly), rename bones if Mixamo, export, then restore!
  const hiddenNodes: { obj: THREE.Object3D; prevVisible: boolean }[] = [];
  const renamedBones: { obj: THREE.Object3D; prevName: string }[] = [];
  const normalizationScale = Number(characterRoot.userData?.importNormalizationScale);
  const originalScale = characterRoot.scale.clone();
  const originalPivot = characterRoot.userData?.importOriginalPivot;
  const offsetGroupName = characterRoot.userData?.importOffsetGroupName;
  const offsetGroup = typeof offsetGroupName === 'string'
    ? characterRoot.children.find((child) => child.name === offsetGroupName) ?? null
    : null;
  const originalOffsetPosition = offsetGroup?.position.clone() ?? null;

  characterRoot.traverse((obj) => {
    if (obj.userData?.is_combat_gizmo) {
      hiddenNodes.push({ obj, prevVisible: obj.visible });
      obj.visible = false;
    } else if (options.skeletonOnly && obj.userData?.is_mesh2motion_prop && !obj.userData?.is_combat_socket) {
      hiddenNodes.push({ obj, prevVisible: obj.visible });
      obj.visible = false;
    }

    if ((obj as THREE.Bone).isBone && options.boneNaming === 'mixamo') {
      const mapped = mapBoneNameForExport(obj.name, 'mixamo');
      if (mapped !== obj.name) {
        renamedBones.push({ obj, prevName: obj.name });
        obj.name = mapped;
      }
    }
  });

  const selectedSet = new Set(options.selectedClipNames.map(normalizeClipName));
  const exportClips: THREE.AnimationClip[] = [];

  for (const clip of clips) {
    const norm = normalizeClipName(clip.name);
    if (!selectedSet.has(norm)) continue;
    const cloned = clip.clone();
    cloned.name = norm;

    if (options.boneNaming === 'mixamo') {
      for (const track of cloned.tracks) {
        const dotIdx = track.name.indexOf('.');
        if (dotIdx > 0) {
          const bonePart = track.name.slice(0, dotIdx);
          const propPart = track.name.slice(dotIdx);
          track.name = `${mapBoneNameForExport(bonePart, 'mixamo')}${propPart}`;
        }
      }
    }
    exportClips.push(cloned);
    if (options.includeMirroredMoves) {
      exportClips.push(buildMirroredThreeAnimationClip(cloned));
    }
  }

  try {
    if (Number.isFinite(normalizationScale) && normalizationScale > 0 && originalPivot?.length === 3) {
      characterRoot.scale.multiplyScalar(1 / normalizationScale);
      offsetGroup?.position.add(new THREE.Vector3(originalPivot[0], originalPivot[1], originalPivot[2]));
      characterRoot.updateMatrixWorld(true);
    }
    const exporter = new GLTFExporter();
    const glbBuffer = await new Promise<ArrayBuffer>((resolve, reject) => {
      exporter.parse(
        characterRoot,
        (result) => {
          if (result instanceof ArrayBuffer) {
            resolve(result);
          } else {
            const json = JSON.stringify(result);
            resolve(new TextEncoder().encode(json).buffer);
          }
        },
        (err) => reject(err),
        {
          binary: true,
          onlyVisible: true,
          animations: exportClips,
        }
      );
    });
    return new Blob([glbBuffer], { type: 'model/gltf-binary' });
  } finally {
    characterRoot.scale.copy(originalScale);
    if (offsetGroup && originalOffsetPosition) offsetGroup.position.copy(originalOffsetPosition);
    characterRoot.updateMatrixWorld(true);
    for (const item of hiddenNodes) {
      item.obj.visible = item.prevVisible;
    }
    for (const item of renamedBones) {
      item.obj.name = item.prevName;
    }
  }
}

export function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Generates a standalone zero-dependency ES module `VfxSystem.js` + snippet for external Three.js games.
 */
export function buildStandaloneVfxJsBundle(): string {
  return `// Standalone VfxSystem.js exported from BladeForge Combat & VFX Engine
// Compatible with any Three.js WebGLRenderer game (requires only 'three')
import * as THREE from 'three';

const MAX_PARTICLES = 3000;
const MAX_RIBBON_NODES = 48;
const RIBBON_SAMPLE_DT = 1 / 120;

export class VfxSystem {
  constructor(scene, socketResolver) {
    this.scene = scene;
    this.socketResolver = socketResolver;
    this.presets = new Map();
    this.bindings = [];
    this.currentMoveId = null;
    this.pActive = new Uint8Array(MAX_PARTICLES);
    this.pAge = new Float32Array(MAX_PARTICLES);
    this.pLife = new Float32Array(MAX_PARTICLES);
    this.pPos = new Float32Array(MAX_PARTICLES * 3);
    this.pVel = new Float32Array(MAX_PARTICLES * 3);
    this.pColorStart = new Float32Array(MAX_PARTICLES * 3);
    this.pColorEnd = new Float32Array(MAX_PARTICLES * 3);
    this.pSizeStart = new Float32Array(MAX_PARTICLES);
    this.pSizeEnd = new Float32Array(MAX_PARTICLES);
    this.pGravity = new Float32Array(MAX_PARTICLES);
    this.gpuPos = new Float32Array(MAX_PARTICLES * 3);
    this.gpuColor = new Float32Array(MAX_PARTICLES * 3);
    this.gpuSize = new Float32Array(MAX_PARTICLES);
    this.gpuAlpha = new Float32Array(MAX_PARTICLES);
    this.cursor = 0;

    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.gpuPos, 3));
    this.geo.setAttribute('aColor', new THREE.BufferAttribute(this.gpuColor, 3));
    this.geo.setAttribute('aSize', new THREE.BufferAttribute(this.gpuSize, 1));
    this.geo.setAttribute('aAlpha', new THREE.BufferAttribute(this.gpuAlpha, 1));
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) } },
      vertexShader: \`attribute vec3 aColor; attribute float aSize; attribute float aAlpha; uniform float uPixelRatio; varying vec3 vColor; varying float vAlpha; void main() { vColor = aColor; vAlpha = aAlpha; vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_PointSize = max(1.0, aSize * uPixelRatio * (340.0 / max(0.35, -mv.z))); gl_Position = projectionMatrix * mv; }\`,
      fragmentShader: \`varying vec3 vColor; varying float vAlpha; void main() { float d = length(gl_PointCoord - vec2(0.5)); if (d > 0.5) discard; gl_FragColor = vec4(vColor, vAlpha * pow(1.0 - d * 2.0, 1.75)); }\`,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending
    });
    this.points = new THREE.Points(this.geo, this.mat);
    this.points.frustumCulled = false;
    scene.add(this.points);
  }
  loadCombatJson(combatJson) {
    this.presets.clear();
    for (const p of (combatJson.vfxPresets || [])) this.presets.set(p.id, p);
    this.bindings = combatJson.vfxBindings || [];
  }
  setActiveMove(moveId) { this.currentMoveId = moveId; }
  seek() { this.pActive.fill(0); this.geo.setDrawRange(0, 0); }
  triggerEvent(trigger, worldPos, moveId) {
    for (const b of this.bindings) {
      if (b.trigger === trigger && (!moveId || b.moveId === moveId)) {
        const p = this.presets.get(b.presetId);
        if (p) this._spawnBurst(p, worldPos);
      }
    }
  }
  _spawnBurst(preset, origin) {
    const cs = new THREE.Color(preset.colorStart);
    const ce = new THREE.Color(preset.colorEnd);
    for (let i = 0; i < Math.min(150, preset.count); i++) {
      const idx = this.cursor;
      this.cursor = (this.cursor + 1) % MAX_PARTICLES;
      this.pActive[idx] = 1; this.pAge[idx] = 0; this.pLife[idx] = preset.lifetime;
      this.pGravity[idx] = preset.gravity;
      this.pSizeStart[idx] = preset.sizeStart; this.pSizeEnd[idx] = preset.sizeEnd;
      const i3 = idx * 3;
      this.pPos[i3] = origin.x; this.pPos[i3+1] = origin.y; this.pPos[i3+2] = origin.z;
      this.pVel[i3] = (Math.random() - 0.5) * preset.speed * preset.spread * 2;
      this.pVel[i3+1] = (Math.random() - 0.3) * preset.speed * preset.spread * 2;
      this.pVel[i3+2] = (Math.random() - 0.5) * preset.speed * preset.spread * 2;
      this.pColorStart[i3] = cs.r; this.pColorStart[i3+1] = cs.g; this.pColorStart[i3+2] = cs.b;
      this.pColorEnd[i3] = ce.r; this.pColorEnd[i3+1] = ce.g; this.pColorEnd[i3+2] = ce.b;
    }
  }
  update(dt, prevTime, currTime, duration) {
    if (this.currentMoveId && duration > 0) {
      const fire = (a, b, inc) => {
        for (const bind of this.bindings) {
          if (bind.trigger === 'timeline' && bind.moveId === this.currentMoveId && (inc ? bind.time >= a : bind.time > a) && bind.time <= b) {
            const p = this.presets.get(bind.presetId);
            const s = this.socketResolver(bind.socket);
            if (p && s) this._spawnBurst(p, s.getWorldPosition(new THREE.Vector3()));
          }
        }
      };
      if (currTime < prevTime) { fire(prevTime, duration, false); fire(0, currTime, true); }
      else if (currTime > prevTime) { fire(prevTime, currTime, false); }
    }
    let count = 0;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      if (!this.pActive[i]) continue;
      this.pAge[i] += dt;
      if (this.pAge[i] >= this.pLife[i]) { this.pActive[i] = 0; continue; }
      const t = this.pAge[i] / this.pLife[i];
      const i3 = i * 3;
      this.pVel[i3+1] += this.pGravity[i] * dt;
      this.pPos[i3] += this.pVel[i3] * dt; this.pPos[i3+1] += this.pVel[i3+1] * dt; this.pPos[i3+2] += this.pVel[i3+2] * dt;
      this.gpuPos[count*3] = this.pPos[i3]; this.gpuPos[count*3+1] = this.pPos[i3+1]; this.gpuPos[count*3+2] = this.pPos[i3+2];
      this.gpuColor[count*3] = this.pColorStart[i3] + (this.pColorEnd[i3] - this.pColorStart[i3]) * t;
      this.gpuColor[count*3+1] = this.pColorStart[i3+1] + (this.pColorEnd[i3+1] - this.pColorStart[i3+1]) * t;
      this.gpuColor[count*3+2] = this.pColorStart[i3+2] + (this.pColorEnd[i3+2] - this.pColorStart[i3+2]) * t;
      this.gpuSize[count] = this.pSizeStart[i] + (this.pSizeEnd[i] - this.pSizeStart[i]) * t;
      this.gpuAlpha[count] = 1 - t;
      count++;
    }
    this.geo.setDrawRange(0, count);
    if (count > 0) {
      this.geo.attributes.position.needsUpdate = true;
      this.geo.attributes.aColor.needsUpdate = true;
      this.geo.attributes.aSize.needsUpdate = true;
      this.geo.attributes.aAlpha.needsUpdate = true;
    }
  }
  dispose() { this.scene.remove(this.points); this.geo.dispose(); this.mat.dispose(); }
}
`;
}

export const EMBED_SNIPPET = `import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { VfxSystem } from './VfxSystem.js';

const loader = new GLTFLoader();
const combatData = await fetch('./Vanguard_Knight.combat.json').then(r => r.json());
const gltf = await loader.loadAsync('./Vanguard_Knight.glb');
scene.add(gltf.scene);

const vfx = new VfxSystem(scene, (name) => gltf.scene.getObjectByName(name));
vfx.loadCombatJson(combatData);
vfx.setActiveMove('move_light_1');`;

export function saveDraftToStorage(characterKey: string, file: CombatFile): void {
  try {
    localStorage.setItem(`combat_draft_v1_${characterKey}`, JSON.stringify(file));
  } catch {
    // Graceful fallback when storage is unavailable or quota exceeded
  }
}

export function loadDraftFromStorage(characterKey: string): CombatFile | null {
  try {
    const raw = localStorage.getItem(`combat_draft_v1_${characterKey}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.version === 1) return parsed as CombatFile;
    return null;
  } catch {
    return null;
  }
}
