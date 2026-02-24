import type { DialogueTraceRecord } from './types';

const STORAGE_KEY = 'pokemon-ai-eval-traces';
const ACTIVE_RUN_KEY = 'pokemon-ai-eval-active-run-id';
const MAX_TRACES = 1000;

function hasStorage(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

export function loadDialogueTraces(): DialogueTraceRecord[] {
  if (!hasStorage()) return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed as DialogueTraceRecord[];
  } catch {
    return [];
  }
}

export function saveDialogueTraces(records: DialogueTraceRecord[]): void {
  if (!hasStorage()) return;
  try {
    const bounded = records.slice(-MAX_TRACES);
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(bounded));
  } catch {
    // storage may be full/disabled
  }
}

export function recordDialogueTrace(record: DialogueTraceRecord): void {
  if (!hasStorage()) return;
  const existing = loadDialogueTraces();
  existing.push(record);
  saveDialogueTraces(existing);
}

export function clearDialogueTraces(): void {
  if (!hasStorage()) return;
  window.localStorage.removeItem(STORAGE_KEY);
}

export function exportDialogueTracesAsJsonl(): string {
  const traces = loadDialogueTraces();
  return traces.map((trace) => JSON.stringify(trace)).join('\n');
}

export function getActiveRunId(): string {
  if (!hasStorage()) return 'live-session';
  const value = window.localStorage.getItem(ACTIVE_RUN_KEY);
  if (!value || value.trim().length === 0) return 'live-session';
  return value.trim();
}

export function setActiveRunId(runId: string): void {
  if (!hasStorage()) return;
  const value = runId.trim();
  if (!value) return;
  window.localStorage.setItem(ACTIVE_RUN_KEY, value);
}
