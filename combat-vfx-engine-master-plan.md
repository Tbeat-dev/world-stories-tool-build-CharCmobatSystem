# Kế hoạch tổng hợp: Character Combat & VFX Engine (fork Mesh2Motion)

Phiên bản hợp nhất của: kế hoạch gốc (Phần 0 + Phase 1–3) + phần bổ sung import/export + logic engine, đã **đối chiếu với source thật** của `Mesh2Motion/mesh2motion-app`.

---

## 1. Quyết định kiến trúc

| Hạng mục | Quyết định | Lý do |
|---|---|---|
| Renderer | **Giữ nguyên `WebGLRenderer`** của Mesh2Motion | Không phá Auto-Rig, Weight Painting, Animation Preview |
| Công cụ làm việc | AI IDE mở thư mục `mesh2motion-app` (Cursor, Windsurf, Claude Code, VS Code) | AI phải đọc được cấu trúc repo thật |
| Cô lập code mới | `src/combat/`, `src/vfx/`, `src/combat-ui/` | Không động vào luồng cũ |
| Xuất ra game | `.glb` (có socket) + `<character>.combat.json` + `VfxSystem.js` | Game Three.js dùng lại độc lập |
| Hướng WebGPU | **Dự án riêng** (T-BEAT trên AI Studio), không trộn vào repo này | WebGPURenderer cấm `ShaderMaterial`, trong khi Phase 2 dùng `ShaderMaterial` |

Mốc khởi động nhanh: trang **VFX Skill** đã build trước đó (`src/vfx/VfxSystem.ts` dùng `ShaderMaterial`, có burst/trail/ring) tương thích WebGL, có thể dùng làm nền cho Phase 2.

## 2. Clone và chạy

```bash
git clone https://github.com/Mesh2Motion/mesh2motion-app.git
cd mesh2motion-app
npm install
npm run dev      # kiểm tra package.json nếu tên script khác
```
Cần Git và Node.js (LTS). Repo dùng Vite + TypeScript + Three.js, có sẵn vitest.

## 3. Lộ trình

| Giai đoạn | Mục tiêu | Kiểm chứng |
|---|---|---|
| Phần 0 | Luật bảo toàn repo + dữ kiện đã xác minh | AI đọc cấu trúc thật, không phá luồng cũ |
| Phase 1 | Socket vũ khí + Move & Hitbox Editor | Vũ khí bám tay, hitbox đổi màu đúng thời điểm |
| Phase 2 | VFX độc lập (5 preset) + timeline | VFX chạy, loop/scrub sạch, không rò bộ nhớ |
| Phase 3 | Playtest Arena + Export trọn gói | Đánh thử WASD, xuất `.glb` + `.combat.json` + runtime |

Quy tắc: dán **Phần 0** ở lượt đầu, chỉ sang phase sau khi phase trước đạt Acceptance Tests và đã nộp Khối báo cáo.

## 4. Dữ kiện đã xác minh trong repo (AI không được đoán khác)

1. **Vòng lặp:** `Mesh2MotionEngine.ts` có `add_frame_listener((delta) => ...)` và đúng một `requestAnimationFrame`. Dùng hook này, không sửa vòng lặp, không tạo renderer/loop thứ hai.
2. **AnimationPlayer:** không có `previousTime`/`currentTime`. Thời gian nằm ở `action.time` của action đầu tiên; UI scrubber tính theo **30 FPS**; player tự loop bằng `action.time = 0` khi `time >= duration`.
3. **Props có sẵn:** `src/lib/processes/animations-listing/props/` gồm `PropsManager`, `PropCatalog` (kiếm, rìu, giáo, cung...), `HandBoneResolver`, `PropsExportFilter`. Props gắn cờ `userData.is_mesh2motion_prop === true`; export "skeleton only" tự gỡ props.
4. **Export:** `StepExportToFile.ts` đưa tổ tiên cao nhất của root bone và của skinned mesh vào scene export (`ExportHierarchyService`), đổi khoảng trắng trong tên clip thành `_`, tạo biến thể `<tên>_mirror` khi bật mirror, và có thể **đổi tên xương sang Mixamo** (`ExportBoneNamingService`). Có thêm `ExportAnimationCleanupService` và `GlbSkinCleanupService`. Từ chối export nếu chưa chọn clip nào.
5. **Clip:** thư viện nạp clip có nhân `skeleton_scale`; chỉ clip có tên kết thúc `RM` giữ track vị trí root (root motion).
6. **Hand bone:** `HandBoneResolver.resolve(skeleton, PropSide.Right|Left)` đã xử lý `hand_r`, `Hand_R`, `DEF-hand.R`, `mixamorigRightHand`...

