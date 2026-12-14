import * as THREE from 'three';
import { resolveHumanBoneRoleMap } from '../../ai-anim/BoneRoleMap';
import { SAMPLE_POSE_SCRIPTS } from '../../ai-anim/PoseScript';
import { solvePoseScriptToAuthoredClip } from '../../ai-anim/PoseSolver';
import { buildThreeAnimationClip } from '../../animator/ClipBuilder';
import type { PoseSnapshotMap } from '../../animator/types';
import { createInitialProjectState, threeClipToAnimClip } from '../../store/projectStore';
import { computeBoneMapHash, getStepGates } from '../../store/projectValidation';
import { sanitizeObject3D } from '../s0Sanitize';
import { runS1Normalize } from '../s1Normalize';
import { runS2Analyze } from '../s2Analyze';
import { runS3Capsule } from '../s3Capsule';
import { runS4Landmarks } from '../s4Landmarks';
import { runS5SkeletonFit } from '../s5SkeletonFit';
import { computeGeodesicSkinMath } from '../s6Math';
import { evaluateQualityDoctorMath } from '../s7Math';
import {
  buildSkinnedGroupFromPipeline,
  exportPipelineCharacterPackage,
  importPipelineCharacterPackage,
} from '../s8Package';
import { buildSyntheticTestModels, disposeObject3DTree } from '../selftest/syntheticGenerator';
import type { PipelineTestCaseResult } from '../types';

