import { SkillRegistry } from './SkillRegistry';
import { STARTER_SKILLS } from './starterSkills';
import type { AnimSkill } from './types';

const FILE_FORMAT = 'mesh2motion-animation-skills';

export interface SkillLibraryImport {
  skills: AnimSkill[];
  skippedCount: number;
}

export interface SkillLibraryMerge extends SkillLibraryImport {
  addedCount: number;
}

export function serializeSkillLibrary(skills: readonly AnimSkill[]): string {
  return JSON.stringify({
    format: FILE_FORMAT,
    version: 1,
    skills: skills.map((skill) => structuredClone(skill)),
  }, null, 2);
}

export function parseSkillLibrary(text: string): SkillLibraryImport {
  const parsed: unknown = JSON.parse(text);
  let rawSkills: unknown;
  if (Array.isArray(parsed)) {
    rawSkills = parsed;
  } else if (
    parsed && typeof parsed === 'object' && !Array.isArray(parsed) &&
    (parsed as { format?: unknown }).format === FILE_FORMAT &&
    (parsed as { version?: unknown }).version === 1
  ) {
    rawSkills = (parsed as { skills?: unknown }).skills;
  } else {
    throw new Error('Đây không phải file Animation Skill Library phiên bản 1.');
  }
  if (!Array.isArray(rawSkills)) {
    throw new Error('File thư viện phải chứa mảng skills.');
  }

  const registry = new SkillRegistry(STARTER_SKILLS);
  const errors = registry.loadProjectSkills(rawSkills);
  const skills = registry.getProjectSkills();
  if (skills.length === 0 && rawSkills.length > 0) {
    throw new Error(errors[0] ?? 'File không chứa skill hợp lệ.');
  }
  return { skills, skippedCount: errors.length };
}

/** Merges imported user skills without replacing built-ins or existing project IDs. */
export function mergeSkillLibrary(
  currentSkills: readonly AnimSkill[],
  importedSkills: readonly AnimSkill[],
  previouslySkipped = 0
): SkillLibraryMerge {
  const registry = new SkillRegistry(STARTER_SKILLS);
  const currentErrors = registry.loadProjectSkills(currentSkills);
  let skippedCount = previouslySkipped + currentErrors.length;
  let addedCount = 0;

  for (const original of importedSkills) {
    let skill = structuredClone(original);
    const collision = registry.findById(skill.id);
    if (collision) {
      if (JSON.stringify(collision) === JSON.stringify(skill)) {
        skippedCount++;
        continue;
      }
      const baseId = `${skill.id}.imported`;
      let nextId = baseId;
      let suffix = 2;
      while (registry.findById(nextId)) nextId = `${baseId}.${suffix++}`;
      skill.id = nextId;
    }

    try {
      registry.registerUserSkill(skill);
      addedCount++;
    } catch {
      skippedCount++;
    }
  }

  return { skills: registry.getProjectSkills(), addedCount, skippedCount };
}

