import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { autoWeightSkinGroup } from './AutoRigWorkflow';
import { RigEditorController } from './RigEditorController';
import { buildDefaultGroupsFromSkeleton, suggestExtraRigGroups, validateRig } from './RigGroups';
import {
  buildProjectPackageV2,
  createInitialProjectState,
  migrateProjectRigGroups,
  validateAndImportProjectPackageV2,
} from '../store/projectStore';

function makeTransformControls() {
  const controls: any = new THREE.EventDispatcher();
  controls.object = null;
  controls.dragging = false;
  controls.mode = 'translate';
  controls.getMode = () => controls.mode;
  controls.setMode = (mode: 'translate' | 'rotate' | 'scale') => { controls.mode = mode; };
  controls.setSpace = () => {};
  controls.attach = (object: THREE.Object3D) => { controls.object = object; };
  controls.detach = () => { controls.object = null; };
  return controls as TransformControls & {
    object: THREE.Object3D | null;
    dragging: boolean;
    mode: 'translate' | 'rotate' | 'scale';
  };
}

function makeEditorModel(withChibiExtras = false) {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 50);
  camera.position.set(0, 1, 4);
  const canvas = {
    addEventListener() {},
    removeEventListener() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 400 }),
  } as unknown as HTMLCanvasElement;

  const group = new THREE.Group();
  group.name = 'Group_Test_Hero';
  const mat = new THREE.MeshStandardMaterial({ color: 0x3b82f6 });
  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.52, 0.24, 2, 4, 2), mat);
  torso.name = 'Torso';
  torso.position.set(0, 0.68, 0);
  const head = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.32, 0.32), mat);
  head.name = 'Head';
  head.position.set(0, 1.15, 0);
  const cape = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.68, 3, 10), mat);
  cape.name = 'Hero_Cape';
  cape.position.set(0, 0.54, -0.18);
  group.add(torso, head, cape);
  group.updateMatrixWorld(true);

  const { skeleton } = autoWeightSkinGroup(group, 'human', {
    templateId: withChibiExtras ? 'chibi-extras' : 'humanoid',
    extras: withChibiExtras ? { cape: true, tail: true, ears: true } : undefined,
  });
  const helper = new THREE.SkeletonHelper(group);
  scene.add(group, helper);

  const editor = new RigEditorController(
    scene,
    camera,
    canvas,
    {} as OrbitControls,
    makeTransformControls(),
    { onSelectBone: () => {}, onStructureChanged: () => {} },
    () => false,
    () => {}
  );
  editor.setRig(group, skeleton, helper, []);
  return { group, skeleton, editor };
}

function serializeRigState(skeleton: THREE.Skeleton, editor: RigEditorController) {
  return JSON.stringify({
    bones: skeleton.bones.map((b) => ({
      name: b.name,
      parent: (b.parent as THREE.Bone | null)?.isBone ? b.parent!.name : null,
      pos: b.position.toArray().map((n) => Number(n.toFixed(6))),
    })),
    groups: editor.getGroups(),
  });
}

