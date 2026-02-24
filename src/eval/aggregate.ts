import type { DialogueTraceRecord, EvalAggregate, JudgeScore } from './types';

export interface PromotionCheck {
  gatePass: boolean;
  gateFailures: string[];
}

export const QUALITY_GATES = {
  minOverallImprovement: 3.0,
  maxGarbledRate: 0.01,
  maxMetaLeakRate: 0.01,
  maxTooLongRate: 0.02,
  maxRegressionDelta: 0.01,
} as const;

function rate(count: number, total: number): number {
  if (total <= 0) return 0;
  return Number((count / total).toFixed(6));
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  const total = values.reduce((sum, value) => sum + value, 0);
  return Number((total / values.length).toFixed(6));
}

export function aggregateScores(
  runId: string,
  scores: JudgeScore[],
  traces: DialogueTraceRecord[] = [],
): EvalAggregate {
  const sampleSize = scores.length;
  const traceMap = new Map<string, DialogueTraceRecord>();
  for (const trace of traces) {
    traceMap.set(trace.eventId, trace);
  }

  const garbledCount = scores.filter((s) => s.penalties.garbled).length;
  const tooLongCount = scores.filter((s) => s.penalties.tooLong).length;
  const metaLeakCount = scores.filter((s) => s.penalties.metaLeak).length;

  let llmErrorCount = 0;
  let fallbackCount = 0;
  for (const score of scores) {
    const trace = traceMap.get(score.eventId);
    if (!trace) continue;
    if (trace.pipeline.llmError) llmErrorCount++;
    if (trace.pipeline.usedGarbledFallback) fallbackCount++;
  }

  return {
    runId,
    sampleSize,
    means: {
      inCharacter: mean(scores.map((s) => s.subscores.inCharacter)),
      contextRelevance: mean(scores.map((s) => s.subscores.contextRelevance)),
      coherence: mean(scores.map((s) => s.subscores.coherence)),
      brevityFit: mean(scores.map((s) => s.subscores.brevityFit)),
      nonMeta: mean(scores.map((s) => s.subscores.nonMeta)),
      weightedOverall: mean(scores.map((s) => s.weightedOverall)),
    },
    rates: {
      garbledRate: rate(garbledCount, sampleSize),
      tooLongRate: rate(tooLongCount, sampleSize),
      metaLeakRate: rate(metaLeakCount, sampleSize),
      llmErrorRate: rate(llmErrorCount, sampleSize),
      fallbackRate: rate(fallbackCount, sampleSize),
    },
    gatePass: false,
    gateFailures: [],
  };
}

export function checkPromotionGates(
  candidate: EvalAggregate,
  baseline?: EvalAggregate,
): PromotionCheck {
  const failures: string[] = [];

  if (candidate.rates.garbledRate > QUALITY_GATES.maxGarbledRate) {
    failures.push(`garbled_rate>${QUALITY_GATES.maxGarbledRate}`);
  }
  if (candidate.rates.metaLeakRate > QUALITY_GATES.maxMetaLeakRate) {
    failures.push(`meta_leak_rate>${QUALITY_GATES.maxMetaLeakRate}`);
  }
  if (candidate.rates.tooLongRate > QUALITY_GATES.maxTooLongRate) {
    failures.push(`too_long_rate>${QUALITY_GATES.maxTooLongRate}`);
  }

  if (baseline) {
    const deltaOverall = candidate.means.weightedOverall - baseline.means.weightedOverall;
    if (deltaOverall < QUALITY_GATES.minOverallImprovement) {
      failures.push(`overall_delta<${QUALITY_GATES.minOverallImprovement}`);
    }
    if (
      candidate.rates.llmErrorRate >
      baseline.rates.llmErrorRate + QUALITY_GATES.maxRegressionDelta
    ) {
      failures.push(`llm_error_regression>${QUALITY_GATES.maxRegressionDelta}`);
    }
    if (
      candidate.rates.fallbackRate >
      baseline.rates.fallbackRate + QUALITY_GATES.maxRegressionDelta
    ) {
      failures.push(`fallback_regression>${QUALITY_GATES.maxRegressionDelta}`);
    }
  }

  return {
    gatePass: failures.length === 0,
    gateFailures: failures,
  };
}

export function withGateResult(
  aggregate: EvalAggregate,
  result: PromotionCheck,
): EvalAggregate {
  return {
    ...aggregate,
    gatePass: result.gatePass,
    gateFailures: [...result.gateFailures],
  };
}
