import type { DialogueTraceRecord } from './types';

export function serializeTraceJsonl(records: DialogueTraceRecord[]): string {
  return records.map((record) => JSON.stringify(record)).join('\n');
}

export function parseTraceJsonl(input: string): DialogueTraceRecord[] {
  return input
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as DialogueTraceRecord);
}
