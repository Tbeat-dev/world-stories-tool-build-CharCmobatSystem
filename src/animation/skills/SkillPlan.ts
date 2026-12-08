import type { AnimSkill } from './types';
import { normalizeSkillText, SkillRegistry } from './SkillRegistry';

export interface AnimSkillPlanItem {
  skill: string;
  start: number;
  duration: number;
}

export interface AnimSkillPlanTrack {
  layer: 'base' | 'overlay';
  items: AnimSkillPlanItem[];
}

export interface AnimSkillPlan {
  tracks: AnimSkillPlanTrack[];
  missing: string[];
  loop?: boolean;
}

export interface AnimSkillPlanValidation {
  valid: boolean;
  value: AnimSkillPlan | null;
  errors: string[];
  warnings: string[];
}

export const ANIM_SKILL_PLAN_JSON_SCHEMA = {
  type: 'object',
  properties: {
    tracks: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          layer: { type: 'string', enum: ['base', 'overlay'] },
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                skill: { type: 'string' },
                start: { type: 'number' },
                duration: { type: 'number' },
              },
              required: ['skill', 'start', 'duration'],
            },
          },
        },
        required: ['layer', 'items'],
      },
    },
    missing: { type: 'array', items: { type: 'string' } },
    loop: { type: 'boolean' },
  },
  required: ['tracks', 'missing'],
};

const MAX_PLAN_ITEMS = 80;
const MIN_ITEM_DURATION = 0.08;

/** Validates the plan and drops unsupported/overlapping items with an explicit warning. */
export function validateAnimSkillPlan(
  raw: unknown,
  registry: SkillRegistry,
  maxLengthSec = 4
): AnimSkillPlanValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!isRecord(raw)) {
    return { valid: false, value: null, errors: ['SkillPlan phải là một đối tượng JSON.'], warnings };
  }
  if (!Array.isArray(raw.tracks)) errors.push('SkillPlan.tracks phải là một mảng.');
  if (!Array.isArray(raw.missing)) errors.push('SkillPlan.missing phải là một mảng.');
  if (raw.loop !== undefined && typeof raw.loop !== 'boolean') errors.push('SkillPlan.loop phải là boolean.');
  if (errors.length > 0) return { valid: false, value: null, errors, warnings };

  const maxAllowedSec = Math.max(MIN_ITEM_DURATION, Math.min(maxLengthSec, 600 / 30));
  const missing = cleanMissing(raw.missing as unknown[]);
  const byLayer: Record<'base' | 'overlay', AnimSkillPlanItem[]> = { base: [], overlay: [] };
  let itemCount = 0;

  for (const [trackIndex, trackValue] of (raw.tracks as unknown[]).entries()) {
    if (!isRecord(trackValue) || (trackValue.layer !== 'base' && trackValue.layer !== 'overlay')) {
      errors.push(`Track #${trackIndex + 1}: layer phải là "base" hoặc "overlay".`);
      continue;
    }
    if (!Array.isArray(trackValue.items)) {
      errors.push(`Track #${trackIndex + 1}: items phải là một mảng.`);
      continue;
    }

    for (const [itemIndex, itemValue] of trackValue.items.entries()) {
      itemCount++;
      if (itemCount > MAX_PLAN_ITEMS) {
        warnings.push(`Đã bỏ các mục vượt quá giới hạn ${MAX_PLAN_ITEMS} skill.`);
        break;
      }
      if (!isRecord(itemValue) || typeof itemValue.skill !== 'string') {
        warnings.push(`Đã bỏ mục ${itemIndex + 1} của track #${trackIndex + 1} vì thiếu skill ID.`);
        continue;
      }

      const skillId = itemValue.skill.trim();
      const skill = registry.findById(skillId);
      if (!skill) {
        addUniqueMissing(missing, skillId);
        warnings.push(`Không có skill "${skillId}" trong catalog; đã chuyển sang danh sách thiếu.`);
        continue;
      }

      const start = itemValue.start;
      const duration = itemValue.duration;
      if (
        typeof start !== 'number' || !Number.isFinite(start) || start < 0 ||
        typeof duration !== 'number' || !Number.isFinite(duration) || duration < MIN_ITEM_DURATION
      ) {
        warnings.push(`Đã bỏ skill "${skill.name}" vì thời gian không hợp lệ.`);
        continue;
      }

      if (start >= maxAllowedSec) {
        warnings.push(`Đã bỏ skill "${skill.name}" vì bắt đầu sau giới hạn thời lượng.`);
        continue;
      }
      const boundedDuration = Math.min(duration, maxAllowedSec - start);
      if (boundedDuration < duration) {
        warnings.push(`Đã rút ngắn skill "${skill.name}" để vừa giới hạn ${maxAllowedSec.toFixed(2)} giây.`);
      }
      if (boundedDuration < MIN_ITEM_DURATION) continue;

      const candidate = {
        skill: skill.id,
        start: round3(start),
        duration: round3(boundedDuration),
      };
      const conflict = byLayer[trackValue.layer].find((existing) => {
        const existingSkill = registry.findById(existing.skill)!;
        return (
          existingSkill.bodyMask === skill.bodyMask &&
          overlaps(existing.start, existing.duration, candidate.start, candidate.duration)
        );
      });
      if (conflict) {
        warnings.push(`Đã bỏ skill "${skill.name}" vì chồng thời gian với cùng bodyMask trên layer ${trackValue.layer}.`);
        continue;
      }
      byLayer[trackValue.layer].push(candidate);
    }
  }

  if (errors.length > 0) return { valid: false, value: null, errors, warnings };
  const tracks: AnimSkillPlanTrack[] = (['base', 'overlay'] as const)
    .map((layer) => ({ layer, items: byLayer[layer].sort((a, b) => a.start - b.start) }))
    .filter((track) => track.items.length > 0);
  if (tracks.every((track) => track.layer !== 'base') && missing.length === 0) {
    errors.push('SkillPlan cần ít nhất một skill ở layer base hoặc một mục missing.');
    return { valid: false, value: null, errors, warnings };
  }

  return {
    valid: true,
    value: { tracks, missing, ...(typeof raw.loop === 'boolean' ? { loop: raw.loop } : {}) },
    errors: [],
    warnings,
  };
}

