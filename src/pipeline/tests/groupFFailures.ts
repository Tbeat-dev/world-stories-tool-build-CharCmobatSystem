import * as THREE from 'three';
import { runS0SanitizeFromBuffer, sanitizeObject3D } from '../s0Sanitize';
import { disposeObject3DTree } from '../selftest/syntheticGenerator';
import type { PipelineTestCaseResult } from '../types';

export async function runGroupFFailureTests(): Promise<PipelineTestCaseResult[]> {
  const results: PipelineTestCaseResult[] = [];

  // F1: Corrupted GLB bytes
  {
    const t0 = performance.now();
    const junk = new Uint8Array([0x00, 0xff, 0x13, 0x37, 0xde, 0xad, 0xbe, 0xef, 0x99, 0x42]).buffer;
    const res = await runS0SanitizeFromBuffer(junk, 'corrupted.glb', { useWorker: false });
    const ok = !res.ok && res.errors.length > 0;
    results.push({
      id: 'F1_corrupted_glb',
      group: 'F',
      name: 'F1 File .glb bị hỏng bytes',
      status: ok ? 'PASS' : 'FAIL',
      measured: res.errors[0] ?? 'Không báo lỗi',
      limit: 'ok=false & báo lỗi tiếng Việt, không crash',
      ms: Number((performance.now() - t0).toFixed(2)),
      targetStage: 'S0',
    });
  }

  // F2: Zero triangles
  {
    const t0 = performance.now();
    const g = new THREE.Group();
    const emptyGeo = new THREE.BufferGeometry();
    emptyGeo.setAttribute('position', new THREE.Float32BufferAttribute([], 3));
    g.add(new THREE.Mesh(emptyGeo, new THREE.MeshBasicMaterial()));
    const res = await sanitizeObject3D(g, 'zero_tris', { inputHash: 'f2_zero', useWorker: false });
    const ok = !res.ok && res.errors.length > 0;
    results.push({
      id: 'F2_zero_triangles',
      group: 'F',
      name: 'F2 Mesh 0 tam giác',
      status: ok ? 'PASS' : 'FAIL',
      measured: res.errors[0] ?? 'Không báo lỗi',
      limit: 'ok=false & báo lỗi tiếng Việt',
      ms: Number((performance.now() - t0).toFixed(2)),
      targetStage: 'S0',
    });
    disposeObject3DTree(g);
  }

  // F3: NaN positions
  {
    const t0 = performance.now();
    const g = new THREE.Group();
    const geo = new THREE.BoxGeometry(1, 2, 1);
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    pos.setXYZ(0, Number.NaN, 1, 0);
    g.add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial()));
    const res = await sanitizeObject3D(g, 'nan_pos', { inputHash: 'f3_nan', useWorker: false });
    const ok = !res.ok && res.errors.some((e) => /NaN|Infinity/i.test(e));
    results.push({
      id: 'F3_nan_positions',
      group: 'F',
      name: 'F3 Toạ độ đỉnh chứa NaN',
      status: ok ? 'PASS' : 'FAIL',
      measured: res.errors[0] ?? 'Không phát hiện NaN',
      limit: 'Chặn sạch NaN, không treo',
      ms: Number((performance.now() - t0).toFixed(2)),
      targetStage: 'S0',
    });
    disposeObject3DTree(g);
  }

  // F4: > 1M triangles rejected quickly (< 2s)
  {
    const t0 = performance.now();
    const g = new THREE.Group();
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
    // Virtual 1,000,002 triangles index buffer (3,000,006 uint32 entries)
    geo.setIndex(new THREE.BufferAttribute(new Uint32Array(1_000_002 * 3), 1));
    g.add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial()));
    const res = await sanitizeObject3D(g, 'million_tris', { inputHash: 'f4_1m', useWorker: false });
    const ms = Number((performance.now() - t0).toFixed(2));
    const ok = !res.ok && ms <= 2000 && res.errors.some((e) => e.includes('1.000.000'));
    results.push({
      id: 'F4_over_1m_triangles',
      group: 'F',
      name: 'F4 Model > 1.000.000 tam giác (từ chối < 2s)',
      status: ok ? 'PASS' : 'FAIL',
      measured: `${ms}ms | ${res.errors[0] ?? 'Chấp nhận nhầm'}`,
      limit: 'ok=false & <= 2000ms',
      ms,
      targetStage: 'S0',
    });
    disposeObject3DTree(g);
  }

  // F5: Two separate characters in one file detected clearly
  {
    const t0 = performance.now();
    const g = new THREE.Group();
    const mat = new THREE.MeshBasicMaterial();
    const c1 = new THREE.Mesh(new THREE.CapsuleGeometry(0.22, 1.2, 4, 8), mat);
    c1.position.set(-1.2, 0.85, 0);
    const c2 = new THREE.Mesh(new THREE.CapsuleGeometry(0.22, 1.2, 4, 8), mat);
    c2.position.set(1.2, 0.85, 0);
    g.add(c1, c2);
    const res = await sanitizeObject3D(g, 'two_chars', { inputHash: 'f5_2chars', useWorker: false });
    const hasMultiWarn = res.warnings.some((w) => /tách rời|nhân vật/i.test(w));
    const ok = Boolean(res.ok && hasMultiWarn);
    results.push({
      id: 'F5_two_characters',
      group: 'F',
      name: 'F5 Phát hiện 2 nhân vật tách rời trong 1 file',
      status: ok ? 'PASS' : 'FAIL',
      measured: res.warnings.find((w) => /tách rời|nhân vật/i.test(w)) ?? 'Không cảnh báo',
      limit: 'Phát hiện và cảnh báo chọn 1 nhân vật',
      ms: Number((performance.now() - t0).toFixed(2)),
      targetStage: 'S0',
    });
    disposeObject3DTree(g);
  }

  // F6: Lines / Points only
  {
    const t0 = performance.now();
    const g = new THREE.Group();
    const lineGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 1.8, 0),
    ]);
    g.add(new THREE.Line(lineGeo, new THREE.LineBasicMaterial()));
    g.add(new THREE.Points(lineGeo, new THREE.PointsMaterial()));
    const res = await sanitizeObject3D(g, 'lines_points', { inputHash: 'f6_lines', useWorker: false });
    const ok = !res.ok && res.errors.some((e) => /Lines\/Points|đường thẳng/i.test(e));
    results.push({
      id: 'F6_lines_points_only',
      group: 'F',
      name: 'F6 Chỉ có Lines/Points (không có mặt tam giác)',
      status: ok ? 'PASS' : 'FAIL',
      measured: res.errors[0] ?? 'Không báo lỗi',
      limit: 'ok=false & báo lỗi tiếng Việt',
      ms: Number((performance.now() - t0).toFixed(2)),
      targetStage: 'S0',
    });
    lineGeo.dispose();
  }

  // F7: Flat 2D plane rejected cleanly
  {
    const t0 = performance.now();
    const g = new THREE.Group();
    g.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicMaterial()));
    const res = await sanitizeObject3D(g, 'flat_plane', { inputHash: 'f7_plane', useWorker: false });
    const ok = !res.ok && res.errors.some((e) => /mặt phẳng 2D/i.test(e));
    results.push({
      id: 'F7_flat_plane',
      group: 'F',
      name: 'F7 Mặt phẳng 2D (độ dày = 0)',
      status: ok ? 'PASS' : 'FAIL',
      measured: res.errors[0] ?? 'Không chặn mặt phẳng',
      limit: 'ok=false & báo mặt phẳng 2D',
      ms: Number((performance.now() - t0).toFixed(2)),
      targetStage: 'S0',
    });
    disposeObject3DTree(g);
  }

  // F8: Oversized texture (> 4096px) handled safely with warning
  {
    const t0 = performance.now();
    const g = new THREE.Group();
    const hugeTex = new THREE.Texture();
    hugeTex.userData.simulatedWidth = 8192;
    hugeTex.userData.simulatedHeight = 8192;
    const mat = new THREE.MeshStandardMaterial({ map: hugeTex });
    g.add(new THREE.Mesh(new THREE.BoxGeometry(0.6, 1.8, 0.4), mat));
    const res = await sanitizeObject3D(g, 'huge_tex', { inputHash: 'f8_huge_tex', useWorker: false });
    const ok = Boolean(res.ok && res.warnings.some((w) => w.includes('4096')));
    results.push({
      id: 'F8_huge_texture',
      group: 'F',
      name: 'F8 Texture quá lớn (> 4096px) cảnh báo an toàn',
      status: ok ? 'PASS' : 'FAIL',
      measured: res.warnings.find((w) => w.includes('4096')) ?? 'Không cảnh báo VRAM',
      limit: 'Cảnh báo VRAM, không crash',
      ms: Number((performance.now() - t0).toFixed(2)),
      targetStage: 'S0',
    });
    hugeTex.dispose();
    disposeObject3DTree(g);
  }

  return results;
}
