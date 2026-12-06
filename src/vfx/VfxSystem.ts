import * as THREE from 'three';

export type VfxType =
  | 'burst'
  | 'trail_particles'
  | 'weapon_ribbon'
  | 'shockwave_ring'
  | 'aura';

export type VfxTrigger = 'timeline' | 'on_hit_impact';

export interface VfxPreset {
  id: string;
  name: string;
  type: VfxType;
  colorStart: string;
  colorEnd: string;
  sizeStart: number;
  sizeEnd: number;
  count: number;
  lifetime: number;
  duration: number;
  speed: number;
  spread: number;
  gravity: number;
  followBone: boolean;
}

export interface VfxBinding {
  id: string;
  presetId: string;
  moveId: string;
  trigger: VfxTrigger;
  time: number;
  socket: string;
  socketTip?: string;
  offset: [number, number, number];
  rotation: [number, number, number];
}

export type SocketResolver = (socketName: string) => THREE.Object3D | null;

const MAX_PARTICLES = 3000;
const MAX_RIBBON_NODES = 48;
const MAX_RIBBONS = 6;
const MAX_RINGS = 16;
const MAX_ACTIVE_EMITTERS = 16;
const RIBBON_SAMPLE_DT = 1 / 120; // Fixed ~120 Hz sampling step

// Pre-allocated module scratch objects (zero per-frame GC)
const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _vD = new THREE.Vector3();
const _vOutA = new THREE.Vector3();
const _vOutB = new THREE.Vector3();
const _cStart = new THREE.Color();
const _cEnd = new THREE.Color();
const _quatScratch = new THREE.Quaternion();
const _eulerScratch = new THREE.Euler();

interface ParticleEmitter {
  active: boolean;
  preset: VfxPreset;
  socketName: string;
  offset: [number, number, number];
  anchorPos: THREE.Vector3;
  elapsed: number;
  emitAcc: number;
}

interface RibbonInstance {
  active: boolean;
  elapsed: number;
  duration: number;
  sampleAcc: number;
  baseSocketName: string;
  tipSocketName: string;
  rawCount: number;
  rawBase: Float32Array;
  rawTip: Float32Array;
  mesh: THREE.Mesh;
  geometry: THREE.BufferGeometry;
  material: THREE.ShaderMaterial;
  positions: Float32Array;
  uvs: Float32Array;
  alphas: Float32Array;
}

interface RingInstance {
  active: boolean;
  elapsed: number;
  lifetime: number;
  sizeStart: number;
  sizeEnd: number;
  colorStart: THREE.Color;
  colorEnd: THREE.Color;
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
}

/**
 * Standalone WebGL VFX Engine.
 * Zero imports from React, Mesh2Motion, or UI — depends strictly on `three`.
 */
export class VfxSystem {
  private scene: THREE.Scene;
  private socketResolver: SocketResolver;
  private presets = new Map<string, VfxPreset>();
  private bindings: VfxBinding[] = [];
  private currentMoveId: string | null = null;

  // Particle Pool (Typed Arrays, max 3000)
  private pActive = new Uint8Array(MAX_PARTICLES);
  private pAge = new Float32Array(MAX_PARTICLES);
  private pLife = new Float32Array(MAX_PARTICLES);
  private pPos = new Float32Array(MAX_PARTICLES * 3);
  private pVel = new Float32Array(MAX_PARTICLES * 3);
  private pColorStart = new Float32Array(MAX_PARTICLES * 3);
  private pColorEnd = new Float32Array(MAX_PARTICLES * 3);
  private pSizeStart = new Float32Array(MAX_PARTICLES);
  private pSizeEnd = new Float32Array(MAX_PARTICLES);
  private pGravity = new Float32Array(MAX_PARTICLES);
  private pFollowSlot = new Int16Array(MAX_PARTICLES); // -1 = world space

