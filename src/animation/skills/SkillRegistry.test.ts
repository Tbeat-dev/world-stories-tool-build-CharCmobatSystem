import { describe, expect, it } from 'vitest';
import { SkillRegistry, normalizeSkillText } from './SkillRegistry';
import { STARTER_SKILLS } from './starterSkills';

describe('SkillRegistry', () => {
  it('loads the starter catalog with separate walk and run skills', () => {
    const registry = new SkillRegistry(STARTER_SKILLS);

    expect(STARTER_SKILLS).toHaveLength(25);
    expect(registry.findByAlias('ĐI BỘ')).toMatchObject({
      id: 'locomotion.walk',
      source: { type: 'poses' },
    });
    expect(registry.findByAlias('chạy')).toMatchObject({
      id: 'locomotion.run',
      source: { type: 'clip', clipId: 'Run' },
    });
    expect(registry.findById('idle.idle_breath')).toMatchObject({
      source: { type: 'clip', clipId: 'Idle' },
    });
    expect(registry.findByCategory('gesture').map((skill) => skill.id)).toContain(
      'gesture.wave_right'
    );
  });

  it('normalizes Vietnamese accents and punctuation for alias lookup', () => {
    expect(normalizeSkillText('Vẫy tay phải!')).toBe('vay tay phai');
    expect(normalizeSkillText('ĐI BỘ')).toBe('di bo');
    expect(new SkillRegistry(STARTER_SKILLS).findByAlias('di bo')).toMatchObject({
      id: 'locomotion.walk',
    });
    expect(new SkillRegistry(STARTER_SKILLS).findByAlias('vẫy-tay')).toMatchObject({
      id: 'gesture.wave_right',
    });
  });

  it('serializes and restores user skills while keeping built-ins protected', () => {
    const registry = new SkillRegistry(STARTER_SKILLS);
    const wave = registry.findById('gesture.wave_right')!;
    registry.registerUserSkill({ ...wave, id: 'custom.wave_greeting', name: 'My greeting' });

    const saved = registry.getProjectSkills();
    expect(saved).toHaveLength(1);
    expect(saved[0].id).toBe('custom.wave_greeting');

    const restored = new SkillRegistry(STARTER_SKILLS);
    expect(restored.loadProjectSkills(saved)).toEqual([]);
    expect(restored.findById('custom.wave_greeting')?.name).toBe('My greeting');

    const errors = restored.loadProjectSkills([
      wave,
      { ...wave, id: 'custom.invalid', source: { type: 'poses', keys: [] } },
    ]);
    expect(errors).toHaveLength(2);
    expect(restored.findById('gesture.wave_right')).toBeDefined();
    expect(restored.getProjectSkills()).toEqual([]);
  });

  it('does not discard existing custom skills when project data is malformed', () => {
    const registry = new SkillRegistry(STARTER_SKILLS);
    const wave = registry.findById('gesture.wave_right')!;
    registry.registerUserSkill({ ...wave, id: 'custom.wave_greeting' });

    expect(registry.loadProjectSkills({ skills: [] })).toEqual([
      'animationSkills phải là một mảng.',
    ]);
    expect(registry.findById('custom.wave_greeting')).toBeDefined();
  });

  it('rejects locomotion skills that declare root motion', () => {
    const registry = new SkillRegistry();
    expect(() =>
      registry.register({
        ...STARTER_SKILLS[0],
        id: 'custom.root_motion_walk',
        rootMotion: true,
      })
    ).toThrow('AnimSkill không hợp lệ');
  });
});