## 5. PHẦN 0 — Luật mở rộng repo (dán đầu tiên)

```
You are extending a full local clone of `Mesh2Motion/mesh2motion-app`
(Vite + TypeScript + Three.js WebGLRenderer) into a "Character Combat & VFX Engine".

=== STRICT PRESERVATION RULES ===
1. FIRST inspect package.json, the src/ tree and key files (src/Mesh2MotionEngine.ts,
   src/lib/processes/animations-listing/AnimationPlayer.ts,
   src/lib/processes/export-to-file/StepExportToFile.ts). Never guess paths or symbols.
2. DO NOT rewrite, break or downgrade: mesh import, skeleton placement and mirroring,
   auto-skinning / weight binding, animation library + retargeting + playback, GLB/FBX export.
3. KEEP the existing Three.js version and WebGLRenderer. Do NOT switch to WebGPURenderer.
4. ADD features as isolated modules:
   - src/combat/     (WeaponSockets, CombatMoveStore, HitboxManager, PlaytestController)
   - src/vfx/        (VfxSystem: ZERO imports from Mesh2Motion UI/app code, VfxPresetLibrary, WeaponRibbon)
   - src/combat-ui/  (panels wired into the existing layout without breaking existing steps)
5. Hook into the existing loop with engine.add_frame_listener(). Never create a second
   renderer or a second requestAnimationFrame loop. Do not edit the loop itself.
6. All user-facing logs and errors of the new features are in clear Vietnamese.
7. Before modifying any existing file, state the exact minimal hook you will add.

=== REUSE WHAT EXISTS (verified, do not duplicate) ===
- Weapons: reuse the props system (PropsManager, PropCatalog, HandBoneResolver,
  PropsExportFilter; props are tagged userData.is_mesh2motion_prop). Do NOT build a separate blade.
  Resolve hand bones with HandBoneResolver.resolve(skeleton, PropSide.Right/Left).
- AnimationPlayer has NO previousTime/currentTime: add a tiny read-only getter
  (clip name, current time, duration, isPlaying) and track the previous time yourself.
  Times in every new schema are SECONDS; the scrubber UI uses 30 FPS frames.
- The player loops by setting action.time = 0; detect wrap with (current < previous).
- Exporter renames clips (whitespace -> "_"), appends "_mirror" for mirrored variants and
  can rename bones to Mixamo names. New data must stay consistent with these.
- Repo uses vitest: write *.test.ts for pure logic (schema validation, hit math, combo state
  machine, name normalization, loop-wrap event firing).
```

## 6. Schema tổng hợp (combat.json v1)

```ts
interface CombatFile {
  version: 1
  meta: {
    character: string; skeletonType: string
    unitScale: number            // meters after scale
    fps: 30; timeUnit: 'seconds' // times are relative to the START OF THE CLIP
    boneNaming: 'default' | 'mixamo'
    createdWith: 'mesh2motion-combat'
  }
  sockets: SocketDef[]
  moves: CombatMoveDef[]
  vfxPresets: VfxPreset[]
  vfxBindings: VfxBinding[]
}
interface SocketDef { name: string; bone: string; boneExport: string
  position: [number,number,number]; rotation: [number,number,number]; scale: [number,number,number] }
// socket names: socket_hand_r, socket_hand_l, socket_chest, socket_root, socket_weapon_base, socket_weapon_tip
interface CombatMoveDef {
  id: string; name: string
  animationName: string          // normalized like the exporter (whitespace -> "_")
  input: 'light' | 'heavy' | 'dash'
  startupEnd: number; activeEnd: number; cancelStart: number
  nextComboMoveId: string | null
  mirrorOf: string | null
  lungeDistance?: number         // for non-RM clips
  hitboxes: CombatHitboxDef[]
}
interface CombatHitboxDef {
  id: string
  socket: string                 // stable reference
  bone: string; boneExport: string  // kept for tools that only see bones
  shape: 'sphere' | 'capsule'
  offset: [number,number,number]; radius: number; length: number
  startTime: number; endTime: number
  damage: number; knockback: number; hitStopMs: number
}
type VfxType = 'burst' | 'trail_particles' | 'weapon_ribbon' | 'shockwave_ring' | 'aura'
type VfxTrigger = 'timeline' | 'on_hit_impact'
interface VfxPreset { id: string; name: string; type: VfxType
  colorStart: string; colorEnd: string; sizeStart: number; sizeEnd: number
  count: number; lifetime: number; duration: number; speed: number; spread: number
  gravity: number; followBone: boolean }
interface VfxBinding { id: string; presetId: string; moveId: string; trigger: VfxTrigger
  time: number                   // seconds in the move's clip (ignored for on_hit_impact)
  socket: string; socketTip?: string
  offset: [number,number,number]; rotation: [number,number,number] }
```

