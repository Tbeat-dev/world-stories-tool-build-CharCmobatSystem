import * as THREE from 'three';
import {
  isRootMotionClip,
  normalizeClipName,
  resolveComboTransition,
  testSweptCapsuleHit,
  type ComboBufferState,
} from './combatMath';
import type { CombatInputType, CombatMoveDef, PlaytestStateName } from './types';
import type { WeaponSockets } from './WeaponSockets';
import type { VfxSystem } from '../vfx/VfxSystem';

export interface PlaytestHudSnapshot {
  state: PlaytestStateName;
  activeMoveName: string | null;
  dummyHp: number;
  dummyMaxHp: number;
  lastDamage: number;
  comboCount: number;
  hitStopRemainingMs: number;
  currentFrame?: number;
  activeHitboxIds?: string[];
  recentTraceLogs?: string[];
}

export interface PlaytestConfig {
  idleClipName: string;
  runClipName: string;
  dashClipName: string;
}

const _camTarget = new THREE.Vector3();
const _camGoal = new THREE.Vector3();
const _moveDir = new THREE.Vector3();
const _forward = new THREE.Vector3();
const _right = new THREE.Vector3();
const _prevHbCenter = new THREE.Vector3();
const _currHbCenter = new THREE.Vector3();
const _currHbTip = new THREE.Vector3();
const _prevHbTip = new THREE.Vector3();
const _contactVec = new THREE.Vector3();

/**
 * Combat Playtest Runtime Controller implementing the exact master plan spec:
 * - ONE CLOCK: gameDelta = realDelta * timeScale (hit-stop sets timeScale = 0)
 * - Camera shake & UI run on realDelta
 * - State machine: Idle, Run, Attack(move), HitStop, Dash, Recover
 * - 200ms combo input buffer
 * - Swept substep hit detection + per-swing hit registry
 */
export class PlaytestController {
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private characterRoot: THREE.Object3D;
  private mixer: THREE.AnimationMixer;
  private clipsByNormName = new Map<string, THREE.AnimationClip>();
  private actionsByNormName = new Map<string, THREE.AnimationAction>();
  private sockets: WeaponSockets;
  private vfx: VfxSystem;
  private moves: CombatMoveDef[];
  private config: PlaytestConfig;

  private active = false;
  private state: PlaytestStateName = 'Idle';
  private prevStateBeforeHitStop: PlaytestStateName = 'Idle';
  private currentAction: THREE.AnimationAction | null = null;
  private currentMove: CombatMoveDef | null = null;
  private moveTime = 0;
  private prevMoveTime = 0;
  private currentSwingId = 0;
  private hitRegistry = new Set<string>();
  private prevHitboxPositions = new Map<string, { start: THREE.Vector3; end: THREE.Vector3 }>();

  private hitStopRemainingSec = 0;
  private shakeIntensity = 0;
  private shakeTime = 0;

  // Input & Combo Buffer
  private keys = new Set<string>();
  private comboBuffer: ComboBufferState = { input: null, bufferedAtMs: 0 };
  private comboCount = 0;
  private lastDamage = 0;

  // Saved Editor state to restore cleanly on exit
  private savedCharPos = new THREE.Vector3();
  private savedCharQuat = new THREE.Quaternion();
  private savedCamPos = new THREE.Vector3();
  private savedCamQuat = new THREE.Quaternion();

  // Combat Dummy
  private dummyGroup: THREE.Group;
  private dummyBodyMat: THREE.MeshStandardMaterial;
  private dummyHp = 500;
  private readonly dummyMaxHp = 500;
  private dummyFlashTimer = 0;
  private dummyKnockbackVel = new THREE.Vector3();
  private dummyPos = new THREE.Vector3(0, 0, 2.8);

  private onHudUpdate: (snap: PlaytestHudSnapshot) => void;
  private hudThrottle = 0;
  private traceLogs: string[] = [];
  private activeHitboxIds: string[] = [];
  private keyInputMap: Record<string, CombatInputType> = {
    KeyJ: 'light',
    KeyK: 'heavy',
    Space: 'dash',
  };

  public setKeyInputMap(map: Record<string, CombatInputType>) {
    this.keyInputMap = { ...map };
  }

