import type { RigGroupSide } from '../rigging/RigGroups';
import type { RigManifest, RigManifestGroup } from './RigManifest';

export interface ResolvedRigTarget {
  groupId: string;
  name: string;
  kind: RigManifestGroup['kind'];
  side: RigGroupSide;
  boneIds: string[];
  confidence: number;
  matchedBy: string;
}

export interface RigAmbiguityNotice {
  queryTerm: string;
  candidates: ResolvedRigTarget[];
  reason: string;
}

export interface SecondaryMotionIntent {
  hasWind: boolean;
  windSpeed: number;
  gustFreq: number;
  flutter: boolean;
  swing: boolean;
  flap: boolean;
  directionHint?: 'back' | 'left' | 'right' | 'up';
}

export interface RigResolutionResult {
  targets: ResolvedRigTarget[];
  ambiguous: RigAmbiguityNotice[];
  unmatchedTerms: string[];
  motionIntent: SecondaryMotionIntent;
}

interface ConceptRule {
  concept: string;
  phrases: string[];
  groupHints: string[];
  disambiguateOnBareTerm?: boolean;
}

const CONCEPT_RULES: ConceptRule[] = [
  {
    concept: 'ponytail',
    phrases: ['duoi toc', 'toc duoi ngua', 'ponytail', 'hair tail', 'cot toc'],
    groupHints: ['ponytail', 'duoi toc', 'toc'],
  },
  {
    concept: 'cape',
    phrases: ['ao choang', 'cape', 'cloak', 'mantle', 'tam choang', 'ao khoac'],
    groupHints: ['ao choang', 'cape', 'cloak', 'mantle'],
  },
  {
    concept: 'tail',
    phrases: ['duoi thu', 'animal tail', 'cai duoi', 'duoi', 'tail'],
    groupHints: ['duoi', 'tail'],
    disambiguateOnBareTerm: true,
  },
  {
    concept: 'hair',
    phrases: ['toc mai', 'bim toc', 'twintail', 'twin tail', 'hair', 'toc', 'braid', 'braids'],
    groupHints: ['toc', 'hair', 'ponytail', 'twintail', 'braid'],
  },
  {
    concept: 'wing',
    phrases: ['doi canh', 'canh chim', 'canh rong', 'wing', 'wings', 'canh'],
    groupHints: ['canh', 'wing'],
  },
  {
    concept: 'ear',
    phrases: ['doi tai', 'tai meo', 'tai tho', 'ear', 'ears', 'tai'],
    groupHints: ['tai', 'ear'],
  },
  {
    concept: 'scarf',
    phrases: ['khan choang', 'khan lua', 'scarf', 'ribbon', 'ruy bang', 'khan'],
    groupHints: ['khan', 'scarf', 'ribbon', 'ruy bang'],
  },
];

export function normalizeViEnText(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function damerauLevenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        dp[i][j] = Math.min(dp[i][j], dp[i - 2][j - 2] + cost);
      }
    }
  }
  return dp[m][n];
}

function fuzzyPhraseMatch(normalizedPrompt: string, tokens: string[], candidatePhrase: string): { score: number; matched: string } | null {
  const norm = normalizeViEnText(candidatePhrase);
  if (!norm) return null;

  if (normalizedPrompt === norm) {
    return { score: 1.0, matched: candidatePhrase };
  }
  const paddedPrompt = ` ${normalizedPrompt} `;
  const paddedNorm = ` ${norm} `;
  if (paddedPrompt.includes(paddedNorm)) {
    return { score: 0.94, matched: candidatePhrase };
  }

  const candTokens = norm.split(' ');
  if (candTokens.length === 1) {
    const target = candTokens[0];
    if (target.length < 3) return null;
    for (const tok of tokens) {
      if (tok === target) return { score: 0.9, matched: candidatePhrase };
      const dist = damerauLevenshtein(tok, target);
      if (target.length === 4) {
        if (dist === 1 && tok.length >= 5 && tok[0] === target[0]) {
          return { score: 0.72, matched: `${candidatePhrase} (~${tok})` };
        }
        continue;
      }
      const maxAllowed = target.length >= 7 ? 2 : target.length >= 5 ? 1 : 0;
      if (maxAllowed > 0 && dist <= maxAllowed && (dist === 1 || tok[0] === target[0] || Math.abs(tok.length - target.length) <= 1)) {
        return { score: 0.78 - dist * 0.08, matched: `${candidatePhrase} (~${tok})` };
      }
    }
  } else {
    // Multi-word fuzzy match: allow up to 1 typo across tokens of >=4 chars
    let totalMatched = 0;
    let totalWeight = 0;
    for (const ct of candTokens) {
      let best = 0;
      for (const pt of tokens) {
        if (pt === ct) {
          best = 1;
          break;
        }
        const dist = damerauLevenshtein(pt, ct);
        const maxAllowed = ct.length >= 6 ? 2 : ct.length >= 4 ? 1 : 0;
        if (maxAllowed > 0 && dist <= maxAllowed) {
          best = Math.max(best, 0.78 - dist * 0.1);
        }
      }
      totalMatched += best;
      totalWeight += 1;
    }
    const ratio = totalMatched / Math.max(1, totalWeight);
    if (ratio >= 0.80) {
      return { score: Math.min(0.92, 0.86 * ratio + 0.05), matched: candidatePhrase };
    }
  }
  return null;
}

