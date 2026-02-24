export interface DialogueTracePartyMember {
  speciesName: string;
  level: number;
  nickname?: string;
}

export interface DialogueTraceContext {
  playerName: string;
  badges: number;
  mapGroup: number;
  mapNumber: number;
  party: DialogueTracePartyMember[];
}

export interface DialogueTraceRecord {
  runId: string;
  episodeId: string;
  eventId: string;
  timestampMs: number;
  context: DialogueTraceContext;
  sourceText: string;
  generatedText: string;
  promptVersion: string;
  promptHash: string;
  systemPromptVersion: string;
  systemPromptHash: string;
  model: string;
  params: {
    temperature: number;
    maxTokens: number;
    timeoutMs: number;
  };
  pipeline: {
    retryCount: number;
    usedGarbledFallback: boolean;
    llmError: boolean;
    latencyMs: number;
  };
}

export interface JudgeSubscores {
  inCharacter: number;
  contextRelevance: number;
  coherence: number;
  brevityFit: number;
  nonMeta: number;
}

export interface JudgePenalties {
  garbled: boolean;
  tooLong: boolean;
  metaLeak: boolean;
  empty: boolean;
}

export interface JudgeScore {
  runId: string;
  episodeId: string;
  eventId: string;
  subscores: JudgeSubscores;
  penalties: JudgePenalties;
  weightedOverall: number;
  failureTags: string[];
}

export interface EvalAggregate {
  runId: string;
  sampleSize: number;
  means: {
    inCharacter: number;
    contextRelevance: number;
    coherence: number;
    brevityFit: number;
    nonMeta: number;
    weightedOverall: number;
  };
  rates: {
    garbledRate: number;
    tooLongRate: number;
    metaLeakRate: number;
    llmErrorRate: number;
    fallbackRate: number;
  };
  gatePass: boolean;
  gateFailures: string[];
}

export type ExperimentStrategy = 'prompt-only' | 'prompt+params' | 'prompt+patch';

export interface ExperimentManifest {
  runId: string;
  baselineRef: string;
  candidateRef: string;
  branch: string;
  strategy: ExperimentStrategy;
  createdAt: string;
  datasetId: string;
  judgeModel: string;
}

export interface CandidateEvaluation {
  id: string;
  strategy: ExperimentStrategy;
  systemPrompt: string;
  params: {
    temperature: number;
    maxTokens: number;
    timeoutMs: number;
  };
  aggregate: EvalAggregate;
}
