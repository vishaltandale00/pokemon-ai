export interface E2ETimelineEvent {
  timestampMs: number;
  type: string;
  payload?: Record<string, unknown>;
}

export interface E2ESnapshot {
  timestampMs: number;
  romLoaded: boolean;
  calibrated: boolean;
  frameCount: number;
  llmStatus: 'idle' | 'generating' | 'error';
  lastEvent: string;
  apiConnected: boolean;
  aiEnabled: boolean;
  currentSpeed: number;
  adaptiveSpeedEnabled: boolean;
  hasError: boolean;
  errorMessage: string | null;
  mapGroup: number;
  mapNumber: number;
  inBattle: boolean;
  dialogueActive: boolean;
  playerName: string;
  badges: number;
}

const TIMELINE_KEY = 'pokemon-ai-e2e-timeline';
const MAX_TIMELINE_EVENTS = 8000;

function hasStorage(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

export function isE2EMode(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.get('e2e') === '1') return true;
  } catch {
    // no-op
  }

  if (!hasStorage()) return false;
  try {
    return window.localStorage.getItem('pokemon-ai-e2e-enabled') === '1';
  } catch {
    return false;
  }
}

function parseTimeline(raw: string): E2ETimelineEvent[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as E2ETimelineEvent[]) : [];
  } catch {
    return [];
  }
}

export function loadE2ETimelineEvents(): E2ETimelineEvent[] {
  if (!hasStorage()) return [];
  const raw = window.localStorage.getItem(TIMELINE_KEY);
  if (!raw) return [];
  return parseTimeline(raw);
}

export function saveE2ETimelineEvents(events: E2ETimelineEvent[]): void {
  if (!hasStorage()) return;
  const bounded = events.slice(-MAX_TIMELINE_EVENTS);
  try {
    window.localStorage.setItem(TIMELINE_KEY, JSON.stringify(bounded));
  } catch {
    // storage can be disabled or full
  }
}

export function recordE2ETimelineEvent(
  type: string,
  payload?: Record<string, unknown>,
): void {
  if (!isE2EMode() || !hasStorage()) return;
  const events = loadE2ETimelineEvents();
  events.push({
    timestampMs: Date.now(),
    type,
    payload,
  });
  saveE2ETimelineEvents(events);
}

export function clearE2ETimelineEvents(): void {
  if (!hasStorage()) return;
  try {
    window.localStorage.removeItem(TIMELINE_KEY);
  } catch {
    // no-op
  }
}

export function exportE2ETimelineJsonl(): string {
  const events = loadE2ETimelineEvents();
  return events.map((event) => JSON.stringify(event)).join('\n');
}

export interface PokemonAIE2EBridge {
  setRunId: (runId: string) => void;
  setApiKey: (apiKey: string) => void;
  tap: (button: string, frames?: number) => Promise<void>;
  waitFrames: (frames: number) => Promise<void>;
  setSpeedMultiplier: (multiplier: number) => void;
  setAdaptiveSpeedEnabled: (enabled: boolean) => void;
  getSnapshot: () => E2ESnapshot;
  exportDialogueTracesJsonl: () => string;
  clearDialogueTraces: () => void;
  exportTimelineJsonl: () => string;
  clearTimeline: () => void;
  uploadSave: (fileName: string, bytes: number[]) => Promise<void>;
}

declare global {
  interface Window {
    __POKEMON_AI_E2E__?: PokemonAIE2EBridge;
  }
}

export function installE2EBridge(bridge: PokemonAIE2EBridge): void {
  if (typeof window === 'undefined') return;
  window.__POKEMON_AI_E2E__ = bridge;
}

export function removeE2EBridge(): void {
  if (typeof window === 'undefined') return;
  delete window.__POKEMON_AI_E2E__;
}