describe('RigGroups & RigEditorController integration (D2)', () => {
  it('auto-creates groups from chibi-extras chains (cape, tail, ears)', () => {
    const { skeleton, editor } = makeEditorModel(true);
    const groups = editor.getGroups();
    const names = groups.map((g) => g.name);
    expect(names).toContain('Áo choàng');
    expect(names).toContain('Đuôi');
    expect(names).toContain('Tai trái');
    expect(names).toContain('Tai phải');

    const capeGroup = groups.find((g) => g.name === 'Áo choàng')!;
    expect(capeGroup.boneIds).toEqual(['cape_01', 'cape_02', 'cape_03']);
    expect(capeGroup.anchorBoneId).toBe('chest');
    expect(capeGroup.aliases).toEqual(expect.arrayContaining(['ao choang', 'cape', 'cloak']));
    expect(validateRig(skeleton.bones, groups).valid).toBe(true);

    // buildDefaultGroupsFromSkeleton returns identical valid groups
    expect(buildDefaultGroupsFromSkeleton(skeleton).length).toBe(groups.length);
    editor.dispose();
  });

  it('supports create from chain, edit, delete, bone rename propagation, member delete/dissolve, and exact undo/redo hash', () => {
    const { skeleton, editor } = makeEditorModel(false);
    expect(editor.getGroups()).toEqual([]);

    // Build custom 4-bone chain manually
    editor.addBone('scarf_01', 'chest');
    editor.addBone('scarf_02', 'scarf_01');
    editor.addBone('scarf_03', 'scarf_02');
    editor.addBone('scarf_04', 'scarf_03');
    editor.reskinBoneRegion('scarf_01');

    // Suggest groups detects >=3 non-humanoid chain
    const suggestions = suggestExtraRigGroups(skeleton, editor.getGroups());
    expect(suggestions.length).toBe(1);
    expect(suggestions[0].boneIds).toEqual(['scarf_01', 'scarf_02', 'scarf_03', 'scarf_04']);

    const grp = editor.createGroupFromChain('scarf_01', {
      name: 'Khăn choàng',
      aliases: ['scarf', 'khan'],
    });
    expect(grp.boneIds).toEqual(['scarf_01', 'scarf_02', 'scarf_03', 'scarf_04']);
    expect(grp.anchorBoneId).toBe('chest');

    // Rename group & update physics
    const updated = editor.updateGroup(grp.id, {
      name: 'Khăn lụa',
      aliases: ['silk scarf', 'khan lua'],
      physics: { stiffness: 0.25, damping: 0.4, gravity: 0.8, drag: 0.3, coupling: 0.2, collide: true },
    });
    expect(updated.name).toBe('Khăn lụa');

    // Rename member bone propagates cleanly into group
    editor.renameBone('scarf_02', 'scarf_mid');
    expect(editor.getGroups()[0].boneIds).toEqual(['scarf_01', 'scarf_mid', 'scarf_03', 'scarf_04']);

    // Snapshot before dissolve to verify exact undo/redo state hash
    const hashBeforeDissolve = serializeRigState(skeleton, editor);
    editor.dissolveBone('scarf_mid');
    const hashAfterDissolve = serializeRigState(skeleton, editor);
    expect(editor.getGroups()[0].boneIds).toEqual(['scarf_01', 'scarf_03', 'scarf_04']);
    expect(editor.validateCurrentRig().valid).toBe(true);

    // Delete tip member updates group cleanly
    editor.deleteBone('scarf_04');
    expect(editor.getGroups()[0].boneIds).toEqual(['scarf_01', 'scarf_03']);
    expect(editor.validateCurrentRig().valid).toBe(true);

    // Undo twice -> exact match to hashBeforeDissolve
    editor.undo();
    editor.undo();
    expect(serializeRigState(skeleton, editor)).toBe(hashBeforeDissolve);

    // Redo -> exact match to hashAfterDissolve
    editor.redo();
    expect(serializeRigState(skeleton, editor)).toBe(hashAfterDissolve);

    // Delete group
    editor.deleteGroup(grp.id);
    expect(editor.getGroups()).toEqual([]);
    editor.undo();
    expect(editor.getGroups().length).toBe(1);
    editor.dispose();
  });

  it('rejects invalid groups via validateRig and RigEditorController mutators', () => {
    const { editor } = makeEditorModel(true);

    // Anchor inside members
    expect(() =>
      editor.createGroup({
        name: 'BadAnchor',
        aliases: ['bad'],
        kind: 'chain',
        side: 'center',
        boneIds: ['cape_02', 'cape_03'],
        anchorBoneId: 'cape_02',
      })
    ).toThrow();

    // Duplicate name (case-insensitive)
    expect(() =>
      editor.createGroup({
        name: 'áo choàng',
        aliases: ['dup'],
        kind: 'chain',
        side: 'center',
        boneIds: ['cape_01', 'cape_02'],
        anchorBoneId: 'chest',
      })
    ).toThrow();

    // Bone in two physics groups at once
    expect(() =>
      editor.createGroup({
        name: 'Conflict Physics',
        aliases: ['conflict'],
        kind: 'chain',
        side: 'center',
        boneIds: ['cape_02', 'cape_03'],
        anchorBoneId: 'cape_01',
        physics: { stiffness: 0.4, damping: 0.4, gravity: 0.5, drag: 0.2, coupling: 0.2, collide: true },
      })
    ).toThrow();

    // Non-existent member bone
    expect(() =>
      editor.createGroup({
        name: 'MissingBone',
        aliases: ['missing'],
        kind: 'chain',
        side: 'center',
        boneIds: ['ghost_bone_01'],
        anchorBoneId: 'chest',
      })
    ).toThrow();

    // Disconnected parent->child chain
    expect(() =>
      editor.createGroup({
        name: 'BrokenChain',
        aliases: ['broken'],
        kind: 'chain',
        side: 'center',
        boneIds: ['cape_01', 'cape_03'],
        anchorBoneId: 'chest',
      })
    ).toThrow();

    editor.dispose();
  });

  it('persists groups in project v2 save/load and migrates legacy projects missing rig.groups to []', () => {
    const { skeleton, editor } = makeEditorModel(true);
    const groups = editor.getGroups();
    const state = createInitialProjectState({
      characterName: 'CapeHero',
      boneNames: skeleton.bones.map((b) => b.name),
      socketDefs: [],
      threeClips: [],
      rigGroups: groups,
    });

    const pkg = buildProjectPackageV2(state);
    expect(pkg.character.rig?.groups?.length).toBe(groups.length);

    const reimported = validateAndImportProjectPackageV2(JSON.parse(JSON.stringify(pkg)));
    expect(reimported.valid).toBe(true);
    expect(reimported.pkg?.character.rig?.groups).toEqual(groups);

    // Simulate old v2 package without character.rig.groups
    const legacyRaw = JSON.parse(JSON.stringify(pkg));
    delete legacyRaw.character.rig.groups;
    const legacyImported = validateAndImportProjectPackageV2(legacyRaw);
    expect(legacyImported.valid).toBe(true);
    expect(legacyImported.pkg?.character.rig?.groups).toEqual([]);

    const migratedState = migrateProjectRigGroups({
      ...state,
      character: {
        ...state.character,
        rig: { boneCount: 18, boneMapHash: 'abc', template: 'humanoid' },
      },
    });
    expect(migratedState.character.rig?.groups).toEqual([]);
    editor.dispose();
  });

  it('validates all D3 multi-lane cape, tail, twin-hair, wing, and ambiguous fixtures with ground truth', async () => {
    const {
      makeCapeRig,
      makeTailRig,
      makeTwinHairRig,
      makeWingRig,
      makeAmbiguousTailPonytailRig,
    } = await import('./testing/rigFixtures');

    const cape = makeCapeRig({ bones: 6, lanes: 3, anchor: 'chest' });
    expect(cape.groups[0].kind).toBe('lanes');
    expect(cape.groups[0].lanes?.length).toBe(3);
    expect(cape.groups[0].boneIds.length).toBe(18);
    expect(validateRig(cape.skeleton.bones, cape.groups).valid).toBe(true);
    expect(Object.keys(cape.groundTruth.boneLengths).length).toBe(18);
    Object.values(cape.groundTruth.boneLengths).forEach((len) => expect(len).toBeGreaterThan(0.05));

    const tail = makeTailRig(8);
    expect(tail.groups[0].boneIds.length).toBe(8);
    expect(validateRig(tail.skeleton.bones, tail.groups).valid).toBe(true);

    const hair = makeTwinHairRig(5);
    expect(hair.groups.length).toBe(2);
    expect(hair.groups.map((g) => g.side)).toEqual(['left', 'right']);
    expect(validateRig(hair.skeleton.bones, hair.groups).valid).toBe(true);

    const wings = makeWingRig(3);
    expect(wings.groups.length).toBe(2);
    expect(wings.groups.every((g) => g.boneIds.length === 3)).toBe(true);
    expect(validateRig(wings.skeleton.bones, wings.groups).valid).toBe(true);

    const amb = makeAmbiguousTailPonytailRig();
    expect(amb.groups.length).toBe(2);
    expect(amb.groups.map((g) => g.anchorBoneId)).toEqual(['hips', 'head']);
    expect(validateRig(amb.skeleton.bones, amb.groups).valid).toBe(true);
  });
});