function detectSideFilter(normPrompt: string, tokens: string[]): 'left' | 'right' | 'both' | null {
  const hasBoth =
    /\b(ca hai|hai ben|2 ben|both|twin|double|doi)\b/.test(normPrompt);
  const hasLeft =
    /\b(trai|ben trai|left)\b/.test(normPrompt) ||
    tokens.some((t) => t.length >= 4 && (damerauLevenshtein(t, 'trai') <= 1 || damerauLevenshtein(t, 'left') <= 1));
  const hasRight =
    /\b(phai|ben phai|right)\b/.test(normPrompt) ||
    tokens.some((t) => t.length >= 4 && (damerauLevenshtein(t, 'phai') <= 1 || damerauLevenshtein(t, 'right') <= 1));

  if (hasBoth || (hasLeft && hasRight)) return 'both';
  if (hasLeft) return 'left';
  if (hasRight) return 'right';
  return null;
}

function stripDetectedSpans(normPrompt: string, phrases: string[]): string {
  let remaining = ` ${normPrompt} `;
  for (const p of phrases) {
    const n = normalizeViEnText(p);
    if (n) remaining = remaining.replace(` ${n} `, ' ');
  }
  return remaining.trim();
}

export function extractSecondaryMotionIntent(prompt: string): SecondaryMotionIntent {
  const norm = normalizeViEnText(prompt);
  const hasWind = /\b(gio|bay|phap phoi|wind\w*|breez\w*|flutter\w*|billow\w*|blow\w*|gust\w*|wav(?:e|ing|es))\b/.test(norm);
  const strongWind = /\b(bao|manh|giat|strong\w*|storm\w*|fast\w*|rapid\w*|fierce\w*|heavy|toc do)\b/.test(norm);
  const gentleWind = /\b(nhe|nho|nhung|gentl\w*|soft\w*|light\w*|breez\w*)\b/.test(norm);
  const flap = /\b(vo|dap|flap\w*|wingbeat\w*|vo canh)\b/.test(norm);
  const swing = /\b(lac|vay|dua|swing\w*|sway\w*|wag\w*)\b/.test(norm);
  const flutter = /\b(phap phoi|rung|flutter\w*|rippl\w*)\b/.test(norm) || hasWind;

  let windSpeed = 0;
  if (hasWind) {
    windSpeed = strongWind ? 5.2 : gentleWind ? 1.8 : 3.2;
  } else if (swing || flap) {
    windSpeed = strongWind ? 2.8 : 1.4;
  }

  const gustFreq = strongWind ? 1.9 : gentleWind ? 0.85 : 1.3;
  let directionHint: SecondaryMotionIntent['directionHint'];
  if (/\b(trai|left|sang trai)\b/.test(norm)) directionHint = 'left';
  else if (/\b(phai|right|sang phai)\b/.test(norm)) directionHint = 'right';
  else if (/\b(len|tren|up|tung)\b/.test(norm)) directionHint = 'up';
  else if (hasWind || /\b(sau|back|behind)\b/.test(norm)) directionHint = 'back';

  return {
    hasWind,
    windSpeed,
    gustFreq,
    flutter,
    swing,
    flap,
    directionHint,
  };
}

