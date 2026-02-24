import { describe, expect, it } from 'vitest';
import { computeWeightedScore, detectPenalties, isLikelyGarbled } from './rules';

describe('eval rules', () => {
  it('detects penalties for meta and overlength text', () => {
    const penalties = detectPenalties(
      'I cannot process this prompt because the text is corrupted and garbled.',
    );
    expect(penalties.metaLeak).toBe(true);
    expect(penalties.garbled).toBe(false);
    expect(penalties.tooLong).toBe(true);
  });

  it('flags garbled ratio correctly', () => {
    expect(isLikelyGarbled('Hello trainer!')).toBe(false);
    expect(isLikelyGarbled('Ëp Â ♂É ûÈWÈ')).toBe(true);
  });

  it('applies weighted score and penalties', () => {
    const score = computeWeightedScore(
      {
        inCharacter: 5,
        contextRelevance: 5,
        coherence: 5,
        brevityFit: 5,
        nonMeta: 5,
      },
      {
        garbled: false,
        tooLong: false,
        metaLeak: false,
        empty: false,
      },
    );
    expect(score).toBe(100);

    const penalized = computeWeightedScore(
      {
        inCharacter: 5,
        contextRelevance: 5,
        coherence: 5,
        brevityFit: 5,
        nonMeta: 5,
      },
      {
        garbled: true,
        tooLong: true,
        metaLeak: true,
        empty: false,
      },
    );
    expect(penalized).toBe(45);
  });
});
