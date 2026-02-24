import type { ExperimentStrategy } from './types';

export function formatExperimentBranch(runId: string, strategy: ExperimentStrategy): string {
  const now = new Date();
  const yyyy = now.getUTCFullYear().toString();
  const mm = (now.getUTCMonth() + 1).toString().padStart(2, '0');
  const dd = now.getUTCDate().toString().padStart(2, '0');
  const hh = now.getUTCHours().toString().padStart(2, '0');
  const min = now.getUTCMinutes().toString().padStart(2, '0');
  return `exp/${yyyy}${mm}${dd}-${hh}${min}-${runId}-${strategy}`;
}
