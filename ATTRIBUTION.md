# Animation skill assets and sources

## Phase 1 catalog

No third-party animation binaries are bundled by this phase. The catalog references existing procedural clips from `src/combat/RigBuilder.ts` (`Idle`, `Run`, `Slash_Light_1`, `Slash_Light_2`, and `Heavy_Cleave`) and uses semantic pose keys for movements that do not have a compatible local clip. Locomotion skills are marked in-place (`rootMotion: false`).

## Mesh2Motion review (not bundled)

The following Mesh2Motion human GLBs were inspected to verify their embedded animation names. They are not included in the application because the inspected files target a `root` / `pelvis` / `spine_01` skeleton and this repository has no retargeter for that rig:

| GLB file | Embedded animation name |
| --- | --- |
| `walk.glb` | `Walk` |
| `walk-stealth.glb` | `Walk_Stealth` |
| `turn-left-90.glb` | `Turn_Left_90` |
| `turn-right-90.glb` | `Turn_Right_90` |
| `idle-subtle.glb` | `Idle_Subtle` |
| `idle-listening.glb` | `Idle Listening` |
| `greeting.glb` | `Greeting` |
| `head-nod.glb` | `Head Nod` |
| `salute.glb` | `Salute` |
| `two-handed-horizontal-swing.glb` | `Two_Handed_Horizontal_Swing` |
| `two-handed-overhead-slam.glb` | `Two_Handed_Overhead_Slam` |
| `spear-thrust.glb` | `Spear_Thrust` |
| `sword-block.glb` | `Sword_Block` |
| `dodge-left.glb` | `Dodge_left` |
| `hit-knockback.glb` | `Hit_Knockback` |
| `death-a.glb` | `Death_A` |
| `cheer-two-arms.glb` | `Cheering_Two_Hands` |
| `bow.glb` | `Bow` |
| `dizzy.glb` | `Dizzy` |
| `defend.glb` | `Defend` |

Mesh2Motion states that its 3D models, rigs, and animations are CC0 1.0. See the [Mesh2Motion project](https://github.com/Mesh2Motion/mesh2motion-app) and its [CC0 license text](https://github.com/Mesh2Motion/mesh2motion-app/blob/main/LICENSE-CC0.MD). This record is for source review; it does not indicate that these assets are distributed here.

