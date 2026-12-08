import { describe, expect, it } from 'vitest';
import { STARTER_SKILLS } from './starterSkills';
import { mergeSkillLibrary, parseSkillLibrary, serializeSkillLibrary } from './SkillLibraryIO';

describe('Animation Skill Library files', () => {
  const sample = {
    ...structuredClone(STARTER_SKILLS.find((skill) => skill.id === 'gesture.wave_right')!),
    id: 'custom.wave',
  };

  it('round-trips a versioned skills file', () => {
    const text = serializeSkillLibrary([sample]);
    expect(parseSkillLibrary(text)).toEqual({ skills: [sample], skippedCount: 0 });
  });

  it('merges imported skills and assigns a new id for a conflicting custom skill', () => {
    const existing = { ...structuredClone(sample), name: 'Wave in project' };
    const imported = { ...structuredClone(sample), name: 'Wave from file' };
    const merged = mergeSkillLibrary([existing], [imported]);

    expect(merged.addedCount).toBe(1);
    expect(merged.skippedCount).toBe(0);
    expect(merged.skills.map((skill) => skill.id)).toEqual(['custom.wave', 'custom.wave.imported']);
  });

  it('skips an identical imported skill instead of duplicating it', () => {
    const merged = mergeSkillLibrary([sample], [sample]);
    expect(merged.addedCount).toBe(0);
    expect(merged.skippedCount).toBe(1);
    expect(merged.skills).toEqual([sample]);
  });
});