/** Deterministic offline planner. It uses the same aliases and skill IDs as the AI catalog. */
export function buildOfflineAnimSkillPlan(
  prompt: string,
  skills: readonly AnimSkill[],
  maxLengthSec = 4
): AnimSkillPlan {
  const normalizedPrompt = normalizeSkillText(prompt);
  const matches: Array<{ skill: AnimSkill; index: number; aliasLength: number }> = [];

  for (const skill of skills) {
    let bestIndex = -1;
    let bestLength = 0;
    for (const alias of skill.aliases) {
      const normalizedAlias = normalizeSkillText(alias);
      if (normalizedAlias.length < 2) continue;
      const index = normalizedPrompt.indexOf(normalizedAlias);
      if (index >= 0 && (bestIndex < 0 || index < bestIndex || (index === bestIndex && normalizedAlias.length > bestLength))) {
        bestIndex = index;
        bestLength = normalizedAlias.length;
      }
    }
    if (bestIndex >= 0) matches.push({ skill, index: bestIndex, aliasLength: bestLength });
  }

  matches.sort((a, b) => a.index - b.index || b.aliasLength - a.aliasLength);
  const baseItems: AnimSkillPlanItem[] = [];
  const overlayItems: AnimSkillPlanItem[] = [];
  let cursor = 0;
  const seen = new Set<string>();
  const maxAllowedSec = Math.max(MIN_ITEM_DURATION, Math.min(maxLengthSec, 600 / 30));

  for (const match of matches) {
    const { skill } = match;
    if (seen.has(skill.id)) continue;
    seen.add(skill.id);
    const isOverlay = skill.bodyMask === 'arm_r' || skill.bodyMask === 'arm_l' || skill.bodyMask === 'upper';
    const duration = Math.min(defaultDuration(skill), Math.max(0, maxAllowedSec - cursor));
    if (duration < MIN_ITEM_DURATION) continue;

    if (isOverlay) {
      overlayItems.push({ skill: skill.id, start: round3(cursor), duration: round3(duration) });
    } else {
      baseItems.push({ skill: skill.id, start: round3(cursor), duration: round3(duration) });
      cursor += duration;
    }
  }

  if (baseItems.length === 0 && overlayItems.length > 0) {
    const idle = skills.find((skill) => skill.id === 'idle.idle_breath');
    if (idle && maxAllowedSec >= MIN_ITEM_DURATION) {
      baseItems.push({ skill: idle.id, start: 0, duration: round3(Math.min(idle.duration, maxAllowedSec)) });
    }
  }

  const tracks: AnimSkillPlanTrack[] = [];
  if (baseItems.length > 0) tracks.push({ layer: 'base', items: baseItems });
  if (overlayItems.length > 0) tracks.push({ layer: 'overlay', items: overlayItems });

  const missing: string[] = [];
  const clauses = prompt
    .split(/\s*(?:rồi|sau đó|tiếp theo|,|->|\+)\s*/i)
    .map((clause) => clause.trim())
    .filter(Boolean);
  for (const clause of clauses) {
    const normalizedClause = normalizeSkillText(clause);
    const recognized = skills.some((skill) =>
      skill.aliases.some((alias) => {
        const normalizedAlias = normalizeSkillText(alias);
        return normalizedAlias.length >= 2 && normalizedClause.includes(normalizedAlias);
      })
    );
    if (!recognized) addUniqueMissing(missing, clause);
  }
  if (tracks.length === 0 && missing.length === 0) {
    missing.push(prompt.trim() || 'hành động được yêu cầu');
  }

  return {
    tracks,
    missing,
    loop: /\b(loop|repeat|lặp|lặp lại)\b/i.test(prompt),
  };
}

export function getMissingSkillLabel(value: string, registry: SkillRegistry): string {
  const known = registry.findById(value) ?? registry.findByAlias(value);
  return known?.name ?? value.replace(/[._-]+/g, ' ').trim();
}

function defaultDuration(skill: AnimSkill): number {
  if (skill.category === 'locomotion' && skill.loop) return Math.max(1.4, skill.duration);
  return skill.duration;
}

function cleanMissing(raw: unknown[]): string[] {
  const output: string[] = [];
  for (const item of raw.slice(0, 40)) {
    if (typeof item === 'string') addUniqueMissing(output, item);
  }
  return output;
}

function addUniqueMissing(list: string[], value: string): void {
  const cleaned = value.trim().slice(0, 100);
  if (cleaned && !list.some((existing) => normalizeSkillText(existing) === normalizeSkillText(cleaned))) {
    list.push(cleaned);
  }
}

function overlaps(aStart: number, aDuration: number, bStart: number, bDuration: number): boolean {
  return aStart < bStart + bDuration - 1e-4 && bStart < aStart + aDuration - 1e-4;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function round3(value: number): number {
  return Number(value.toFixed(3));
}