  private pushTrace(entry: string) {
    const stamp = `${this.traceLogs.length + 1}`.padStart(2, '0');
    this.traceLogs = [`[${stamp}] ${entry}`, ...this.traceLogs].slice(0, 14);
  }

  constructor(params: {
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    characterRoot: THREE.Object3D;
    clips: THREE.AnimationClip[];
    sockets: WeaponSockets;
    vfx: VfxSystem;
    moves: CombatMoveDef[];
    config: PlaytestConfig;
    onHudUpdate: (snap: PlaytestHudSnapshot) => void;
  }) {
    this.scene = params.scene;
    this.camera = params.camera;
    this.characterRoot = params.characterRoot;
    this.sockets = params.sockets;
    this.vfx = params.vfx;
    this.moves = params.moves;
    this.config = params.config;
    this.onHudUpdate = params.onHudUpdate;

    this.mixer = new THREE.AnimationMixer(this.characterRoot);
    for (const c of params.clips) {
      const norm = normalizeClipName(c.name);
      this.clipsByNormName.set(norm, c);
      this.actionsByNormName.set(norm, this.mixer.clipAction(c));
    }

    // Build Combat Dummy (3-part composite with capsule hurtbox visual)
    this.dummyGroup = new THREE.Group();
    this.dummyGroup.name = 'CombatDummy';
    this.dummyBodyMat = new THREE.MeshStandardMaterial({
      color: 0x3b4254,
      metalness: 0.45,
      roughness: 0.5,
    });
    const baseMat = new THREE.MeshStandardMaterial({
      color: 0x1e2430,
      metalness: 0.7,
      roughness: 0.35,
    });
    const ringMat = new THREE.MeshStandardMaterial({
      color: 0xef4444,
      emissive: 0x7f1d1d,
      emissiveIntensity: 0.6,
      metalness: 0.3,
      roughness: 0.4,
    });

    const baseStand = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.52, 0.14, 18), baseMat);
    baseStand.position.set(0, 0.07, 0);
    baseStand.castShadow = true;
    baseStand.receiveShadow = true;

    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.55, 10), baseMat);
    post.position.set(0, 0.35, 0);

    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.32, 0.78, 8, 16), this.dummyBodyMat);
    torso.position.set(0, 1.05, 0);
    torso.castShadow = true;
    torso.receiveShadow = true;

    const chestBand = new THREE.Mesh(new THREE.TorusGeometry(0.33, 0.03, 8, 24), ringMat);
    chestBand.rotation.x = Math.PI / 2;
    chestBand.position.set(0, 1.18, 0);

    const head = new THREE.Mesh(new THREE.SphereGeometry(0.18, 14, 12), this.dummyBodyMat);
    head.position.set(0, 1.66, 0);
    head.castShadow = true;

    this.dummyGroup.add(baseStand, post, torso, chestBand, head);
    this.dummyGroup.position.copy(this.dummyPos);
  }

  public updateData(moves: CombatMoveDef[], config: PlaytestConfig) {
    this.moves = moves;
    this.config = config;
  }

  public enter() {
    if (this.active) return;
    this.active = true;

    this.savedCharPos.copy(this.characterRoot.position);
    this.savedCharQuat.copy(this.characterRoot.quaternion);
    this.savedCamPos.copy(this.camera.position);
    this.savedCamQuat.copy(this.camera.quaternion);

    this.characterRoot.position.set(0, 0, 0);
    this.characterRoot.rotation.set(0, 0, 0);
    this.dummyPos.set(0, 0, 2.8);
    this.dummyGroup.position.copy(this.dummyPos);
    this.scene.add(this.dummyGroup);

    this.resetDummy();
    this.state = 'Idle';
    this.currentMove = null;
    this.comboCount = 0;
    this.hitRegistry.clear();
    this.traceLogs = [];
    this.activeHitboxIds = [];
    this.pushTrace('Playtest bắt đầu → State: Idle');
    this.vfx.seek(0);
    this.vfx.setActiveMove(null);

    this.playLocomotionClip(this.config.idleClipName, 0.08);
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    this.emitHud();
  }

  public exit() {
    if (!this.active) return;
    this.active = false;
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    this.keys.clear();

    this.mixer.stopAllAction();
    this.scene.remove(this.dummyGroup);
    this.vfx.seek(0);

    this.characterRoot.position.copy(this.savedCharPos);
    this.characterRoot.quaternion.copy(this.savedCharQuat);
    this.camera.position.copy(this.savedCamPos);
    this.camera.quaternion.copy(this.savedCamQuat);
  }

  public resetDummy() {
    this.dummyHp = this.dummyMaxHp;
    this.dummyPos.set(0, 0, 2.8);
    this.dummyGroup.position.copy(this.dummyPos);
    this.dummyKnockbackVel.set(0, 0, 0);
    this.dummyFlashTimer = 0;
    this.comboCount = 0;
    this.lastDamage = 0;
    this.dummyBodyMat.emissive.setHex(0x000000);
    this.emitHud();
  }

  public triggerInput(input: CombatInputType) {
    if (!this.active) return;
    const now = performance.now();
    this.comboBuffer = { input, bufferedAtMs: now };

    if (this.state === 'Idle' || this.state === 'Run') {
      const starter = this.findStarterMove(input);
      if (starter) {
        this.pushTrace(
          `Input (${input}) → đặt trigger Animator → Transition → State: ${input === 'dash' ? 'Dash' : 'Attack'} → Move "${starter.name}"`
        );
        this.startMove(starter);
        this.comboBuffer.input = null;
      }
    }
  }

  private findStarterMove(input: CombatInputType): CombatMoveDef | null {
    return this.moves.find((m) => m.input === input && !m.mirrorOf) ?? null;
  }

  private handleKeyDown = (e: KeyboardEvent) => {
    const code = e.code;
    this.keys.add(code);
    const mapped = this.keyInputMap[code];
    if (mapped) {
      if (code === 'Space') e.preventDefault();
      this.triggerInput(mapped);
    } else if (code === 'KeyJ') {
      this.triggerInput('light');
    } else if (code === 'KeyK') {
      this.triggerInput('heavy');
    } else if (code === 'Space') {
      e.preventDefault();
      this.triggerInput('dash');
    }
  };

  private handleKeyUp = (e: KeyboardEvent) => {
    this.keys.delete(e.code);
  };

  private playLocomotionClip(clipName: string, fadeSec = 0.14) {
    const norm = normalizeClipName(clipName);
    const nextAction = this.actionsByNormName.get(norm);
    if (!nextAction) return;
    if (this.currentAction === nextAction && nextAction.isRunning()) return;

    nextAction.reset();
    nextAction.setLoop(THREE.LoopRepeat, Infinity);
    nextAction.clampWhenFinished = false;
    nextAction.enabled = true;
    nextAction.play();
    if (this.currentAction && this.currentAction !== nextAction) {
      this.currentAction.crossFadeTo(nextAction, fadeSec, true);
    }
    this.currentAction = nextAction;
  }

  private startMove(move: CombatMoveDef) {
    const norm = normalizeClipName(move.animationName);
    const action = this.actionsByNormName.get(norm);
    if (!action) return;

    // Face target dummy slightly if nearby, otherwise keep current facing
    const toDummyX = this.dummyPos.x - this.characterRoot.position.x;
    const toDummyZ = this.dummyPos.z - this.characterRoot.position.z;
    if (toDummyX * toDummyX + toDummyZ * toDummyZ < 25) {
      this.characterRoot.rotation.y = Math.atan2(toDummyX, toDummyZ);
    }

    action.reset();
    action.setLoop(THREE.LoopOnce, 1);
    action.clampWhenFinished = true;
    action.enabled = true;
    action.play();
    if (this.currentAction && this.currentAction !== action) {
      this.currentAction.crossFadeTo(action, 0.08, true);
    }
    this.currentAction = action;
    this.currentMove = move;
    this.state = move.input === 'dash' ? 'Dash' : 'Attack';
    this.moveTime = 0;
    this.prevMoveTime = 0;
    this.currentSwingId++;
    this.hitRegistry.clear();
    this.prevHitboxPositions.clear();

    this.vfx.seek(0);
    this.vfx.setActiveMove(move.id);
    this.emitHud();
  }

  public update(realDelta: number) {
    if (!this.active) return;

    // 1. ONE CLOCK: Hit-stop freezes gameDelta while camera shake & dummy flash use realDelta
    let timeScale = 1.0;
    if (this.state === 'HitStop') {
      this.hitStopRemainingSec -= realDelta;
      if (this.hitStopRemainingSec <= 0) {
        this.hitStopRemainingSec = 0;
        this.state = this.prevStateBeforeHitStop;
        this.emitHud();
      } else {
        timeScale = 0;
      }
    }

    const gameDelta = realDelta * timeScale;

    // 2. Step Mixer & Combat State Machine using gameDelta
    if (gameDelta > 0) {
      this.mixer.update(gameDelta);

      if (this.state === 'Idle' || this.state === 'Run') {
        this.updateLocomotion(gameDelta);
        this.vfx.update(gameDelta, 0, 0, 1, false);
      } else if ((this.state === 'Attack' || this.state === 'Dash' || this.state === 'Recover') && this.currentMove) {
        const move = this.currentMove;
        const clip = this.clipsByNormName.get(normalizeClipName(move.animationName));
        const duration = clip?.duration ?? 0.75;

        this.prevMoveTime = this.moveTime;
        this.moveTime = Math.min(duration, this.moveTime + gameDelta);

        if (this.state === 'Attack' && this.moveTime >= move.activeEnd) {
          this.state = 'Recover';
          this.activeHitboxIds = [];
          this.pushTrace(`Hết Active → State: Recover (frame ${Math.round(this.moveTime * 30)})`);
        }

        // Lunge during Active window for non-RM clips (or forward burst for Dash)
        if (this.moveTime >= move.startupEnd && this.moveTime <= move.activeEnd) {
          const activeDur = Math.max(0.05, move.activeEnd - move.startupEnd);
          const dist =
            move.input === 'dash'
              ? isRootMotionClip(move.animationName)
                ? 2.6
                : 2.6
              : move.lungeDistance ?? 0;
          if (dist > 0) {
            const speed = dist / activeDur;
            _forward.set(0, 0, 1).applyQuaternion(this.characterRoot.quaternion);
            this.characterRoot.position.addScaledVector(_forward, speed * gameDelta);
          }
        }

        // Clamp arena bounds
        this.characterRoot.position.x = THREE.MathUtils.clamp(this.characterRoot.position.x, -9, 9);
        this.characterRoot.position.z = THREE.MathUtils.clamp(this.characterRoot.position.z, -9, 9);

        // VFX timeline update
        this.vfx.update(gameDelta, this.prevMoveTime, this.moveTime, duration, true);

        // Swept Hit Detection
        if (move.input !== 'dash') {
          this.evaluateHitboxes(move, this.moveTime);
        }

        // Combo & Cancel transitions
        const nextMove = resolveComboTransition(
          move,
          this.moveTime,
          duration,
          this.comboBuffer,
          performance.now(),
          this.moves,
          200
        );
        if (nextMove) {
          this.comboBuffer.input = null;
          this.startMove(nextMove);
        } else if (this.moveTime >= duration - 0.005) {
          this.currentMove = null;
          this.activeHitboxIds = [];
          this.vfx.setActiveMove(null);
          this.state = 'Idle';
          this.pushTrace('Hoàn tất Move → Transition về State: Idle');
          this.playLocomotionClip(this.config.idleClipName, 0.15);
          this.emitHud();
        }
      }
    } else {
      // Frozen during hit-stop: still keep dummy flash / shake ticking on realDelta!
    }

    // 3. Dummy Hit Flash & Knockback
    if (this.dummyFlashTimer > 0) {
      this.dummyFlashTimer -= realDelta;
      if (this.dummyFlashTimer <= 0) {
        this.dummyBodyMat.emissive.setHex(0x000000);
      }
    }
    if (this.dummyKnockbackVel.lengthSq() > 0.001) {
      this.dummyPos.addScaledVector(this.dummyKnockbackVel, realDelta);
      this.dummyKnockbackVel.multiplyScalar(Math.exp(-8 * realDelta));
      this.dummyPos.x = THREE.MathUtils.clamp(this.dummyPos.x, -8.5, 8.5);
      this.dummyPos.z = THREE.MathUtils.clamp(this.dummyPos.z, -8.5, 8.5);
      this.dummyGroup.position.copy(this.dummyPos);
    }

    // 4. Third-Person Follow Camera + Shake (realDelta)
    this.updateFollowCamera(realDelta);

    this.hudThrottle += realDelta;
    if (this.hudThrottle >= 0.08) {
      this.hudThrottle = 0;
      this.emitHud();
    }
  }

  private updateLocomotion(dt: number) {
    let moveX = 0;
    let moveZ = 0;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) moveZ -= 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) moveZ += 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) moveX -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) moveX += 1;

    if (moveX !== 0 || moveZ !== 0) {
      // Move relative to camera horizontal direction
      this.camera.getWorldDirection(_forward);
      _forward.y = 0;
      _forward.normalize();
      _right.set(-_forward.z, 0, _forward.x);

      _moveDir.set(0, 0, 0).addScaledVector(_forward, -moveZ).addScaledVector(_right, moveX).normalize();

      const runSpeed = 4.6;
      this.characterRoot.position.addScaledVector(_moveDir, runSpeed * dt);
      this.characterRoot.position.x = THREE.MathUtils.clamp(this.characterRoot.position.x, -9, 9);
      this.characterRoot.position.z = THREE.MathUtils.clamp(this.characterRoot.position.z, -9, 9);

      const targetYaw = Math.atan2(_moveDir.x, _moveDir.z);
      const currentYaw = this.characterRoot.rotation.y;
      let diff = targetYaw - currentYaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      this.characterRoot.rotation.y = currentYaw + diff * (1 - Math.exp(-12 * dt));

      if (this.state !== 'Run') {
        this.state = 'Run';
        this.pushTrace('Input (WASD) → Speed > 0.1 → Transition → State: Run');
        this.playLocomotionClip(this.config.runClipName, 0.14);
        this.emitHud();
      }
    } else if (this.state !== 'Idle') {
      this.state = 'Idle';
      this.pushTrace('Dừng di chuyển → Speed = 0 → Transition → State: Idle');
      this.playLocomotionClip(this.config.idleClipName, 0.16);
      this.emitHud();
    }
  }

  private evaluateHitboxes(move: CombatMoveDef, t: number) {
    this.characterRoot.updateMatrixWorld(true);
    const hurtStart = { x: this.dummyPos.x, y: 0.55, z: this.dummyPos.z };
    const hurtEnd = { x: this.dummyPos.x, y: 1.65, z: this.dummyPos.z };
    const hurtRadius = 0.38;

    const newlyActive: string[] = [];
    const prevSet = new Set(this.activeHitboxIds);

    for (const hb of move.hitboxes) {
      if (t < hb.startTime || t >= hb.endTime) {
        this.prevHitboxPositions.delete(hb.id);
        continue;
      }
      newlyActive.push(hb.id);
      if (!prevSet.has(hb.id)) {
        this.pushTrace(`Frame ${Math.round(t * 30)} Active → Hitbox "${hb.id}" bật (${hb.socket})`);
      }

      const swingKey = `${this.currentSwingId}:${hb.id}:dummy`;
      if (this.hitRegistry.has(swingKey)) continue;

      const socketObj = this.sockets.getSocketObject(hb.socket);
      if (!socketObj) continue;

      socketObj.updateWorldMatrix(true, false);
      _currHbCenter.set(hb.offset[0], hb.offset[1], hb.offset[2]).applyMatrix4(socketObj.matrixWorld);

      if (hb.shape === 'capsule') {
        const halfLen = Math.max(0, hb.length * 0.5 - hb.radius);
        _currHbTip
          .set(hb.offset[0], hb.offset[1], hb.offset[2] - halfLen)
          .applyMatrix4(socketObj.matrixWorld);
        _currHbCenter
          .set(hb.offset[0], hb.offset[1], hb.offset[2] + halfLen)
          .applyMatrix4(socketObj.matrixWorld);
      } else {
        _currHbTip.copy(_currHbCenter);
      }

      const prev = this.prevHitboxPositions.get(hb.id);
      if (prev) {
        _prevHbCenter.copy(prev.start);
        _prevHbTip.copy(prev.end);
      } else {
        _prevHbCenter.copy(_currHbCenter);
        _prevHbTip.copy(_currHbTip);
      }

      this.prevHitboxPositions.set(hb.id, {
        start: _currHbCenter.clone(),
        end: _currHbTip.clone(),
      });

      const hitRes = testSweptCapsuleHit({
        prevStart: { x: _prevHbCenter.x, y: _prevHbCenter.y, z: _prevHbCenter.z },
        prevEnd: { x: _prevHbTip.x, y: _prevHbTip.y, z: _prevHbTip.z },
        currStart: { x: _currHbCenter.x, y: _currHbCenter.y, z: _currHbCenter.z },
        currEnd: { x: _currHbTip.x, y: _currHbTip.y, z: _currHbTip.z },
        hitRadius: hb.radius,
        hurtStart,
        hurtEnd,
        hurtRadius,
      });

      if (hitRes.hit && hitRes.contactPoint) {
        this.hitRegistry.add(swingKey);
        _contactVec.set(hitRes.contactPoint.x, hitRes.contactPoint.y, hitRes.contactPoint.z);

        // Exact order from spec: damage -> hit-stop -> camera shake -> vfx.triggerEvent('on_hit_impact')
        this.dummyHp = Math.max(0, this.dummyHp - hb.damage);
        if (this.dummyHp === 0) {
          // Auto-refill after hitting 0 or keep 0 until reset
        }
        this.lastDamage = hb.damage;
        this.comboCount++;

        this.dummyFlashTimer = 0.14;
        this.dummyBodyMat.emissive.setHex(0xff3b30);

        // Knockback away from character
        const kbDirX = this.dummyPos.x - this.characterRoot.position.x;
        const kbDirZ = this.dummyPos.z - this.characterRoot.position.z;
        const len = Math.hypot(kbDirX, kbDirZ) || 1;
        this.dummyKnockbackVel.set((kbDirX / len) * hb.knockback * 2.2, 0, (kbDirZ / len) * hb.knockback * 2.2);

        if (hb.hitStopMs > 0) {
          this.prevStateBeforeHitStop = this.state;
          this.state = 'HitStop';
          this.hitStopRemainingSec = hb.hitStopMs / 1000;
        }

        this.shakeIntensity = Math.min(0.22, 0.06 + hb.damage * 0.0025);
        this.vfx.triggerEvent('on_hit_impact', _contactVec, move.id);
        this.pushTrace(
          `Va chạm Dummy! Sát thương: ${hb.damage} dmg · HitStop ${hb.hitStopMs}ms · VFX on_hit_impact`
        );
        this.emitHud();
      }
    }
    this.activeHitboxIds = newlyActive;
  }

  private updateFollowCamera(realDelta: number) {
    _camTarget.set(
      this.characterRoot.position.x,
      this.characterRoot.position.y + 1.25,
      this.characterRoot.position.z
    );
    _camGoal.set(
      this.characterRoot.position.x - 1.6,
      this.characterRoot.position.y + 2.65,
      this.characterRoot.position.z - 4.6
    );

    const k = 1 - Math.exp(-7 * realDelta);
    this.camera.position.lerp(_camGoal, k);

    if (this.shakeIntensity > 0.001) {
      this.shakeTime += realDelta * 55;
      this.camera.position.x += Math.sin(this.shakeTime) * this.shakeIntensity;
      this.camera.position.y += Math.cos(this.shakeTime * 1.3) * this.shakeIntensity * 0.8;
      this.shakeIntensity *= Math.exp(-14 * realDelta);
    }

    this.camera.lookAt(_camTarget);
  }

  private emitHud() {
    const currentFrame = this.currentAction
      ? Math.round(this.currentAction.time * 30)
      : Math.round(this.moveTime * 30);
    this.onHudUpdate({
      state: this.state,
      activeMoveName: this.currentMove?.name ?? null,
      dummyHp: this.dummyHp,
      dummyMaxHp: this.dummyMaxHp,
      lastDamage: this.lastDamage,
      comboCount: this.comboCount,
      hitStopRemainingMs: Math.round(this.hitStopRemainingSec * 1000),
      currentFrame,
      activeHitboxIds: [...this.activeHitboxIds],
      recentTraceLogs: [...this.traceLogs],
    });
  }

  public dispose() {
    this.exit();
    this.dummyGroup.traverse((obj) => {
      const m = obj as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
      if (m.material) {
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        for (const mat of mats) mat.dispose();
      }
    });
  }
}