## 7. PHASE 1 — Combat Layer, Weapon Sockets, Hitbox Editor

```
PHASE 1: COMBAT SOCKETS + MOVE & HITBOX EDITOR ON TOP OF MESH2MOTION

1. ENGINE HOOK (MINIMAL DIFF)
   - Use engine.add_frame_listener for the per-frame tick.
   - Expose a small CombatContext from existing objects (do not copy): scene, camera,
     renderer, controls, rigged character root + THREE.Skeleton, and animation state
     (clipName, currentTime, previousTime, duration, isPlaying) via the new read-only getter.

2. SOCKETS (src/combat/WeaponSockets.ts)
   - Auto-detect hands via HandBoneResolver; chest/root/feet by name with a fallback bone dropdown.
   - Create Object3D sockets tagged userData.is_combat_socket = true:
     socket_hand_r, socket_hand_l, socket_chest, socket_root, socket_weapon_base, socket_weapon_tip.
   - Weapon: reuse the props system. Derive weapon_base/tip from the equipped prop's bounding box
     along its longest axis, parented to the prop. No prop -> default pair on the hand + a UI note.
   - Edit socket offset/rotation with TransformControls without conflicting with bone gizmos.

3. COMBAT MOVE & HITBOX EDITOR (src/combat/CombatMoveStore.ts, HitboxManager.ts)
   - New UI tab/step "Combat & VFX", available once a character is rigged/animated.
   - Schema: CombatMoveDef / CombatHitboxDef as in section 6.
   - Timeline overlay synced with AnimationPlayer: Startup (yellow), Active (red),
     Recovery (gray), Cancel marker (cyan).
   - Live translucent hitbox gizmos attached to sockets, bright red during [startTime, endTime]
     when playing or scrubbing. Clamp times to the clip duration; flag out-of-range hitboxes red.

ACCEPTANCE TESTS:
1. Full original flow (Upload -> Rig -> Skin -> Animate -> Export) works with zero regressions.
2. Weapon + socket_weapon_base/tip follow the hand bone during any animation.
3. Scrub/play toggles hitbox active color exactly at configured timestamps.
4. No duplicate render loops, no console errors.
5. vitest passes for hitbox timing and schema validation.
```

## 8. PHASE 2 — VFX độc lập + timeline binder

```
PHASE 2: STANDALONE VFX CREATOR & TIMELINE BINDER

src/vfx/VfxSystem.ts depends ONLY on `three` (zero imports from Mesh2Motion app/UI/combat-ui).

1. DATA: VfxType, VfxTrigger, VfxPreset, VfxBinding as in section 6.

2. RENDERING (WebGLRenderer, zero per-frame allocations)
   - Particle pool (burst, trail_particles, aura): typed-array CPU simulation, max 3000,
     THREE.Points + soft-glow ShaderMaterial (additive, depthWrite false, per-particle size/color/alpha by age).
   - weapon_ribbon: pre-allocated triangle-strip BufferGeometry ring buffer sampling
     socket_weapon_base/tip world positions with Catmull-Rom smoothing, additive fade along the trail.
     Sampled on a fixed step (about 120 Hz) so the shape does not depend on frame rate.
   - shockwave_ring: pooled RingGeometry meshes, scale 0 -> sizeEnd, fading opacity.

3. SYNC
   - vfx.update(dt, prevTime, currTime): fires timeline bindings when playback crosses binding.time.
     Loop wrap (curr < prev): fire (prev, duration] then [0, curr].
   - vfx.seek(time): clears live particles and ribbons, fires nothing.
   - vfx.triggerEvent('on_hit_impact', worldPos, hitId): spawn the bound impact preset.
   - dispose(): free every geometry/material/texture.

4. EDITOR PANEL + 5 PRESETS
   - Live parameter editor + "Bắn thử (Test Fire)".
   - Presets: Kiếm Khí Đỏ (weapon_ribbon), Tia Lửa Va Chạm (burst), Sóng Xung Kích
     (shockwave_ring), Hỏa Khí Tụ Lực (aura), Vệt Hư Không (trail_particles).
   - VFX track on the timeline: attach presets to any socket at the current time; click markers
     to edit/duplicate/delete with live preview.

ACCEPTANCE TESTS:
1. All 5 presets render smoothly on a rigged character during playback.
2. weapon_ribbon draws a smooth glowing arc matching a slash.
3. Looping fires VFX each cycle; scrubbing clears live VFX; ribbon resets on seek/loop/move change.
4. VfxSystem.ts has no Mesh2Motion imports; renderer.info.memory stays constant over 60 s of looping.
```