function scoreGroupForTerm(group: RigManifestGroup, hints: string[]): number {
  const groupText = normalizeViEnText([group.name, ...group.aliases, ...(group.tags ?? []), ...group.boneIds].join(' '));
  let best = 0;
  for (const h of hints) {
    const hn = normalizeViEnText(h);
    if (normalizeViEnText(group.name) === hn) best = Math.max(best, 1.0);
    else if (group.aliases.some((a) => normalizeViEnText(a) === hn)) best = Math.max(best, 0.95);
    else if (` ${groupText} `.includes(` ${hn} `)) best = Math.max(best, 0.85);
  }
  return best;
}

export function resolveRigPromptTargets(
  prompt: string,
  manifest: RigManifest
): RigResolutionResult {
  const norm = normalizeViEnText(prompt);
  const tokens = norm ? norm.split(' ') : [];
  const sideFilter = detectSideFilter(norm, tokens);
  const motionIntent = extractSecondaryMotionIntent(prompt);

  if (!norm || manifest.groups.length === 0) {
    const unmatched = !norm
      ? []
      : CONCEPT_RULES.filter((r) => r.phrases.some((p) => fuzzyPhraseMatch(norm, tokens, p))).map((r) => r.concept);
    return {
      targets: [],
      ambiguous: [],
      unmatchedTerms: unmatched,
      motionIntent,
    };
  }

  const targetMap = new Map<string, ResolvedRigTarget>();
  const ambiguous: RigAmbiguityNotice[] = [];
  const unmatchedTerms: string[] = [];

  // 1. Direct group name & custom alias matching first
  for (const group of manifest.groups) {
    const candidatesToTest = [group.name, ...group.aliases];
    let bestScore = 0;
    let bestMatch = '';
    for (const alias of candidatesToTest) {
      const m = fuzzyPhraseMatch(norm, tokens, alias);
      if (m && m.score > bestScore) {
        bestScore = m.score;
        bestMatch = m.matched;
      }
    }
    if (bestScore >= 0.70) {
      // Check side filter
      if (sideFilter === 'left' && group.side === 'right') continue;
      if (sideFilter === 'right' && group.side === 'left') continue;
      if (sideFilter && group.side === sideFilter) {
        bestScore = Math.min(1, bestScore + 0.08);
      }
      targetMap.set(group.id, {
        groupId: group.id,
        name: group.name,
        kind: group.kind,
        side: group.side,
        boneIds: [...group.boneIds],
        confidence: Number(bestScore.toFixed(3)),
        matchedBy: bestMatch,
      });
    }
  }

  // 2. Semantic concept matching + ambiguity handling (e.g. bare "duoi" when both tail & ponytail exist)
  let remainingPrompt = norm;
  const matchedPhrasesForStrip: string[] = [];

  for (const rule of CONCEPT_RULES) {
    const currentTokens = remainingPrompt ? remainingPrompt.split(' ') : [];
    let bestRuleMatch: { score: number; matched: string } | null = null;
    for (const phrase of rule.phrases) {
      const m = fuzzyPhraseMatch(remainingPrompt, currentTokens, phrase);
      if (m && (!bestRuleMatch || m.score > bestRuleMatch.score)) {
        bestRuleMatch = m;
      }
    }
    if (!bestRuleMatch) continue;

    matchedPhrasesForStrip.push(...rule.phrases.filter((p) => ` ${remainingPrompt} `.includes(` ${normalizeViEnText(p)} `)));

    // Find matching manifest groups for this concept
    let scoredGroups = manifest.groups
      .map((g) => ({
        group: g,
        hintScore: scoreGroupForTerm(g, rule.groupHints),
      }))
      .filter(({ hintScore }) => hintScore > 0);

    if (rule.concept === 'ponytail') {
      const hairAnchored = scoredGroups.filter(
        ({ group }) => group.tags?.includes('hair') || /head/i.test(group.anchorBoneId) || /ponytail|toc/i.test(normalizeViEnText(group.name))
      );
      if (hairAnchored.length > 0) scoredGroups = hairAnchored;
    } else if (rule.concept === 'tail' && /\b(duoi thu|animal tail)\b/.test(norm)) {
      const nonHair = scoredGroups.filter(
        ({ group }) => !group.tags?.includes('hair') && !/head/i.test(group.anchorBoneId)
      );
      if (nonHair.length > 0) scoredGroups = nonHair;
    }

    if (scoredGroups.length === 0) {
      if (!unmatchedTerms.includes(rule.concept)) {
        unmatchedTerms.push(rule.concept);
      }
      remainingPrompt = stripDetectedSpans(norm, matchedPhrasesForStrip);
      continue;
    }

    // Apply side filter
    const sideFiltered = scoredGroups.filter(({ group }) => {
      if (sideFilter === 'left') return group.side !== 'right';
      if (sideFilter === 'right') return group.side !== 'left';
      return true;
    });
    const activeMatches = sideFiltered.length > 0 ? sideFiltered : scoredGroups;

    // Special disambiguation check: bare "duoi" / "tail" when BOTH tail (anchor hips) and ponytail (anchor head) exist
    const usedBareDuoiOrTail =
      rule.concept === 'tail' &&
      /\b(duoi|tail)\b/.test(remainingPrompt) &&
      !/\b(duoi toc|toc duoi ngua|ponytail|hair tail|duoi thu|animal tail)\b/.test(norm);

    if (usedBareDuoiOrTail && activeMatches.length > 1) {
      const candidates: ResolvedRigTarget[] = activeMatches.map(({ group, hintScore }) => ({
        groupId: group.id,
        name: group.name,
        kind: group.kind,
        side: group.side,
        boneIds: [...group.boneIds],
        confidence: Number((bestRuleMatch!.score * hintScore * 0.8).toFixed(3)),
        matchedBy: `${bestRuleMatch!.matched} (cần chọn rõ)`,
      }));
      ambiguous.push({
        queryTerm: bestRuleMatch.matched,
        candidates,
        reason: `Từ "${bestRuleMatch.matched}" khớp nhiều nhóm (${candidates.map((c) => c.name).join(', ')}). Hãy chỉ rõ nhóm muốn điều khiển.`,
      });
      for (const c of candidates) {
        if (!targetMap.has(c.groupId) || targetMap.get(c.groupId)!.confidence < c.confidence) {
          targetMap.set(c.groupId, c);
        }
      }
    } else {
      // Specific phrase like "ponytail" / "duoi toc" resolved cleanly: remove lower-confidence animal tail if ponytail matched specifically
      if (rule.concept === 'ponytail') {
        const tailGroup = manifest.groups.find((g) => scoreGroupForTerm(g, ['tail', 'duoi']) > 0.8 && !g.aliases.some((a) => normalizeViEnText(a).includes('ponytail') || normalizeViEnText(a).includes('toc')));
        if (tailGroup) targetMap.delete(tailGroup.id);
      }

      for (const { group, hintScore } of activeMatches) {
        const sideBonus = sideFilter && group.side === sideFilter ? 0.06 : 0;
        const conf = Math.min(1, Number((bestRuleMatch.score * hintScore + sideBonus).toFixed(3)));
        const existing = targetMap.get(group.id);
        if (!existing || existing.confidence < conf) {
          targetMap.set(group.id, {
            groupId: group.id,
            name: group.name,
            kind: group.kind,
            side: group.side,
            boneIds: [...group.boneIds],
            confidence: conf,
            matchedBy: bestRuleMatch.matched,
          });
        }
      }
    }

    remainingPrompt = stripDetectedSpans(remainingPrompt, matchedPhrasesForStrip);
  }

  // Final side filter cleanup when user explicitly specified left OR right and we have a side match
  let targets = [...targetMap.values()];
  if (sideFilter === 'left' || sideFilter === 'right') {
    const hasSideExact = targets.some((t) => t.side === sideFilter);
    if (hasSideExact) {
      targets = targets.filter((t) => t.side === sideFilter || t.side === 'center');
    }
  }
  targets.sort((a, b) => b.confidence - a.confidence);

  return {
    targets,
    ambiguous,
    unmatchedTerms,
    motionIntent,
  };
}
