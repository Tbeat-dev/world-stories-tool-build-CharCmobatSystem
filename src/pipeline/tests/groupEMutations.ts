import * as THREE from 'three';
import { runS0SanitizeFromBuffer, sanitizeObject3D } from '../s0Sanitize';
import { runS1Normalize } from '../s1Normalize';
import { runS2Analyze } from '../s2Analyze';
import { runS3Capsule } from '../s3Capsule';
import { runS4Landmarks } from '../s4Landmarks';
import { runS5SkeletonFit } from '../s5SkeletonFit';
import { computeGeodesicSkinMath } from '../s6Math';
import { evaluateQualityDoctorMath } from '../s7Math';
import type { CleanMesh, PipelineTestCaseResult } from '../types';
import { createSeededRng } from './seededRng';

function buildMutatedGeometry(
  baseClean: CleanMesh,
  mutation:
    | 'holes_3pct'
    | 'noise_02pct'
    | 'decimate_50'
    | 'decimate_25'
    | 'subdivide_4x'
    | 'unindexed'
    | 'flip_neg_scale'
    | 'arms_bent_15'
    | 'floating_sphere'
    | 'nonuniform_scale_notex',
  rng: ReturnType<typeof createSeededRng>
): { group: THREE.Group; label: string } {
  const geo = baseClean.geometry.clone();
  const posAttr = geo.getAttribute('position') as THREE.BufferAttribute;
  const idxAttr = geo.getIndex();
  const h = (() => {
    geo.computeBoundingBox();
    return Math.max(1e-3, (geo.boundingBox?.max.y ?? 1) - (geo.boundingBox?.min.y ?? 0));
  })();

  const group = new THREE.Group();
  let mat: THREE.Material = new THREE.MeshStandardMaterial({ color: 0x94a3b8 });
  let finalGeo: THREE.BufferGeometry = geo;
  const scaleVec = new THREE.Vector3(1, 1, 1);

  if (mutation === 'holes_3pct' && idxAttr) {
    const src = idxAttr.array;
    const kept: number[] = [];
    for (let t = 0; t < src.length; t += 3) {
      if (rng.next() > 0.03) {
        kept.push(src[t], src[t + 1], src[t + 2]);
      }
    }
    finalGeo.setIndex(kept);
  } else if (mutation === 'noise_02pct') {
    const arr = posAttr.array as Float32Array;
    const amp = 0.002 * h;
    for (let i = 0; i < arr.length; i++) {
      arr[i] += rng.range(-amp, amp);
    }
    posAttr.needsUpdate = true;
  } else if ((mutation === 'decimate_50' || mutation === 'decimate_25') && idxAttr) {
    // Deterministic uniform triangle subsampling + vertex compaction so orphaned verts never linger
    const keepProb = mutation === 'decimate_50' ? 0.5 : 0.25;
    const src = idxAttr.array;
    const kept: number[] = [];
    for (let t = 0; t < src.length; t += 3) {
      if (rng.next() < keepProb) {
        kept.push(src[t], src[t + 1], src[t + 2]);
      }
    }
    if (kept.length >= 9) {
      const remap = new Map<number, number>();
      const compactIdx = new Uint32Array(kept.length);
      const srcPos = posAttr.array as Float32Array;
      const newPos: number[] = [];
      let nextV = 0;
      for (let i = 0; i < kept.length; i++) {
        const oldV = kept[i];
        let nv = remap.get(oldV);
        if (nv === undefined) {
          nv = nextV++;
          remap.set(oldV, nv);
          newPos.push(srcPos[oldV * 3], srcPos[oldV * 3 + 1], srcPos[oldV * 3 + 2]);
        }
        compactIdx[i] = nv;
      }
      const compactGeo = new THREE.BufferGeometry();
      compactGeo.setAttribute('position', new THREE.Float32BufferAttribute(newPos, 3));
      compactGeo.setIndex(new THREE.BufferAttribute(compactIdx, 1));
      compactGeo.computeVertexNormals();
      finalGeo.dispose();
      finalGeo = compactGeo;
    }
  } else if (mutation === 'subdivide_4x') {
    const nonIdx = finalGeo.index ? finalGeo.toNonIndexed() : finalGeo;
    const p = nonIdx.getAttribute('position').array as Float32Array;
    const triCount = Math.floor(p.length / 9);
    const out = new Float32Array(triCount * 4 * 9);
    let o = 0;
    for (let t = 0; t < triCount; t++) {
      const b = t * 9;
      const ax = p[b], ay = p[b + 1], az = p[b + 2];
      const bx = p[b + 3], by = p[b + 4], bz = p[b + 5];
      const cx = p[b + 6], cy = p[b + 7], cz = p[b + 8];
      const abx = (ax + bx) * 0.5, aby = (ay + by) * 0.5, abz = (az + bz) * 0.5;
      const bcx = (bx + cx) * 0.5, bcy = (by + cy) * 0.5, bcz = (bz + cz) * 0.5;
      const cax = (cx + ax) * 0.5, cay = (cy + ay) * 0.5, caz = (cz + az) * 0.5;
      const tris = [
        ax, ay, az, abx, aby, abz, cax, cay, caz,
        abx, aby, abz, bx, by, bz, bcx, bcy, bcz,
        cax, cay, caz, bcx, bcy, bcz, cx, cy, cz,
        abx, aby, abz, bcx, bcy, bcz, cax, cay, caz,
      ];
      out.set(tris, o);
      o += 36;
    }
    const subGeo = new THREE.BufferGeometry();
    subGeo.setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
    nonIdx.dispose();
    finalGeo = subGeo;
  } else if (mutation === 'unindexed') {
    finalGeo = finalGeo.toNonIndexed();
  } else if (mutation === 'flip_neg_scale') {
    scaleVec.set(-1, 1, 1);
  } else if (mutation === 'arms_bent_15') {
    // Slightly drop vertices outside central torso width downward by ~tan(15°) * |dx|
    const arr = posAttr.array as Float32Array;
    finalGeo.computeBoundingBox();
    const bb = finalGeo.boundingBox!;
    const cx = (bb.min.x + bb.max.x) * 0.5;
    const width = bb.max.x - bb.min.x;
    const sin15 = Math.sin((15 * Math.PI) / 180);
    for (let i = 0; i < arr.length; i += 3) {
      const dx = Math.abs(arr[i] - cx);
      if (dx > width * 0.16 && arr[i + 1] > bb.min.y + h * 0.55) {
        arr[i + 1] -= (dx - width * 0.16) * sin15;
      }
    }
    posAttr.needsUpdate = true;
  } else if (mutation === 'nonuniform_scale_notex') {
    scaleVec.set(1.2, 1, 1);
    mat = new THREE.MeshBasicMaterial({ color: 0x64748b });
  }

  const mesh = new THREE.Mesh(finalGeo, mat);
  mesh.scale.copy(scaleVec);
  group.add(mesh);

  if (mutation === 'floating_sphere') {
    finalGeo.computeBoundingBox();
    const bb = finalGeo.boundingBox!;
    const orb = new THREE.Mesh(
      new THREE.SphereGeometry(h * 0.045, 10, 8),
      mat
    );
    orb.name = 'Floating_Orb';
    orb.position.set(bb.min.x - h * 0.05, bb.min.y + h * 0.72, 0);
    group.add(orb);
  }

  const labelMap: Record<typeof mutation, string> = {
    holes_3pct: 'E1 Xoá 3% tam giác (lỗ hở)',
    noise_02pct: 'E2 Nhiễu đỉnh 0.2% chiều cao',
    decimate_50: 'E3 Giảm lưới còn 50% tam giác',
    decimate_25: 'E4 Giảm lưới còn 25% tam giác',
    subdivide_4x: 'E5 Subdivide x1 (gấp 4 tam giác)',
    unindexed: 'E6 Đỉnh unindexed (tách từng tam giác)',
    flip_neg_scale: 'E7 Scale âm (-1,1,1) / đảo normal',
    arms_bent_15: 'E8 Tay hơi rũ 15°',
    floating_sphere: 'E9 Cầu phụ kiện lơ lửng cạnh tay',
    nonuniform_scale_notex: 'E10 Scale méo 1:1.2 + bỏ texture',
  };

  return { group, label: labelMap[mutation] };
}