## 9. PHASE 3 — Playtest Arena + Export cho game

```
PHASE 3: COMBAT PLAYTEST SANDBOX + GAME EXPORT PIPELINE

1. PLAYTEST MODE
   - Button "Đánh thử (Playtest)": Orbit editor camera -> third-person follow camera; exiting
     restores the editor camera, controls, mixer state and removes the dummy and every listener.
   - Combat Dummy: capsule hurtbox, floating HP bar, hit-flash, Reset button.
   - Controls: WASD move; Left Click / J light combo; Right Click / K heavy; Space dash.
   - Implement the COMBAT RUNTIME SPEC (section 11).

2. EXPORT / IMPORT: follow the IMPORT/EXPORT RULES (section 10).
   - Export rigged GLB with sockets (extend StepExportToFile or add a dedicated button; reuse its flow).
   - Export/Import <character>.combat.json with Vietnamese validation messages.
   - Download standalone VfxSystem.js + "Copy Embed Snippet" for a blank Three.js game.

3. UNDO / REDO + DRAFT
   - Ctrl+Z / Ctrl+Y (max 50) for sockets, hitboxes, VFX bindings (command stack, no full snapshots).
   - localStorage keeps only the combat/VFX JSON draft per character (never GLB/binary), with try/catch.
```

## 10. Quy tắc IMPORT / EXPORT (bắt buộc)

```
1. NAMING CONTRACT
   - Sockets are the stable reference: hitboxes and bindings use `socket` names. When a bone
     reference is unavoidable, store BOTH `bone` (rig) and `boneExport` (after export renaming).
   - With BoneNamingStructure.Mixamo, compute boneExport using the exporter's own mapper
     (MixamoMapper.map_source_bone_name_to_mixamo).
   - Sockets keep fixed names and the tag userData.is_combat_socket = true.

2. CLIP NAME CONTRACT
   - animationName is normalized exactly like the exporter (whitespace -> "_"); mirrored = "<name>_mirror".
   - A move whose clip is not in the current export selection is an error (Vietnamese) that
     blocks the combat export. No dangling references.
   - Mirrored clips: auto-generate mirrored moves (swap _l/_r sockets, mirror x offsets) OR exclude
     them with a warning. Pick one and document it in the UI.

3. GLB EXPORT
   - Reuse StepExportToFile. Sockets (children of bones) export as named nodes with the hierarchy.
   - Skeleton-only export keeps sockets (tagged); props are still removed by PropsExportFilter.
   - GLB only. For FBX disable the combat option with "FBX không hỗ trợ socket".
   - Verify ExportAnimationCleanupService and GlbSkinCleanupService do not drop sockets.

4. IMPORT / VALIDATION (never half-apply, Vietnamese messages)
   - Check: supported version, unique ids, animationName exists, nextComboMoveId exists,
     0 <= startTime < endTime <= duration, radius/length > 0, every presetId/moveId exists,
     combo graph has no unreachable or invalid links.
   - Rebinding to another rig: resolve sockets by name, then HandBoneResolver, then bone name;
     list unresolved references as warnings and let the user pick a bone.
   - Re-importing an exported GLB: detect socket_* nodes, rebuild the socket list, offer to load the matching .combat.json.
   - Newer unknown version -> refuse with a clear message; older version -> migrate and report changes.

5. PERSISTENCE: localStorage stores only the JSON draft, keyed per character,
   with a fallback when storage is unavailable.
```

## 11. Logic engine Combat runtime (đặc tả bắt buộc)

