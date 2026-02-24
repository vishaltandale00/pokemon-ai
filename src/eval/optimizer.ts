import type { CandidateEvaluation } from './types';

export function pickBestCandidate(candidates: CandidateEvaluation[]): CandidateEvaluation | null {
  if (candidates.length === 0) return null;
  const sorted = [...candidates].sort((a, b) => {
    if (a.aggregate.gatePass !== b.aggregate.gatePass) {
      return a.aggregate.gatePass ? -1 : 1;
    }
    if (a.aggregate.means.weightedOverall !== b.aggregate.means.weightedOverall) {
      return b.aggregate.means.weightedOverall - a.aggregate.means.weightedOverall;
    }
    if (a.aggregate.rates.metaLeakRate !== b.aggregate.rates.metaLeakRate) {
      return a.aggregate.rates.metaLeakRate - b.aggregate.rates.metaLeakRate;
    }
    return a.aggregate.rates.llmErrorRate - b.aggregate.rates.llmErrorRate;
  });
  return sorted[0];
}
