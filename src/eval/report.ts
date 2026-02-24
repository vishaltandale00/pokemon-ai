import type { EvalAggregate } from './types';

export function buildEvalReportMarkdown(
  runId: string,
  baseline: EvalAggregate,
  candidate: EvalAggregate,
): string {
  const delta = candidate.means.weightedOverall - baseline.means.weightedOverall;
  const gate = candidate.gatePass ? 'PASS' : 'FAIL';

  return [
    `# Eval Report: ${runId}`,
    '',
    `Gate: ${gate}`,
    '',
    '## Overall',
    `- Baseline: ${baseline.means.weightedOverall.toFixed(3)}`,
    `- Candidate: ${candidate.means.weightedOverall.toFixed(3)}`,
    `- Delta: ${delta.toFixed(3)}`,
    '',
    '## Rates',
    `- Garbled: ${candidate.rates.garbledRate.toFixed(4)}`,
    `- Meta leak: ${candidate.rates.metaLeakRate.toFixed(4)}`,
    `- Too long: ${candidate.rates.tooLongRate.toFixed(4)}`,
    `- LLM errors: ${candidate.rates.llmErrorRate.toFixed(4)}`,
    `- Fallbacks: ${candidate.rates.fallbackRate.toFixed(4)}`,
    '',
    candidate.gateFailures.length
      ? `## Gate Failures\n${candidate.gateFailures.map((f) => `- ${f}`).join('\n')}`
      : '## Gate Failures\n- none',
    '',
  ].join('\n');
}