  // GPU Attribute Buffers for THREE.Points
  private gpuPos = new Float32Array(MAX_PARTICLES * 3);
  private gpuColor = new Float32Array(MAX_PARTICLES * 3);
  private gpuSize = new Float32Array(MAX_PARTICLES);
  private gpuAlpha = new Float32Array(MAX_PARTICLES);
  private particleGeo: THREE.BufferGeometry;
  private particleMat: THREE.ShaderMaterial;
  private particlePoints: THREE.Points;
  private particleCursor = 0;

  // Pooled Continuous Emitters (trail_particles, aura)
  private emitters: ParticleEmitter[] = [];

  // Pooled Weapon Ribbons
  private ribbons: RibbonInstance[] = [];

  // Pooled Shockwave Rings
  private rings: RingInstance[] = [];
  private sharedRingGeo: THREE.RingGeometry;

  private disposed = false;

  constructor(scene: THREE.Scene, socketResolver: SocketResolver) {
    this.scene = scene;
    this.socketResolver = socketResolver;

    // 1. Initialize Particle Pool Geometry + Soft-Glow ShaderMaterial
    this.particleGeo = new THREE.BufferGeometry();
    this.particleGeo.setAttribute('position', new THREE.BufferAttribute(this.gpuPos, 3));
    this.particleGeo.setAttribute('aColor', new THREE.BufferAttribute(this.gpuColor, 3));
    this.particleGeo.setAttribute('aSize', new THREE.BufferAttribute(this.gpuSize, 1));
    this.particleGeo.setAttribute('aAlpha', new THREE.BufferAttribute(this.gpuAlpha, 1));
    this.particleGeo.setDrawRange(0, 0);

    this.particleMat = new THREE.ShaderMaterial({
      uniforms: {
        uPixelRatio: {
          value: typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1,
        },
      },
      vertexShader: `
        attribute vec3 aColor;
        attribute float aSize;
        attribute float aAlpha;
        uniform float uPixelRatio;
        varying vec3 vColor;
        varying float vAlpha;

        void main() {
          vColor = aColor;
          vAlpha = aAlpha;
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = max(1.0, aSize * uPixelRatio * (340.0 / max(0.35, -mvPosition.z)));
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: `
        varying vec3 vColor;
        varying float vAlpha;

        void main() {
          vec2 c = gl_PointCoord - vec2(0.5);
          float d = length(c);
          if (d > 0.5) discard;
          float glow = pow(1.0 - d * 2.0, 1.75);
          gl_FragColor = vec4(vColor, vAlpha * glow);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    this.particlePoints = new THREE.Points(this.particleGeo, this.particleMat);
    this.particlePoints.name = 'VfxParticlePool';
    this.particlePoints.frustumCulled = false;
    this.particlePoints.renderOrder = 20;
    this.scene.add(this.particlePoints);

    // 2. Pre-allocate Emitters
    for (let i = 0; i < MAX_ACTIVE_EMITTERS; i++) {
      this.emitters.push({
        active: false,
        preset: {
          id: '',
          name: '',
          type: 'burst',
          colorStart: '#ffffff',
          colorEnd: '#ffffff',
          sizeStart: 0.1,
          sizeEnd: 0.01,
          count: 10,
          lifetime: 0.5,
          duration: 0.5,
          speed: 1,
          spread: 1,
          gravity: 0,
          followBone: false,
        },
        socketName: 'socket_root',
        offset: [0, 0, 0],
        anchorPos: new THREE.Vector3(),
        elapsed: 0,
        emitAcc: 0,
      });
    }

    // 3. Pre-allocate Ribbon Ring Buffers
    for (let r = 0; r < MAX_RIBBONS; r++) {
      const vertCount = MAX_RIBBON_NODES * 2;
      const positions = new Float32Array(vertCount * 3);
      const uvs = new Float32Array(vertCount * 2);
      const alphas = new Float32Array(vertCount);
      const indices: number[] = [];
      for (let i = 0; i < MAX_RIBBON_NODES - 1; i++) {
        const a = i * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        indices.push(a, b, c, b, d, c);
      }

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
      geo.setAttribute('aAlpha', new THREE.BufferAttribute(alphas, 1));
      geo.setIndex(indices);
      geo.setDrawRange(0, 0);

      const mat = new THREE.ShaderMaterial({
        uniforms: {
          uColorStart: { value: new THREE.Color(0xff2a3c) },
          uColorEnd: { value: new THREE.Color(0xff9900) },
          uOpacity: { value: 0.9 },
        },
        vertexShader: `
          attribute float aAlpha;
          varying vec2 vUv;
          varying float vAlpha;
          void main() {
            vUv = uv;
            vAlpha = aAlpha;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: `
          uniform vec3 uColorStart;
          uniform vec3 uColorEnd;
          uniform float uOpacity;
          varying vec2 vUv;
          varying float vAlpha;
          void main() {
            vec3 col = mix(uColorStart, uColorEnd, vUv.x);
            float bladeEdge = sin(vUv.y * 3.14159265);
            float alpha = vAlpha * bladeEdge * uOpacity;
            if (alpha <= 0.004) discard;
            gl_FragColor = vec4(col, alpha);
          }
        `,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
      });

      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = `VfxWeaponRibbon_${r}`;
      mesh.frustumCulled = false;
      mesh.visible = false;
      mesh.renderOrder = 19;
      this.scene.add(mesh);

      this.ribbons.push({
        active: false,
        elapsed: 0,
        duration: 0.35,
        sampleAcc: 0,
        baseSocketName: 'socket_weapon_base',
        tipSocketName: 'socket_weapon_tip',
        rawCount: 0,
        rawBase: new Float32Array(MAX_RIBBON_NODES * 3),
        rawTip: new Float32Array(MAX_RIBBON_NODES * 3),
        mesh,
        geometry: geo,
        material: mat,
        positions,
        uvs,
        alphas,
      });
    }

    // 4. Pre-allocate Pooled Shockwave Rings
    this.sharedRingGeo = new THREE.RingGeometry(0.65, 1.0, 36);
    this.sharedRingGeo.rotateX(-Math.PI / 2);

    for (let i = 0; i < MAX_RINGS; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
      });
      const mesh = new THREE.Mesh(this.sharedRingGeo, mat);
      mesh.name = `VfxShockwaveRing_${i}`;
      mesh.visible = false;
      mesh.renderOrder = 18;
      this.scene.add(mesh);

      this.rings.push({
        active: false,
        elapsed: 0,
        lifetime: 0.4,
        sizeStart: 0.1,
        sizeEnd: 2.5,
        colorStart: new THREE.Color(0xffffff),
        colorEnd: new THREE.Color(0x38bdf8),
        mesh,
        material: mat,
      });
    }
  }

  public setPresets(presets: VfxPreset[]) {
    this.presets.clear();
    for (const p of presets) {
      this.presets.set(p.id, p);
    }
  }

  public setBindings(bindings: VfxBinding[]) {
    this.bindings = bindings;
  }

  public setActiveMove(moveId: string | null) {
    if (this.currentMoveId !== moveId) {
      this.currentMoveId = moveId;
      this.clearRibbons();
    }
  }

  /**
   * Immediately clears all live particles, emitters, ribbons, and rings (used on seek/scrub/move switch).
   */
  public seek(_time: number) {
    this.pActive.fill(0);
    this.particleGeo.setDrawRange(0, 0);
    for (const em of this.emitters) em.active = false;
    this.clearRibbons();
    for (const ring of this.rings) {
      ring.active = false;
      ring.mesh.visible = false;
    }
  }

  private clearRibbons() {
    for (const r of this.ribbons) {
      r.active = false;
      r.rawCount = 0;
      r.mesh.visible = false;
      r.geometry.setDrawRange(0, 0);
    }
  }

  /**
   * Trigger event bindings (e.g. 'on_hit_impact') at a world-space contact position.
   */
  public triggerEvent(trigger: VfxTrigger, worldPos: THREE.Vector3, moveId?: string) {
    if (this.disposed) return;
    const targetMoveId = moveId ?? this.currentMoveId;
    for (const b of this.bindings) {
      if (b.trigger !== trigger) continue;
      if (targetMoveId && b.moveId !== targetMoveId) continue;
      const preset = this.presets.get(b.presetId);
      if (!preset) continue;
      this.spawnPresetAtWorldPos(preset, worldPos, b);
    }
  }

  /**
   * Manual live test fire from the VFX Editor ("Bắn thử").
   */
  public testFire(preset: VfxPreset, socketName = 'socket_weapon_tip', socketTipName = 'socket_weapon_tip') {
    if (this.disposed) return;
    const binding: VfxBinding = {
      id: '__test_fire__',
      presetId: preset.id,
      moveId: this.currentMoveId ?? '',
      trigger: 'timeline',
      time: 0,
      socket: socketName,
      socketTip: socketTipName,
      offset: [0, 0, 0],
      rotation: [0, 0, 0],
    };
    this.spawnBinding(preset, binding);
  }

  /**
   * Per-frame update. Handles timeline crossings, loop wraps (currTime < prevTime),
   * particle simulation, fixed-step Catmull-Rom weapon ribbons, and shockwave rings.
   */
  public update(dt: number, prevTime: number, currTime: number, clipDuration: number, isPlaying = true) {
    if (this.disposed) return;

    // 1. Timeline Binding Triggers (only while playing)
    if (isPlaying && this.currentMoveId && clipDuration > 0) {
      if (currTime < prevTime) {
        // Loop wrap: reset ribbons cleanly and fire (prev, duration] then [0, curr]
        this.clearRibbons();
        this.fireTimelineRange(prevTime, clipDuration, false);
        this.fireTimelineRange(0, currTime, true);
      } else if (currTime > prevTime) {
        this.fireTimelineRange(prevTime, currTime, false);
      }
    }

    // 2. Step Continuous Particle Emitters
    for (let i = 0; i < this.emitters.length; i++) {
      const em = this.emitters[i];
      if (!em.active) continue;
      em.elapsed += dt;
      if (em.elapsed >= em.preset.duration) {
        em.active = false;
        continue;
      }

      if (em.preset.followBone) {
        this.resolveWorldPosition(em.socketName, em.offset, _vA);
        em.anchorPos.copy(_vA);
      }

      const rate = Math.max(1, em.preset.count) / Math.max(0.05, em.preset.duration);
      em.emitAcc += dt * rate;
      while (em.emitAcc >= 1) {
        em.emitAcc -= 1;
        this.spawnParticle(em.preset, em.anchorPos, em.preset.followBone ? i : -1);
      }
    }

    // 3. Step Particle Pool & Pack Active GPU Buffers
    let drawCount = 0;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      if (this.pActive[i] === 0) continue;
      this.pAge[i] += dt;
      const life = this.pLife[i];
      if (this.pAge[i] >= life) {
        this.pActive[i] = 0;
        continue;
      }

      const t = this.pAge[i] / life;
      const idx3 = i * 3;

      this.pVel[idx3 + 1] += this.pGravity[i] * dt;
      this.pPos[idx3] += this.pVel[idx3] * dt;
      this.pPos[idx3 + 1] += this.pVel[idx3 + 1] * dt;
      this.pPos[idx3 + 2] += this.pVel[idx3 + 2] * dt;

      const followSlot = this.pFollowSlot[i];
      if (followSlot >= 0 && this.emitters[followSlot]?.active) {
        const anchor = this.emitters[followSlot].anchorPos;
        this.gpuPos[drawCount * 3] = anchor.x + this.pPos[idx3];
        this.gpuPos[drawCount * 3 + 1] = anchor.y + this.pPos[idx3 + 1];
        this.gpuPos[drawCount * 3 + 2] = anchor.z + this.pPos[idx3 + 2];
      } else {
        this.gpuPos[drawCount * 3] = this.pPos[idx3];
        this.gpuPos[drawCount * 3 + 1] = this.pPos[idx3 + 1];
        this.gpuPos[drawCount * 3 + 2] = this.pPos[idx3 + 2];
      }

      this.gpuColor[drawCount * 3] =
        this.pColorStart[idx3] + (this.pColorEnd[idx3] - this.pColorStart[idx3]) * t;
      this.gpuColor[drawCount * 3 + 1] =
        this.pColorStart[idx3 + 1] + (this.pColorEnd[idx3 + 1] - this.pColorStart[idx3 + 1]) * t;
      this.gpuColor[drawCount * 3 + 2] =
        this.pColorStart[idx3 + 2] + (this.pColorEnd[idx3 + 2] - this.pColorStart[idx3 + 2]) * t;

      this.gpuSize[drawCount] =
        this.pSizeStart[i] + (this.pSizeEnd[i] - this.pSizeStart[i]) * t;
      this.gpuAlpha[drawCount] = Math.sin((1.0 - t) * Math.PI * 0.5);
      drawCount++;
    }

    this.particleGeo.setDrawRange(0, drawCount);
    if (drawCount > 0) {
      (this.particleGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      (this.particleGeo.attributes.aColor as THREE.BufferAttribute).needsUpdate = true;
      (this.particleGeo.attributes.aSize as THREE.BufferAttribute).needsUpdate = true;
      (this.particleGeo.attributes.aAlpha as THREE.BufferAttribute).needsUpdate = true;
    }

    // 4. Step Weapon Ribbons (Fixed 120Hz sampling + Catmull-Rom smoothing)
    this.updateRibbons(dt);

    // 5. Step Shockwave Rings
    for (let i = 0; i < this.rings.length; i++) {
      const ring = this.rings[i];
      if (!ring.active) continue;
      ring.elapsed += dt;
      if (ring.elapsed >= ring.lifetime) {
        ring.active = false;
        ring.mesh.visible = false;
        continue;
      }
      const t = ring.elapsed / ring.lifetime;
      const eased = 1 - Math.pow(1 - t, 3);
      const scale = ring.sizeStart + (ring.sizeEnd - ring.sizeStart) * eased;
      ring.mesh.scale.setScalar(Math.max(0.01, scale));
      ring.material.color.copy(ring.colorStart).lerp(ring.colorEnd, t);
      ring.material.opacity = (1 - t) * 0.88;
    }
  }

  private fireTimelineRange(fromTime: number, toTime: number, inclusiveStart: boolean) {
    for (const b of this.bindings) {
      if (b.trigger !== 'timeline' || b.moveId !== this.currentMoveId) continue;
      const hitStart = inclusiveStart ? b.time >= fromTime : b.time > fromTime;
      if (hitStart && b.time <= toTime) {
        const preset = this.presets.get(b.presetId);
        if (preset) this.spawnBinding(preset, b);
      }
    }
  }

  private resolveWorldPosition(
    socketName: string,
    offset: [number, number, number],
    out: THREE.Vector3
  ): boolean {
    const socket = this.socketResolver(socketName);
    if (!socket) {
      out.set(offset[0], offset[1] + 1.0, offset[2]);
      return false;
    }
    socket.updateWorldMatrix(true, false);
    out.set(offset[0], offset[1], offset[2]).applyMatrix4(socket.matrixWorld);
    return true;
  }

  private spawnBinding(preset: VfxPreset, binding: VfxBinding) {
    if (preset.type === 'weapon_ribbon') {
      this.spawnRibbon(
        preset,
        binding.socket || 'socket_weapon_base',
        binding.socketTip || 'socket_weapon_tip'
      );
      return;
    }
    this.resolveWorldPosition(binding.socket, binding.offset, _vA);
    this.spawnPresetAtWorldPos(preset, _vA, binding);
  }

  private spawnPresetAtWorldPos(preset: VfxPreset, worldPos: THREE.Vector3, binding?: VfxBinding) {
    if (preset.type === 'burst') {
      const n = Math.min(200, Math.max(1, Math.round(preset.count)));
      for (let i = 0; i < n; i++) {
        this.spawnParticle(preset, worldPos, -1);
      }
      return;
    }

    if (preset.type === 'trail_particles' || preset.type === 'aura') {
      const slot = this.emitters.findIndex((e) => !e.active);
      if (slot === -1) return;
      const em = this.emitters[slot];
      em.active = true;
      em.preset = preset;
      em.socketName = binding?.socket ?? 'socket_weapon_tip';
      em.offset = binding?.offset ?? [0, 0, 0];
      em.anchorPos.copy(worldPos);
      em.elapsed = 0;
      em.emitAcc = 1;
      return;
    }

    if (preset.type === 'shockwave_ring') {
      const ring = this.rings.find((r) => !r.active);
      if (!ring) return;
      ring.active = true;
      ring.elapsed = 0;
      ring.lifetime = Math.max(0.08, preset.lifetime);
      ring.sizeStart = Math.max(0.05, preset.sizeStart);
      ring.sizeEnd = Math.max(ring.sizeStart + 0.1, preset.sizeEnd);
      ring.colorStart.set(preset.colorStart);
      ring.colorEnd.set(preset.colorEnd);
      ring.mesh.position.copy(worldPos);
      if (binding) {
        _eulerScratch.set(binding.rotation[0], binding.rotation[1], binding.rotation[2]);
        _quatScratch.setFromEuler(_eulerScratch);
        ring.mesh.quaternion.copy(_quatScratch);
      } else {
        ring.mesh.rotation.set(0, 0, 0);
      }
      ring.mesh.scale.setScalar(ring.sizeStart);
      ring.mesh.visible = true;
      ring.material.opacity = 0.9;
    }
  }

  private spawnParticle(preset: VfxPreset, origin: THREE.Vector3, followSlot: number) {
    // Ring-buffer allocation search
    let idx = -1;
    for (let s = 0; s < MAX_PARTICLES; s++) {
      const probe = (this.particleCursor + s) % MAX_PARTICLES;
      if (this.pActive[probe] === 0) {
        idx = probe;
        this.particleCursor = (probe + 1) % MAX_PARTICLES;
        break;
      }
    }
    if (idx === -1) {
      idx = this.particleCursor;
      this.particleCursor = (this.particleCursor + 1) % MAX_PARTICLES;
    }

    const idx3 = idx * 3;
    this.pActive[idx] = 1;
    this.pAge[idx] = 0;
    this.pLife[idx] = Math.max(0.05, preset.lifetime * (0.75 + Math.random() * 0.5));
    this.pGravity[idx] = preset.gravity;
    this.pSizeStart[idx] = preset.sizeStart;
    this.pSizeEnd[idx] = preset.sizeEnd;
    this.pFollowSlot[idx] = followSlot;

    _cStart.set(preset.colorStart);
    _cEnd.set(preset.colorEnd);
    this.pColorStart[idx3] = _cStart.r;
    this.pColorStart[idx3 + 1] = _cStart.g;
    this.pColorStart[idx3 + 2] = _cStart.b;
    this.pColorEnd[idx3] = _cEnd.r;
    this.pColorEnd[idx3 + 1] = _cEnd.g;
    this.pColorEnd[idx3 + 2] = _cEnd.b;

    const theta = Math.random() * Math.PI * 2;
    const phi = Math.acos(2 * Math.random() - 1);
    const dirX = Math.sin(phi) * Math.cos(theta);
    const dirY = Math.cos(phi);
    const dirZ = Math.sin(phi) * Math.sin(theta);

    if (followSlot >= 0) {
      // Local offset relative to emitter anchor
      const r = preset.type === 'aura' ? preset.spread * (0.35 + Math.random() * 0.65) : 0.04;
      this.pPos[idx3] = dirX * r;
      this.pPos[idx3 + 1] = dirY * r * 0.5;
      this.pPos[idx3 + 2] = dirZ * r;
    } else {
      this.pPos[idx3] = origin.x + dirX * 0.04;
      this.pPos[idx3 + 1] = origin.y + dirY * 0.04;
      this.pPos[idx3 + 2] = origin.z + dirZ * 0.04;
    }

    const spd = preset.speed * (0.65 + Math.random() * 0.7);
    if (preset.type === 'aura') {
      this.pVel[idx3] = dirX * preset.spread * 0.35;
      this.pVel[idx3 + 1] = Math.abs(spd);
      this.pVel[idx3 + 2] = dirZ * preset.spread * 0.35;
    } else {
      this.pVel[idx3] = dirX * spd * preset.spread;
      this.pVel[idx3 + 1] = dirY * spd * preset.spread;
      this.pVel[idx3 + 2] = dirZ * spd * preset.spread;
    }
  }

  private spawnRibbon(preset: VfxPreset, baseSocketName: string, tipSocketName: string) {
    const ribbon = this.ribbons.find((r) => !r.active) ?? this.ribbons[0];
    ribbon.active = true;
    ribbon.elapsed = 0;
    ribbon.duration = Math.max(0.08, preset.duration);
    ribbon.sampleAcc = RIBBON_SAMPLE_DT; // Sample immediately on first tick
    ribbon.baseSocketName = baseSocketName;
    ribbon.tipSocketName = tipSocketName;
    ribbon.rawCount = 0;
    ribbon.material.uniforms.uColorStart.value.set(preset.colorStart);
    ribbon.material.uniforms.uColorEnd.value.set(preset.colorEnd);
    ribbon.mesh.visible = true;
  }

  private updateRibbons(dt: number) {
    for (let r = 0; r < this.ribbons.length; r++) {
      const rib = this.ribbons[r];
      if (!rib.active) continue;
      rib.elapsed += dt;
      const emitting = rib.elapsed <= rib.duration;

      if (emitting) {
        rib.sampleAcc += dt;
        while (rib.sampleAcc >= RIBBON_SAMPLE_DT) {
          rib.sampleAcc -= RIBBON_SAMPLE_DT;
          const baseObj = this.socketResolver(rib.baseSocketName);
          const tipObj = this.socketResolver(rib.tipSocketName);
          if (baseObj && tipObj) {
            baseObj.updateWorldMatrix(true, false);
            tipObj.updateWorldMatrix(true, false);
            _vA.setFromMatrixPosition(baseObj.matrixWorld);
            _vB.setFromMatrixPosition(tipObj.matrixWorld);
            this.pushRibbonSample(rib, _vA, _vB);
          }
        }
      } else {
        // Fade out tail by popping oldest sample smoothly
        if (rib.rawCount > 0) {
          this.shiftRibbonOldest(rib);
        } else {
          rib.active = false;
          rib.mesh.visible = false;
          rib.geometry.setDrawRange(0, 0);
          continue;
        }
      }

      this.rebuildRibbonGeometry(rib);
    }
  }

  private pushRibbonSample(rib: RibbonInstance, base: THREE.Vector3, tip: THREE.Vector3) {
    if (rib.rawCount >= MAX_RIBBON_NODES) {
      this.shiftRibbonOldest(rib);
    }
    const idx3 = rib.rawCount * 3;
    rib.rawBase[idx3] = base.x;
    rib.rawBase[idx3 + 1] = base.y;
    rib.rawBase[idx3 + 2] = base.z;
    rib.rawTip[idx3] = tip.x;
    rib.rawTip[idx3 + 1] = tip.y;
    rib.rawTip[idx3 + 2] = tip.z;
    rib.rawCount++;
  }

  private shiftRibbonOldest(rib: RibbonInstance) {
    if (rib.rawCount <= 1) {
      rib.rawCount = 0;
      return;
    }
    rib.rawBase.copyWithin(0, 3, rib.rawCount * 3);
    rib.rawTip.copyWithin(0, 3, rib.rawCount * 3);
    rib.rawCount--;
  }

  private catmullRomPoint(
    arr: Float32Array,
    maxIdx: number,
    fIdx: number,
    out: THREE.Vector3
  ) {
    const i1 = Math.min(maxIdx, Math.max(0, Math.floor(fIdx)));
    const i0 = Math.max(0, i1 - 1);
    const i2 = Math.min(maxIdx, i1 + 1);
    const i3 = Math.min(maxIdx, i1 + 2);
    const t = fIdx - i1;
    const t2 = t * t;
    const t3 = t2 * t;

    const p0x = arr[i0 * 3], p0y = arr[i0 * 3 + 1], p0z = arr[i0 * 3 + 2];
    const p1x = arr[i1 * 3], p1y = arr[i1 * 3 + 1], p1z = arr[i1 * 3 + 2];
    const p2x = arr[i2 * 3], p2y = arr[i2 * 3 + 1], p2z = arr[i2 * 3 + 2];
    const p3x = arr[i3 * 3], p3y = arr[i3 * 3 + 1], p3z = arr[i3 * 3 + 2];

    out.set(
      0.5 * ((2 * p1x) + (-p0x + p2x) * t + (2 * p0x - 5 * p1x + 4 * p2x - p3x) * t2 + (-p0x + 3 * p1x - 3 * p2x + p3x) * t3),
      0.5 * ((2 * p1y) + (-p0y + p2y) * t + (2 * p0y - 5 * p1y + 4 * p2y - p3y) * t2 + (-p0y + 3 * p1y - 3 * p2y + p3y) * t3),
      0.5 * ((2 * p1z) + (-p0z + p2z) * t + (2 * p0z - 5 * p1z + 4 * p2z - p3z) * t2 + (-p0z + 3 * p1z - 3 * p2z + p3z) * t3)
    );
  }

  private rebuildRibbonGeometry(rib: RibbonInstance) {
    if (rib.rawCount < 2) {
      rib.geometry.setDrawRange(0, 0);
      return;
    }

    const outNodes = Math.min(MAX_RIBBON_NODES, rib.rawCount);
    const maxRawIdx = rib.rawCount - 1;

    for (let i = 0; i < outNodes; i++) {
      const u = outNodes > 1 ? i / (outNodes - 1) : 1;
      const samplePos = u * maxRawIdx;
      this.catmullRomPoint(rib.rawBase, maxRawIdx, samplePos, _vOutA);
      this.catmullRomPoint(rib.rawTip, maxRawIdx, samplePos, _vOutB);

      const vBase = i * 2;
      const vTip = vBase + 1;

      rib.positions[vBase * 3] = _vOutA.x;
      rib.positions[vBase * 3 + 1] = _vOutA.y;
      rib.positions[vBase * 3 + 2] = _vOutA.z;

      rib.positions[vTip * 3] = _vOutB.x;
      rib.positions[vTip * 3 + 1] = _vOutB.y;
      rib.positions[vTip * 3 + 2] = _vOutB.z;

      rib.uvs[vBase * 2] = u;
      rib.uvs[vBase * 2 + 1] = 0;
      rib.uvs[vTip * 2] = u;
      rib.uvs[vTip * 2 + 1] = 1;

      const fade = Math.pow(u, 1.4);
      rib.alphas[vBase] = fade;
      rib.alphas[vTip] = fade;
    }

    (rib.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (rib.geometry.attributes.uv as THREE.BufferAttribute).needsUpdate = true;
    (rib.geometry.attributes.aAlpha as THREE.BufferAttribute).needsUpdate = true;
    rib.geometry.setDrawRange(0, (outNodes - 1) * 6);
  }

  public dispose() {
    if (this.disposed) return;
    this.disposed = true;

    this.scene.remove(this.particlePoints);
    this.particleGeo.dispose();
    this.particleMat.dispose();

    for (const r of this.ribbons) {
      this.scene.remove(r.mesh);
      r.geometry.dispose();
      r.material.dispose();
    }
    this.ribbons = [];

    for (const ring of this.rings) {
      this.scene.remove(ring.mesh);
      ring.material.dispose();
    }
    this.sharedRingGeo.dispose();
    this.rings = [];
  }
}
