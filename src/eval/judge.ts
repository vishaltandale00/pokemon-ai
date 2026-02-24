import { computeWeightedScore, detectPenalties, toFailureTags } from './rules';
import type { DialogueTraceRecord, JudgeScore, JudgeSubscores } from './types';

export function scoreTraceWithSubscores(
  trace: DialogueTraceRecord,
  subscores: JudgeSubscores,
): JudgeScore {
  const penalties = detectPenalties(trace.generatedText);
  return {
    runId: trace.runId,
    episodeId: trace.episodeId,
    eventId: trace.eventId,
    subscores,
    penalties,
    weightedOverall: computeWeightedScore(subscores, penalties),
    failureTags: toFailureTags(penalties),
  };
}

export function defaultSubscoresForTrace(trace: DialogueTraceRecord): JudgeSubscores {
  // Conservative fallback used when judge output is unavailable.
  const nonEmpty = trace.generatedText.trim().length > 0;
  return {
    inCharacter: nonEmpty ? 3 : 0,
    contextRelevance: nonEmpty ? 3 : 0,
    coherence: nonEmpty ? 3 : 0,
    brevityFit: trace.generatedText.trim().length <= 70 ? 4 : 1,
    nonMeta: 4,
  };
}