export async function runGroupEMutationTests(
  mauThoBuffer: ArrayBuffer | null | undefined,
  seed = 20261209
): Promise<PipelineTestCaseResult[]> {
  if (!mauThoBuffer || mauThoBuffer.byteLength === 0) {
    return [
      {
        id: 'E_mau_tho_missing',
        group: 'E',
        name: 'E1–E10 Đột biến trên mau_tho.glb',
        status: 'NOT RUN',
        measured: 'Chưa nạp mau_tho.glb',
        limit: 'Cần mau_tho.glb để chạy 10 phép đột biến',
        ms: 0,
        targetStage: 'S0',
        failureHint: 'Không có file mau_tho.glb — giữ NOT RUN trung thực.',
      },
    ];
  }

  const s0Base = await runS0SanitizeFromBuffer(mauThoBuffer, 'mau_tho_base.glb', { useWorker: false });
  if (!s0Base.ok || !s0Base.data) {
    return [
      {
        id: 'E_base_fail',
        group: 'E',
        name: 'E0 Đọc mau_tho gốc',
        status: 'FAIL',
        measured: s0Base.errors[0] ?? 'Lỗi',
        limit: 'S0 ok=true',
        ms: s0Base.ms,
        targetStage: 'S0',
      },
    ];
  }

  const rng = createSeededRng(seed);
  const mutations = [
    'holes_3pct',
    'noise_02pct',
    'decimate_50',
    'decimate_25',
    'subdivide_4x',
    'unindexed',
    'flip_neg_scale',
    'arms_bent_15',
    'floating_sphere',
    'nonuniform_scale_notex',
  ] as const;

  const results: PipelineTestCaseResult[] = [];
  for (const mut of mutations) {
    const t0 = performance.now();
    const { group, label } = buildMutatedGeometry(s0Base.data, mut, rng);
    try {
      const s0 = await sanitizeObject3D(group, `mut_${mut}`, {
        inputHash: `mut_${mut}_${seed}`,
        useWorker: false,
      });
      const s1 = await runS1Normalize(s0.data!, { targetHeightMeters: 1.8, userConfirmedOrientation: true }, { useWorker: false });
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
        options: { hardness: 3, smoothIterations: 3, voxelResolution: 40, timeBudgetMs: 9000 },
      });
      const doc = evaluateQualityDoctorMath({
        norm,
        capsule: s3.data!.capsule,
        landmarks: s4.data!,
        skeletonFit: s5.data!,
        skinResult: skin,
      });
      const ms = Number((performance.now() - t0).toFixed(2));
      const ok = doc.grade !== 'Fail' && ms <= 10_000;
      results.push({
        id: `E_${mut}`,
        group: 'E',
        name: label,
        status: ok ? 'PASS' : 'FAIL',
        measured: `Hạng=${doc.grade}, tris=${s0.data!.triCount}, ${ms}ms`,
        limit: 'Hạng >= C, <= 10000ms',
        ms,
        targetStage: ok ? undefined : 'S7',
        failureHint: ok ? undefined : doc.summaryMessage,
      });
    } catch (err) {
      results.push({
        id: `E_${mut}`,
        group: 'E',
        name: label,
        status: 'FAIL',
        measured: err instanceof Error ? err.message : 'Crash',
        limit: 'Hạng >= C, không crash',
        ms: Number((performance.now() - t0).toFixed(2)),
        targetStage: 'S0',
      });
    } finally {
      group.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose?.();
      });
    }
  }

  return results;
}
