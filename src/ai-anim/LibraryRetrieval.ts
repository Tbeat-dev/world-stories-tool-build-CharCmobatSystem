import * as THREE from 'three';
import { getMirroredClipName, normalizeClipName } from '../combat/combatMath';
import type { ValidationOutcome } from './AiRequestPipeline';
import { AI_HARD_LIMITS, type EditList, type EditListSegment, type LibraryClipMeta } from './types';

/**
 * Editable Vietnamese <-> English keyword/synonym table for deterministic library search.
 */
export const VI_EN_ANIM_SYNONYMS: Record<string, string[]> = {
  'đi bộ': ['walk', 'idle', 'run'],
  'đi': ['walk', 'run', 'step'],
  'chạy': ['run', 'sprint', 'jog'],
  'dừng': ['idle', 'stop', 'stand'],
  'đứng': ['idle', 'stand', 'guard', 'breathe'],
  'thở': ['idle', 'breathe'],
  'vẫy': ['wave', 'greet', 'hand', 'slash'],
  'chào': ['wave', 'bow', 'greet'],
  'chém': ['slash', 'cleave', 'cut', 'sword', 'attack'],
  'đánh': ['slash', 'attack', 'hit', 'cleave', 'punch'],
  'bổ': ['heavy', 'cleave', 'slam', 'overhead'],
  'trọng kích': ['heavy', 'cleave', 'slam'],
  'nhẹ': ['light', 'quick', 'slash'],
  'nặng': ['heavy', 'cleave', 'slam'],
  'lướt': ['dash', 'dodge', 'roll', 'step'],
  'né': ['dodge', 'dash', 'roll'],
  'nhảy': ['jump', 'leap', 'dash'],
  'đảo': ['mirror', 'reverse', 'left'],
  'trái': ['mirror', 'left'],
  'phải': ['right'],
};

const BUILTIN_CLIPS = new Set([
  'Idle',
  'Run',
  'Slash_Light_1',
  'Slash_Light_2',
  'Heavy_Cleave',
  'Dash_Step_RM',
]);

export function inferClipTags(clipName: string): string[] {
  const lower = clipName.toLowerCase();
  const tags = new Set<string>(lower.split(/[_\s-]+/).filter(Boolean));
  if (/idle|stand/i.test(lower)) tags.add('idle').add('stand').add('đứng');
  if (/run|walk|sprint/i.test(lower)) tags.add('run').add('walk').add('chạy').add('đi');
  if (/slash|cleave|attack|hit/i.test(lower)) tags.add('attack').add('slash').add('chém').add('đánh');
  if (/heavy|cleave/i.test(lower)) tags.add('heavy').add('nặng').add('bổ');
  if (/light/i.test(lower)) tags.add('light').add('nhẹ');
  if (/dash|dodge|roll|step/i.test(lower)) tags.add('dash').add('lướt').add('né');
  if (/wave|greet/i.test(lower)) tags.add('wave').add('vẫy');
  if (/mirror/i.test(lower)) tags.add('mirror').add('đảo');
  return Array.from(tags);
}

export function buildLibraryCatalog(
  clips: THREE.AnimationClip[],
  skeletonType = 'human',
  includeMirrorVariants = true
): LibraryClipMeta[] {
  const out: LibraryClipMeta[] = [];
  const seen = new Set<string>();

  for (const clip of clips) {
    const name = normalizeClipName(clip.name);
    if (seen.has(name)) continue;
    seen.add(name);
    const source_type = BUILTIN_CLIPS.has(name) ? 'default-library' : 'custom-import';
    out.push({
      name,
      duration: Number(Math.max(0.05, clip.duration).toFixed(3)),
      source_type,
      tags: inferClipTags(name),
      skeletonType,
    });

    if (includeMirrorVariants && !name.endsWith('_mirror')) {
      const mName = getMirroredClipName(name);
      if (!seen.has(mName)) {
        seen.add(mName);
        out.push({
          name: mName,
          duration: Number(Math.max(0.05, clip.duration).toFixed(3)),
          source_type,
          tags: [...inferClipTags(name), 'mirror', 'đảo'],
          skeletonType,
        });
      }
    }
  }
  return out;
}

export function extractSearchKeywords(prompt: string): string[] {
  const normalized = prompt.toLowerCase().trim();
  const tokens = new Set<string>();

  for (const [viPhrase, enList] of Object.entries(VI_EN_ANIM_SYNONYMS)) {
    if (normalized.includes(viPhrase)) {
      enList.forEach((t) => tokens.add(t));
    }
  }

  for (const word of normalized.split(/[\s,.;!?/]+/)) {
    if (word.length >= 2) tokens.add(word);
  }
  return Array.from(tokens);
}

/**
 * Deterministic local AnimationSearch returning top 40 candidate clips matching query keywords/tags.
 */
export function searchLibraryClips(
  prompt: string,
  catalog: LibraryClipMeta[],
  skeletonTypeFilter?: string,
  limit: number = AI_HARD_LIMITS.MAX_CATALOG_CLIPS
): LibraryClipMeta[] {
  const keywords = extractSearchKeywords(prompt);
  const filtered = skeletonTypeFilter
    ? catalog.filter((c) => !c.skeletonType || c.skeletonType === skeletonTypeFilter)
    : catalog;

  const scored = filtered.map((item, idx) => {
    let score = 0;
    const nameLow = item.name.toLowerCase();
    for (const kw of keywords) {
      if (nameLow === kw) score += 10;
      else if (nameLow.includes(kw)) score += 5;
      if (item.tags.some((t) => t === kw || t.includes(kw))) score += 3;
    }
    if (!keywords.includes('mirror') && item.name.endsWith('_mirror')) {
      score -= 1;
    }
    return { item, score, idx };
  });

  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  return scored.slice(0, Math.min(limit, AI_HARD_LIMITS.MAX_CATALOG_CLIPS)).map((s) => s.item);
}

