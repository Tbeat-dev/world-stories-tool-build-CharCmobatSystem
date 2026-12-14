import { describe, expect, it } from 'vitest';
import { buildRigManifest, serializeRigManifestForPrompt } from './RigManifest';
import { normalizeViEnText, resolveRigPromptTargets } from './RigResolver';
import {
  makeAmbiguousTailPonytailRig,
  makeCapeRig,
  makeTailRig,
  makeTwinHairRig,
  makeWingRig,
} from '../rigging/testing/rigFixtures';
import type { RigGroup } from '../rigging/RigGroups';

describe('RigManifest & RigResolver (RA-1)', () => {
  const capeFixture = makeCapeRig({ bones: 6, lanes: 3, anchor: 'chest' });
  const tailFixture = makeTailRig(8);
  const hairFixture = makeTwinHairRig(5);
  const wingFixture = makeWingRig(3);
  const ambFixture = makeAmbiguousTailPonytailRig();

  const capeManifest = buildRigManifest(capeFixture.skeleton, capeFixture.groups, 'human');
  const tailManifest = buildRigManifest(tailFixture.skeleton, tailFixture.groups, 'human');
  const hairManifest = buildRigManifest(hairFixture.skeleton, hairFixture.groups, 'human');
  const wingManifest = buildRigManifest(wingFixture.skeleton, wingFixture.groups, 'human');
  const ambManifest = buildRigManifest(ambFixture.skeleton, ambFixture.groups, 'human');

  it('builds semantic RigManifest with bone lengths, rest directions, torso collider, and compact serialization', () => {
    expect(capeManifest.groups.length).toBe(1);
    expect(capeManifest.groups[0].lanes?.length).toBe(3);
    expect(Object.keys(capeManifest.groups[0].segmentLengths).length).toBe(18);
    expect(capeManifest.torsoCollider.radius).toBeGreaterThan(0.1);
    const json = serializeRigManifestForPrompt(capeManifest);
    expect(json).toContain('Áo choàng');
    expect(json).toContain('cape_l_01');
  });

  it('resolves >= 34 Vietnamese/English prompts across diacritics, typos, side selectors, custom aliases, and ambiguities', () => {
    const cases: Array<{
      label: string;
      prompt: string;
      manifest: ReturnType<typeof buildRigManifest>;
      expectedIds: string[];
      expectAmbiguous?: boolean;
      expectUnmatched?: string[];
      expectWind?: boolean;
    }> = [
      // Cape (VI diacritics, no diacritics, EN, typos)
      { label: '01 VI cape wind', prompt: 'Áo choàng bay trong gió mạnh', manifest: capeManifest, expectedIds: ['grp_cape'], expectWind: true },
      { label: '02 VI no-diacritics cape', prompt: 'lam ao choang phap phoi trong gio nhe', manifest: capeManifest, expectedIds: ['grp_cape'], expectWind: true },
      { label: '03 EN cape flutter', prompt: 'Make the cape flutter in strong wind', manifest: capeManifest, expectedIds: ['grp_cape'], expectWind: true },
      { label: '04 EN cloak', prompt: 'Billow the cloak behind the knight', manifest: capeManifest, expectedIds: ['grp_cape'], expectWind: true },
      { label: '05 EN mantle', prompt: 'Gentle breeze through the mantle', manifest: capeManifest, expectedIds: ['grp_cape'], expectWind: true },
      { label: '06 Typo ao chang', prompt: 'ao chang bay trong gio', manifest: capeManifest, expectedIds: ['grp_cape'], expectWind: true },
      { label: '07 Typo capee', prompt: 'capee waving in breeze', manifest: capeManifest, expectedIds: ['grp_cape'], expectWind: true },
      { label: '08 Unrelated prompt -> empty', prompt: 'vẫy tay phải chào thân thiện', manifest: capeManifest, expectedIds: [], expectUnmatched: [] },

      // Tail (8-bone)
      { label: '09 VI tail wag', prompt: 'Vẫy đuôi vui vẻ sang trái phải', manifest: tailManifest, expectedIds: ['grp_tail'] },
      { label: '10 VI no-diacritics duoi', prompt: 'lac duoi nhe trong gio', manifest: tailManifest, expectedIds: ['grp_tail'], expectWind: true },
      { label: '11 EN tail sway', prompt: 'Sway the tail smoothly', manifest: tailManifest, expectedIds: ['grp_tail'] },
      { label: '12 Typo tail', prompt: 'wag taill quickly', manifest: tailManifest, expectedIds: ['grp_tail'] },

      // Twin hair (left / right / both)
      { label: '13 VI left hair', prompt: 'Lọn tóc trái bay theo gió', manifest: hairManifest, expectedIds: ['grp_hair_l'], expectWind: true },
      { label: '14 VI no-diacritics right hair', prompt: 'toc ben phai bay nhe', manifest: hairManifest, expectedIds: ['grp_hair_r'], expectWind: true },
      { label: '15 EN left hair', prompt: 'Move left hair strand in the breeze', manifest: hairManifest, expectedIds: ['grp_hair_l'], expectWind: true },
      { label: '16 EN right hair', prompt: 'Animate right twintail', manifest: hairManifest, expectedIds: ['grp_hair_r'] },
      { label: '17 VI both hairs', prompt: 'Cả hai bên tóc phấp phới trong gió', manifest: hairManifest, expectedIds: ['grp_hair_l', 'grp_hair_r'], expectWind: true },
      { label: '18 EN generic hair -> both', prompt: 'Hair flowing in wind', manifest: hairManifest, expectedIds: ['grp_hair_l', 'grp_hair_r'], expectWind: true },
      { label: '19 Typo toc trai', prompt: 'toc traii bay trong gio', manifest: hairManifest, expectedIds: ['grp_hair_l'], expectWind: true },

      // Wings (left / right / both)
      { label: '20 VI left wing', prompt: 'Vỗ cánh trái mạnh mẽ', manifest: wingManifest, expectedIds: ['grp_wing_l'] },
      { label: '21 VI right wing', prompt: 'Cánh phải hạ xuống nhẹ nhàng', manifest: wingManifest, expectedIds: ['grp_wing_r'] },
      { label: '22 VI both wings', prompt: 'Đôi cánh vỗ nhịp nhàng trên không', manifest: wingManifest, expectedIds: ['grp_wing_l', 'grp_wing_r'] },
      { label: '23 EN wings flap', prompt: 'Flap both wings rapidly', manifest: wingManifest, expectedIds: ['grp_wing_l', 'grp_wing_r'] },
      { label: '24 EN left wing typo', prompt: 'Lift wing leftt up', manifest: wingManifest, expectedIds: ['grp_wing_l'] },

      // Ambiguous rig: tail + ponytail
      { label: '25 Ambiguous bare duoi', prompt: 'Lắc cái đuôi qua lại', manifest: ambManifest, expectedIds: ['grp_tail', 'grp_ponytail'], expectAmbiguous: true },
      { label: '26 Ambiguous bare tail', prompt: 'Sway the tail in wind', manifest: ambManifest, expectedIds: ['grp_tail', 'grp_ponytail'], expectAmbiguous: true },
      { label: '27 Disambiguated duoi toc', prompt: 'Đuôi tóc bay trong gió', manifest: ambManifest, expectedIds: ['grp_ponytail'], expectAmbiguous: false, expectWind: true },
      { label: '28 Disambiguated ponytail', prompt: 'Ponytail fluttering in wind', manifest: ambManifest, expectedIds: ['grp_ponytail'], expectAmbiguous: false, expectWind: true },
      { label: '29 Disambiguated toc duoi ngua', prompt: 'Tóc đuôi ngựa đung đưa nhẹ', manifest: ambManifest, expectedIds: ['grp_ponytail'], expectAmbiguous: false },
      { label: '30 Disambiguated ponytail typo', prompt: 'pnytail swinging softly', manifest: ambManifest, expectedIds: ['grp_ponytail'], expectAmbiguous: false },
      { label: '31 Disambiguated animal tail', prompt: 'Vẫy đuôi thú nhịp nhàng', manifest: ambManifest, expectedIds: ['grp_tail'], expectAmbiguous: false },

      // Missing accessory report
      { label: '32 Unmatched wing on cape rig', prompt: 'Vỗ cánh và bay áo choàng', manifest: capeManifest, expectedIds: ['grp_cape'], expectUnmatched: ['wing'], expectWind: true },
    ];

    expect(cases.length).toBeGreaterThanOrEqual(32);

    for (const tc of cases) {
      const res = resolveRigPromptTargets(tc.prompt, tc.manifest);
      const actualIds = res.targets.map((t) => t.groupId).sort();
      expect(actualIds, `Failed case [${tc.label}]`).toEqual([...tc.expectedIds].sort());
      if (tc.expectAmbiguous !== undefined) {
        expect(res.ambiguous.length > 0, `Ambiguity mismatch on [${tc.label}]`).toBe(tc.expectAmbiguous);
      }
      if (tc.expectUnmatched) {
        if (tc.expectUnmatched.length === 0) {
          expect(res.unmatchedTerms, `Unmatched mismatch on [${tc.label}]`).toEqual([]);
        } else {
          expect(res.unmatchedTerms, `Unmatched mismatch on [${tc.label}]`).toEqual(
            expect.arrayContaining(tc.expectUnmatched)
          );
        }
      }
      if (tc.expectWind !== undefined) {
        expect(res.motionIntent.hasWind, `Wind mismatch on [${tc.label}]`).toBe(tc.expectWind);
      }
    }

    // Custom alias cases (33 & 34)
    const customGroups: RigGroup[] = [
      {
        ...capeFixture.groups[0],
        id: 'grp_scarf_custom',
        name: 'Khăn quàng đỏ',
        aliases: ['khan do', 'red scarf', 'bang do ma thuat'],
      },
    ];
    const customManifest = buildRigManifest(capeFixture.skeleton, customGroups, 'human');
    const customRes1 = resolveRigPromptTargets('Làm băng đô ma thuật bay theo gió', customManifest);
    expect(customRes1.targets.map((t) => t.groupId)).toEqual(['grp_scarf_custom']);

    const customRes2 = resolveRigPromptTargets('Red scarf fluttering strongly', customManifest);
    expect(customRes2.targets.map((t) => t.groupId)).toEqual(['grp_scarf_custom']);
    expect(customRes2.motionIntent.windSpeed).toBeGreaterThan(4);
    expect(normalizeViEnText('Đuôi tóc đẹp')).toBe('duoi toc dep');
  });
});