export async function runGroupHDownstreamTests(): Promise<PipelineTestCaseResult[]> {
  const results: PipelineTestCaseResult[] = [];
  const models = buildSyntheticTestModels();
  const chibiSword = models.find((m) => m.id === 'chibi_sword')!;

  const s0 = await sanitizeObject3D(chibiSword.group, 'h_chibi_sword', {
    inputHash: 'h_chibi_sword',
    useWorker: false,
  });
  const s1 = await runS1Normalize(
    s0.data!,
    { targetHeightMeters: 1.8, userConfirmedOrientation: true },
    { useWorker: false }
  );
  const norm = s1.data!;
  const s3 = await runS3Capsule(norm, {}, { useWorker: false });
  const s2 = await runS2Analyze(norm, s3.data!.analysis, { useWorker: false });
  const s4 = await runS4Landmarks(norm, s2.data!);
  const s5 = await runS5SkeletonFit(norm, s2.data!, s4.data!);
  const pos = norm.geometry.getAttribute('position').array as Float32Array;
  const idx = norm.geometry.getIndex()?.array as Uint32Array | null;
  const skin = computeGeodesicSkinMath({
    positions: pos,
    indices: idx,
    vertexComponentIds: norm.vertexComponentIds,
    rigidParts: norm.rigidParts,
    skeletonFit: s5.data!,
    landmarks: s4.data!,
    options: { hardness: 3, smoothIterations: 3, voxelResolution: 40 },
  });
  const doc = evaluateQualityDoctorMath({
    norm,
    capsule: s3.data!.capsule,
    landmarks: s4.data!,
    skeletonFit: s5.data!,
    skinResult: skin,
  });

  const built = buildSkinnedGroupFromPipeline({
    characterName: 'H_Test_Hero',
    norm,
    capsule: s3.data!.capsule,
    skeletonFit: s5.data!,
    skinResult: skin,
  });

  // H1: Play procedural Idle/Run/Slash 3s
  {
    const t0 = performance.now();
    const ok = doc.proof.passed && !doc.proof.exploded && doc.proof.nanCount === 0;
    results.push({
      id: 'H1_procedural_proof_playback',
      group: 'H',
      name: 'H1 Phát 3s Idle + Walk + Slash trên rig mới',
      status: ok ? 'PASS' : 'FAIL',
      measured: `nan=${doc.proof.nanCount}, maxDisp=${doc.proof.maxDisplacementRatioHeight}x, exploded=${doc.proof.exploded}`,
      limit: '0 NaN, maxDisp < 1.2x height',
      ms: Number((performance.now() - t0).toFixed(2)),
      targetStage: 'S7',
    });
  }

  // H2: Capsule & WeaponSocket socket_hand_r proximity to wrist_r + feet floor
  {
    const t0 = performance.now();
    built.rootGroup.updateMatrixWorld(true);
    const sockHandR = built.rootGroup.getObjectByName('socket_hand_r');
    const handRPos = new THREE.Vector3();
    if (sockHandR) sockHandR.getWorldPosition(handRPos);
    const wristR = s4.data!.points.wrist_r.pos;
    const socketWristDist = sockHandR
      ? Math.hypot(handRPos.x - wristR[0], handRPos.y - wristR[1], handRPos.z - wristR[2])
      : 999;
    const capsuleFloorErrCm =
      Math.abs(s3.data!.capsule.center[1] - s3.data!.capsule.halfSegment - s3.data!.capsule.radius) *
      100;
    const h = norm.heightMeters || 1.8;
    const ok = socketWristDist <= 0.03 * h && capsuleFloorErrCm <= 1.0;
    results.push({
      id: 'H2_combat_capsule_sockets',
      group: 'H',
      name: 'H2 Capsule chạm sàn (<=1cm) & socket_hand_r khớp cổ tay (<=3% height)',
      status: ok ? 'PASS' : 'FAIL',
      measured: `socketDist=${((socketWristDist / h) * 100).toFixed(2)}%, floorErr=${capsuleFloorErrCm.toFixed(2)}cm`,
      limit: 'socket <= 3%, floor <= 1cm',
      ms: Number((performance.now() - t0).toFixed(2)),
      targetStage: 'S8',
    });
  }

  // H3: Export character.glb + profile.json & re-import round-trip
  {
    const t0 = performance.now();
    try {
      const pkg = await exportPipelineCharacterPackage({
        characterName: 'H3_Roundtrip',
        sourceFileName: 'h3.glb',
        norm,
        capsule: s3.data!.capsule,
        landmarks: s4.data!,
        skeletonFit: s5.data!,
        quality: doc,
        skinResult: skin,
        clips: built.clips,
      });
      const reimported = await importPipelineCharacterPackage(pkg.glbBuffer, pkg.profileJson);
      const boxOrig = new THREE.Box3().setFromBufferAttribute(
        norm.geometry.getAttribute('position') as THREE.BufferAttribute
      );
      const boxRe = new THREE.Box3().setFromObject(reimported.data!.group);
      const origSize = boxOrig.getSize(new THREE.Vector3());
      const reSize = boxRe.getSize(new THREE.Vector3());
      const bboxDeltaPct =
        (Math.max(
          Math.abs(origSize.x - reSize.x),
          Math.abs(origSize.y - reSize.y),
          Math.abs(origSize.z - reSize.z)
        ) /
          Math.max(1e-4, norm.heightMeters)) *
        100;
      const ok =
        reimported.ok &&
        reimported.data!.boneNames.length === 20 &&
        reimported.data!.socketNames.includes('socket_hand_r') &&
        bboxDeltaPct <= 0.5 &&
        Math.abs(reimported.data!.profile.capsule.radius - s3.data!.capsule.radius) < 1e-4;
      results.push({
        id: 'H3_s8_export_reimport',
        group: 'H',
        name: 'H3 Xuất character.glb + profile.json & nhập lại',
        status: ok ? 'PASS' : 'FAIL',
        measured: `bones=${reimported.data?.boneNames.length ?? 0}, sockets=${reimported.data?.socketNames.length ?? 0}, bboxDelta=${bboxDeltaPct.toFixed(3)}%`,
        limit: '20 xương, đủ sockets, bbox <= 0.5%',
        ms: Number((performance.now() - t0).toFixed(2)),
        targetStage: 'S8',
      });
      disposeObject3DTree(reimported.data!.group);
    } catch (err) {
      results.push({
        id: 'H3_s8_export_reimport',
        group: 'H',
        name: 'H3 Xuất character.glb + profile.json & nhập lại',
        status: 'FAIL',
        measured: err instanceof Error ? err.message : 'Lỗi GLTFExporter',
        limit: 'Export & re-import thành công',
        ms: Number((performance.now() - t0).toFixed(2)),
        targetStage: 'S8',
      });
    }
  }

  // H4: Tab unlock gate & Animation clip evaluation (non-T-pose)
  {
    const t0 = performance.now();
    const rawProject = createInitialProjectState({
      characterName: 'RawTest',
      boneNames: [],
      socketDefs: [],
      threeClips: [],
    });
    const rawGates = getStepGates(rawProject);

    const boneNames = built.skeleton.bones.map((b) => b.name);
    const readyProject = createInitialProjectState({
      characterName: 'H4_Ready',
      boneNames,
      socketDefs: [],
      threeClips: built.clips,
    });
    readyProject.character.status = 'ready';
    readyProject.character.rig = {
      boneCount: 20,
      boneMapHash: computeBoneMapHash(boneNames),
      template: 'humanoid',
    };
    readyProject.character.rigGrade = doc.grade;
    readyProject.clips = built.clips.map((c) =>
      threeClipToAnimClip(c, readyProject.character.id, readyProject.character.rig!.boneMapHash, 'imported')
    );
    const unlockedGates = getStepGates(readyProject);

    const mixer = new THREE.AnimationMixer(built.rootGroup);
    const slashClip = built.clips.find((c) => /slash/i.test(c.name)) ?? built.clips[0];
    const bindQuat = built.skeleton.bones.find((b) => b.name === 'upper_arm_r')!.quaternion.clone();
    const action = mixer.clipAction(slashClip);
    action.play();
    mixer.update(0.2);
    const posedQuat = built.skeleton.bones.find((b) => b.name === 'upper_arm_r')!.quaternion.clone();
    const rotDeg = THREE.MathUtils.radToDeg(bindQuat.angleTo(posedQuat));
    mixer.stopAllAction();

    const ok =
      !rawGates.animation.unlocked &&
      unlockedGates.animation.unlocked &&
      rotDeg > 5 &&
      Number.isFinite(rotDeg);
    results.push({
      id: 'H4_gates_and_clip_eval',
      group: 'H',
      name: 'H4 Cổng khoá Animation khi thô -> mở & phát clip khác T-pose',
      status: ok ? 'PASS' : 'FAIL',
      measured: `rawLocked=${!rawGates.animation.unlocked}, unlocked=${unlockedGates.animation.unlocked}, armRot=${rotDeg.toFixed(1)}°`,
      limit: 'Khoá khi thô, mở khi hợp lệ, rot > 5°',
      ms: Number((performance.now() - t0).toFixed(2)),
      targetStage: 'S7',
    });
  }

  // H5: AI Pose bone role map + solve "vẫy tay phải"
  {
    const t0 = performance.now();
    const roleRes = resolveHumanBoneRoleMap(built.skeleton);
    const bindPose: PoseSnapshotMap = {};
    for (const b of built.skeleton.bones) {
      bindPose[b.name] = {
        q: [b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w],
        p: [b.position.x, b.position.y, b.position.z],
      };
    }
    const solved = solvePoseScriptToAuthoredClip({
      script: SAMPLE_POSE_SCRIPTS.wave,
      skeleton: built.skeleton,
      roleMap: roleRes.map,
      bindPose,
    });
    const waveClip = buildThreeAnimationClip(solved.clip);
    const ok = roleRes.valid && roleRes.missingRoles.length === 0 && waveClip.tracks.length >= 10;
    results.push({
      id: 'H5_ai_pose_wave_right',
      group: 'H',
      name: 'H5 AI Pose ánh xạ đủ vai trò xương & giải "vẫy tay phải"',
      status: ok ? 'PASS' : 'FAIL',
      measured: `validRoles=${roleRes.valid}, missing=${roleRes.missingRoles.length}, tracks=${waveClip.tracks.length}`,
      limit: 'validRoles=true, missing=0, tracks>=10',
      ms: Number((performance.now() - t0).toFixed(2)),
      targetStage: 'S5',
    });
  }

  disposeObject3DTree(built.rootGroup);
  disposeObject3DTree(chibiSword.group);

  return results;
}
