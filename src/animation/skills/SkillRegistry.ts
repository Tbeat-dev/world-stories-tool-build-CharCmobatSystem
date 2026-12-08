import type {
  AnimSkill,
  AnimSkillBodyMask,
  AnimSkillCategory,
  AnimSkillPoseKey,
} from './types';

const CATEGORIES = new Set<AnimSkillCategory>([
  'locomotion',
  'idle',
  'gesture',
  'combat',
  'reaction',
  'emote',
]);
const BODY_MASKS = new Set<AnimSkillBodyMask>(['full', 'upper', 'lower', 'arm_r', 'arm_l']);

export interface SkillRegistrationOptions {
  userDefined?: boolean;
}

export function normalizeSkillText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/đ/g, 'd')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function validateAnimSkill(value: unknown): value is AnimSkill {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const skill = value as Partial<AnimSkill>;
  if (
    typeof skill.id !== 'string' ||
    !/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(skill.id) ||
    typeof skill.name !== 'string' ||
    !skill.name.trim() ||
    !Array.isArray(skill.aliases) ||
    !skill.aliases.every((alias) => typeof alias === 'string' && alias.trim().length > 0) ||
    skill.aliases.length === 0 ||
    !CATEGORIES.has(skill.category as AnimSkillCategory) ||
    (skill.skeleton !== 'humanoid' && skill.skeleton !== 'custom') ||
    typeof skill.duration !== 'number' ||
    !Number.isFinite(skill.duration) ||
    skill.duration <= 0 ||
    typeof skill.loop !== 'boolean' ||
    !BODY_MASKS.has(skill.bodyMask as AnimSkillBodyMask) ||
    typeof skill.blendIn !== 'number' ||
    !Number.isFinite(skill.blendIn) ||
    skill.blendIn < 0 ||
    typeof skill.blendOut !== 'number' ||
    !Number.isFinite(skill.blendOut) ||
    skill.blendOut < 0 ||
    typeof skill.rootMotion !== 'boolean' ||
    !skill.source ||
    typeof skill.source !== 'object'
  ) {
    return false;
  }

  if (skill.category === 'locomotion' && skill.rootMotion) return false;
  if (skill.source.type === 'clip') {
    return typeof skill.source.clipId === 'string' && skill.source.clipId.trim().length > 0;
  }
  if (skill.source.type !== 'poses' || !Array.isArray(skill.source.keys) || skill.source.keys.length < 2) {
    return false;
  }
  let lastFrame = -1;
  const hasPoseData = skill.source.keys.some((key) =>
    key && typeof key === 'object' &&
    ['hips', 'spine', 'head', 'arm_l', 'arm_r', 'leg_l', 'leg_r'].some(
      (group) => (key as unknown as Record<string, unknown>)[group] !== undefined
    )
  );
  return hasPoseData && skill.source.keys.every((key) => {
    if (!isValidPoseKey(key) || key.frame <= lastFrame) return false;
    lastFrame = key.frame;
    return true;
  });
}

function isValidPoseKey(value: unknown): value is AnimSkillPoseKey {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const key = value as Record<string, unknown>;
  const frame = key.frame;
  if (typeof frame !== 'number' || !Number.isFinite(frame) || frame < 0) return false;

  for (const group of ['hips', 'spine', 'head', 'arm_l', 'arm_r', 'leg_l', 'leg_r']) {
    const poseGroup = key[group];
    if (poseGroup === undefined) continue;
    if (!poseGroup || typeof poseGroup !== 'object' || Array.isArray(poseGroup)) return false;
    if (!Object.values(poseGroup as Record<string, unknown>).every((field) =>
      typeof field === 'number'
        ? Number.isFinite(field)
        : Array.isArray(field) && field.every((component) => typeof component === 'number' && Number.isFinite(component))
    )) {
      return false;
    }
  }
  return true;
}

function cloneSkill(skill: AnimSkill): AnimSkill {
  return {
    ...skill,
    aliases: [...skill.aliases],
    source:
      skill.source.type === 'clip'
        ? { ...skill.source }
        : { type: 'poses', keys: skill.source.keys.map((key) => structuredClone(key)) },
  };
}

/** Stores built-in and project-owned skills without changing the animation runtime. */
export class SkillRegistry {
  private readonly skills = new Map<string, { skill: AnimSkill; userDefined: boolean }>();

  constructor(starterSkills: readonly AnimSkill[] = []) {
    for (const skill of starterSkills) this.register(skill);
  }

  register(skill: AnimSkill, options: SkillRegistrationOptions = {}): AnimSkill {
    if (!validateAnimSkill(skill)) throw new Error('AnimSkill không hợp lệ.');
    if (this.skills.has(skill.id)) throw new Error(`AnimSkill đã tồn tại: ${skill.id}`);
    const stored = cloneSkill(skill);
    this.skills.set(stored.id, { skill: stored, userDefined: options.userDefined === true });
    return cloneSkill(stored);
  }

  registerUserSkill(skill: AnimSkill): AnimSkill {
    return this.register(skill, { userDefined: true });
  }

  findById(id: string): AnimSkill | undefined {
    const entry = this.skills.get(id);
    return entry ? cloneSkill(entry.skill) : undefined;
  }

  findByAlias(alias: string): AnimSkill | undefined {
    const normalized = normalizeSkillText(alias);
    if (!normalized) return undefined;
    for (const { skill } of this.skills.values()) {
      if (skill.aliases.some((candidate) => normalizeSkillText(candidate) === normalized)) {
        return cloneSkill(skill);
      }
    }
    return undefined;
  }

  findByCategory(category: AnimSkillCategory): AnimSkill[] {
    return [...this.skills.values()]
      .filter(({ skill }) => skill.category === category)
      .map(({ skill }) => cloneSkill(skill));
  }

  getAll(): AnimSkill[] {
    return [...this.skills.values()].map(({ skill }) => cloneSkill(skill));
  }

  getUserSkills(): AnimSkill[] {
    return [...this.skills.values()]
      .filter(({ userDefined }) => userDefined)
      .map(({ skill }) => cloneSkill(skill));
  }

  /** Returns a project-file-safe copy containing only user-created skills. */
  getProjectSkills(): AnimSkill[] {
    return this.getUserSkills();
  }

  /** Replaces the project-owned skills; invalid and built-in-overriding entries are ignored. */
  loadProjectSkills(raw: unknown): string[] {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) return ['animationSkills phải là một mảng.'];

    for (const [id, entry] of this.skills) {
      if (entry.userDefined) this.skills.delete(id);
    }

    const errors: string[] = [];
    for (const item of raw) {
      if (!validateAnimSkill(item)) {
        errors.push('Bỏ qua một AnimSkill không hợp lệ.');
        continue;
      }
      if (this.skills.has(item.id)) {
        errors.push(`Bỏ qua AnimSkill trùng ID với skill có sẵn: ${item.id}.`);
        continue;
      }
      this.registerUserSkill(item);
    }
    return errors;
  }
}