export const EDIT_LIST_JSON_SCHEMA = {
  type: 'object',
  properties: {
    version: { type: 'integer' },
    name: { type: 'string' },
    loop: { type: 'boolean' },
    segments: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          clip: { type: 'string' },
          from: { type: 'number' },
          to: { type: 'number' },
          speed: { type: 'number' },
          blend: { type: 'number' },
        },
        required: ['clip', 'from', 'to', 'speed', 'blend'],
      },
    },
  },
  required: ['version', 'name', 'loop', 'segments'],
};

export function validateEditList(
  raw: unknown,
  candidates: LibraryClipMeta[],
  maxLengthSec = 10
): ValidationOutcome<EditList> {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object') {
    return { valid: false, value: null, errors: ['EditList phải là một đối tượng JSON.'] };
  }

  const obj = raw as Partial<EditList>;
  if (obj.version !== 1) errors.push('Trường version của EditList phải bằng 1.');
  if (!obj.name || typeof obj.name !== 'string') errors.push('Thiếu tên clip (name) hợp lệ.');
  if (!Array.isArray(obj.segments) || obj.segments.length === 0) {
    errors.push('Danh sách segments không được rỗng.');
  }
  if (errors.length > 0) return { valid: false, value: null, errors };

  const byName = new Map(candidates.map((c) => [c.name, c]));
  const cleanSegments: EditListSegment[] = [];
  let totalSec = 0;

  for (let i = 0; i < obj.segments!.length; i++) {
    const seg = obj.segments![i] as Partial<EditListSegment>;
    if (!seg || typeof seg.clip !== 'string' || !byName.has(seg.clip)) {
      errors.push(`Segment #${i + 1}: clip "${String(seg?.clip)}" không có trong danh sách thư viện.`);
      continue;
    }
    const meta = byName.get(seg.clip)!;
    const from = Number(seg.from);
    const to = Number(seg.to);
    const speed = Number(seg.speed ?? 1);
    const blend = Number(seg.blend ?? 0.15);

    if (![from, to, speed, blend].every((n) => Number.isFinite(n))) {
      errors.push(`Segment #${i + 1}: có giá trị không phải số (NaN/Infinity).`);
      continue;
    }
    if (from < -1e-4 || to > meta.duration + 1e-4 || from >= to) {
      errors.push(
        `Segment #${i + 1} (${seg.clip}): khoảng [from=${from}, to=${to}] phải thoả 0 <= from < to <= ${meta.duration}s.`
      );
      continue;
    }
    if (speed < 0.5 || speed > 2) {
      errors.push(`Segment #${i + 1}: speed (${speed}) phải nằm trong [0.5, 2.0].`);
      continue;
    }
    if (blend < 0 || blend > 0.5) {
      errors.push(`Segment #${i + 1}: blend (${blend}) phải nằm trong [0.0, 0.5] giây.`);
      continue;
    }

    const segDur = (to - from) / speed;
    const effectiveAdd = i === 0 ? segDur : Math.max(0.04, segDur - Math.min(blend, segDur * 0.5));
    totalSec += effectiveAdd;

    cleanSegments.push({
      clip: seg.clip,
      from: Math.max(0, from),
      to: Math.min(meta.duration, to),
      speed,
      blend,
    });
  }

  const maxAllowedSec = Math.min(maxLengthSec, AI_HARD_LIMITS.MAX_FRAMES / 30);
  if (totalSec > maxAllowedSec + 0.05) {
    errors.push(
      `Tổng thời lượng ghép (${totalSec.toFixed(2)}s) vượt quá giới hạn tối đa (${maxAllowedSec.toFixed(2)}s).`
    );
  }

  if (errors.length > 0) {
    return { valid: false, value: null, errors };
  }

  return {
    valid: true,
    value: {
      version: 1,
      name: normalizeClipName(obj.name!) || 'AI_Sequence',
      loop: Boolean(obj.loop),
      segments: cleanSegments,
    },
    errors: [],
  };
}

/**
 * Offline keyword fallback (no API key): splits Vietnamese clauses and picks best matching clips.
 */
export function buildKeywordFallbackEditList(
  prompt: string,
  candidates: LibraryClipMeta[],
  maxLengthSec = 4
): EditList {
  if (candidates.length === 0) {
    return { version: 1, name: 'AI_Offline_Empty', loop: true, segments: [] };
  }
  const clauses = prompt
    .split(/\s*(?:rồi|sau đó|tiếp theo|,|->|\+)\s*/i)
    .map((s) => s.trim())
    .filter(Boolean);

  const parts = clauses.length > 0 ? clauses : [prompt];
  const segments: EditListSegment[] = [];
  let accSec = 0;

  for (let i = 0; i < parts.length; i++) {
    const ranked = searchLibraryClips(parts[i], candidates, undefined, 5);
    const chosen = ranked[0] ?? candidates[0];
    const segDur = Math.min(chosen.duration, Math.max(0.3, maxLengthSec - accSec));
    if (segDur <= 0.1) break;
    segments.push({
      clip: chosen.name,
      from: 0,
      to: Number(segDur.toFixed(3)),
      speed: 1,
      blend: i === 0 ? 0 : Math.min(0.18, segDur * 0.3),
    });
    accSec += segDur;
  }

  return {
    version: 1,
    name: 'AI_Keyword_Seq',
    loop: /lặp|loop/i.test(prompt),
    segments,
  };
}
