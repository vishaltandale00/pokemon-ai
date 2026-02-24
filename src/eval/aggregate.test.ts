import { describe, expect, it } from 'vitest';
import { aggregateScores, checkPromotionGates, withGateResult } from './aggregate';
import type { DialogueTraceRecord, JudgeScore } from './types';

function makeTrace(eventId: string, llmError: boolean, fallback: boolean): DialogueTraceRecord {
  return {
    runId: 'run-1',
    episodeId: 'ep-1',
    eventId,
    timestampMs: 1,
    context: {
      playerName: 'ASH',
      badges: 0,
      mapGroup: 0,
      mapNumber: 10,
      party: [],
    },
    sourceText: 'Hello there.',
    generatedText: 'Welcome to town!',
    promptVersion: 'v1',
    promptHash: 'h1',
    systemPromptVersion: 'sv1',
    systemPromptHash: 'sh1',
    model: 'claude',
    params: {
      temperature: 0.8,
      maxTokens: 128,
      timeoutMs: 120000,
    },
    pipeline: {
      retryCount: 1,
      usedGarbledFallback: fallback,
      llmError,
      latencyMs: 200,
    },
  };
}

function makeScore(eventId: string, overall: number): JudgeScore {
  return {
    runId: 'run-1',
    episodeId: 'ep-1',
    eventId,
    subscores: {
      inCharacter: 4,
      contextRelevance: 4,
      coherence: 4,
      brevityFit: 4,
      nonMeta: 5,
    },
    penalties: {
      garbled: false,
      tooLong: false,
      metaLeak: false,
      empty: false,
    },
    weightedOverall: overall,
    failureTags: [],
  };
}

describe('aggregate eval scores', () => {
  it('computes means and rates from scores/traces', () => {
    const scores = [makeScore('e1', 80), makeScore('e2', 90)];
    const traces = [makeTrace('e1', false, false), makeTrace('e2', true, true)];

    const aggregate = aggregateScores('run-1', scores, traces);
    expect(aggregate.means.weightedOverall).toBe(85);
    expect(aggregate.rates.llmErrorRate).toBe(0.5);
    expect(aggregate.rates.fallbackRate).toBe(0.5);
  });

  it('checks promotion gates against baseline', () => {
    const baseline = withGateResult(
      aggregateScores('run-a', [makeScore('e1', 70)], [makeTrace('e1', false, false)]),
      { gatePass: true, gateFailures: [] },
    );
    const candidate = withGateResult(
      aggregateScores('run-b', [makeScore('e1', 75)], [makeTrace('e1', false, false)]),
      { gatePass: true, gateFailures: [] },
    );
    const result = checkPromotionGates(candidate, baseline);
    expect(result.gatePass).toBe(true);
  });
});