```
Keep pure logic separate from Three.js so it can be unit tested.

1. ONE CLOCK
   - gameDelta = realDelta * timeScale. Hit-stop sets timeScale to 0 for hitStopMs.
   - Mixer, hit windows, VFX timeline and ribbon sampling use gameDelta.
   - Camera shake and UI use realDelta (shake must keep running during hit-stop).

2. STATE MACHINE: Idle, Run, Attack(move), HitStop(prev), Dash, Recover.
   - Idle/Run/Dash clips chosen by dropdowns (default by name match, warn if missing); crossFade between them.
   - Attack plays move.animationName once. Startup [0,startupEnd), Active [startupEnd,activeEnd),
     Recovery [activeEnd,duration). Movement input ignored except dash-cancel after cancelStart.
   - Combo: during [cancelStart, duration] a buffered input (200 ms) starts nextComboMoveId of the same
     input type; none -> back to Idle/Run.
   - Dash: fixed duration/distance, optional i-frames, interruptible only after its own recover.
   - Root motion: only clips ending in "RM" keep root position; for other attacks apply lungeDistance during Active.
   - Facing: rotate toward movement direction (smoothed); attacks face the aim/target direction.
   - Playtest uses its own controller and must not fight AnimationPlayer's actions
     (pause/restore AnimationPlayer when entering/exiting Playtest).

3. HIT DETECTION
   - Active hitbox: startTime <= t < endTime in clip time.
   - Fast swings tunnel through small hurtboxes: sample each hitbox at N substeps between previous
     and current frame (N = ceil(distanceMoved / (radius * 0.5)), min 1, max 8). Capsule/sphere math
     lives in pure functions with unit tests.
   - Hit registry per (swingId, targetId): max one hit per swing per target; cleared on move start,
     loop wrap and seek.
   - Contact point = closest point between the hitbox sample and the hurtbox axis.
   - On hit, in order: damage -> hit-stop (attacker; dummy flashes) -> camera shake ->
     vfx.triggerEvent('on_hit_impact', contactPoint, hitId).

4. EVENT FIRING: events fire when playback CROSSES their time; loop wrap fires (prev, duration] then [0, curr];
   seek/scrub fires nothing and clears live VFX and the hit registry.

5. CLEANUP: pools allocated once; dispose() on every module; leaving Playtest restores everything.
```

## 12. Acceptance Tests tổng hợp

| # | Kiểm tra | Phase |
|---|---|---|
| 1 | Luồng gốc Upload → Rig → Skin → Animate → Export không hồi quy | Tất cả |
| 2 | Weapon + `socket_weapon_base/tip` bám tay trong mọi animation | 1 |
| 3 | Hitbox đổi màu đúng thời điểm khi play/scrub | 1 |
| 4 | 5 preset VFX chạy mượt, ribbon cong mượt theo nhát chém | 2 |
| 5 | Loop bắn VFX đúng mỗi vòng; scrub xoá sạch VFX/ribbon | 2 |
| 6 | `VfxSystem.ts` không import Mesh2Motion; `renderer.info.memory` ổn định 60 s | 2 |
| 7 | Playtest: WASD, combo, hit-stop, tia lửa tại điểm va chạm, thoát về Editor sạch | 3 |
| 8 | Hit-stop đóng băng animation, ribbon, VFX; camera shake vẫn chạy | 3 |
| 9 | Export GLB (tên xương Default **và** Mixamo): load lại bằng GLTFLoader thấy đủ `socket_*` đúng parent | 3 |
| 10 | Export có mirror: không còn tham chiếu clip treo | 3 |
| 11 | Export FBX: tuỳ chọn combat bị tắt kèm giải thích | 3 |
| 12 | Import `.combat.json` sai (thiếu clip, id lỗi, thời gian sai): không áp dụng gì, liệt kê đủ lỗi tiếng Việt | 3 |
| 13 | Gắn `.combat.json` lên rig khác: cảnh báo socket chưa khớp, cho chọn lại | 3 |
| 14 | `vitest` pass: validate schema, chuẩn hoá tên, hit detection (kể cả đòn nhanh xuyên), combo, loop-wrap | 1–3 |
| 15 | Undo/Redo khôi phục đúng trạng thái; autosave khôi phục sau reload | 3 |

## 13. Khối báo cáo (dán cuối MỖI phase)

```
Report honestly after completing this phase:
1. Existing Mesh2Motion files modified (and the exact hooks added)
2. New files created
3. Features implemented (only what exists in code)
4. Acceptance Tests: PASS / FAIL / NOT RUN for each item + how you verified it
5. Regression check of the original workflow (Upload -> Rig -> Skin -> Animate -> Export)
6. Known limitations and remaining risks
Do not claim a feature works unless it was implemented and tested. Do not touch anything outside this phase.
```

## 14. Thứ tự ưu tiên và rủi ro

1. **Làm Phase 1 trước, không nhảy cóc.** Socket + hitbox là nền cho VFX và Playtest.
2. **Rủi ro lớn nhất:** export. Test GLB re-load (mục 9 trong bảng test) ngay khi có socket đầu tiên, đừng đợi Phase 3.
3. **Rủi ro thứ hai:** Playtest tranh quyền với `AnimationPlayer`. Quy định rõ ai sở hữu mixer khi vào/ra Playtest.
4. **Đừng trộn WebGPU vào repo này.** Muốn thử WebGPU, làm trong dự án T-BEAT riêng; hai bên chỉ dùng chung hợp đồng JSON.
