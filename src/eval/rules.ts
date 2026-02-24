import type { JudgePenalties, JudgeSubscores } from './types';

export const SCORE_WEIGHTS = {
  inCharacter: 0.2,
  contextRelevance: 0.3,
  coherence: 0.35,
  brevityFit: 0.1,
  nonMeta: 0.05,
} as const;

const META_REGEX =
  /\b(prompt|system prompt|encoding|metadata|token|model|api|unable to|cannot process|corrupt(?:ed|ion)?|garbled)\b/i;

const ALLOWED_CHAR_REGEX = /[A-Za-z0-9 .,!?'"():;\-/%&+]/g;

export function clampSubscore(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value < 0) return 0;
  if (value > 5) return 5;
  return Math.round(value);
}

export function detectPenalties(text: string): JudgePenalties {
  const trimmed = text.trim();
  const empty = trimmed.length === 0;
  const tooLong = trimmed.length > 70;
  const metaLeak = META_REGEX.test(trimmed);
  const garbled = isLikelyGarbled(trimmed);

  return {
    garbled,
    tooLong,
    metaLeak,
    empty,
  };
}

export function isLikelyGarbled(text: string): boolean {
  if (text.length === 0) return false;
  const allowedChars = (text.match(ALLOWED_CHAR_REGEX) ?? []).length;
  const ratio = allowedChars / text.length;
  return ratio < 0.7;
}

export function computeWeightedScore(
  subscores: JudgeSubscores,
  penalties: JudgePenalties,
): number {
  const normalized: JudgeSubscores = {
    inCharacter: clampSubscore(subscores.inCharacter),
    contextRelevance: clampSubscore(subscores.contextRelevance),
    coherence: clampSubscore(subscores.coherence),
    brevityFit: clampSubscore(subscores.brevityFit),
    nonMeta: clampSubscore(subscores.nonMeta),
  };

  // Convert the 0..5 weighted score to 0..100.
  const base =
    20 *
    (SCORE_WEIGHTS.inCharacter * normalized.inCharacter +
      SCORE_WEIGHTS.contextRelevance * normalized.contextRelevance +
      SCORE_WEIGHTS.coherence * normalized.coherence +
      SCORE_WEIGHTS.brevityFit * normalized.brevityFit +
      SCORE_WEIGHTS.nonMeta * normalized.nonMeta);

  let total = base;
  if (penalties.garbled) total -= 25;
  if (penalties.metaLeak) total -= 20;
  if (penalties.tooLong) total -= 10;
  if (penalties.empty) total -= 30;

  if (total < 0) return 0;
  if (total > 100) return 100;
  return Number(total.toFixed(3));
}

export function toFailureTags(penalties: JudgePenalties): string[] {
  const tags: string[] = [];
  if (penalties.garbled) tags.push('garbled');
  if (penalties.tooLong) tags.push('too_long');
  if (penalties.metaLeak) tags.push('meta_leak');
  if (penalties.empty) tags.push('empty');
  return tags;
}
