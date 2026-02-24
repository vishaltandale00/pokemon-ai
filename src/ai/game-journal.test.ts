import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  createEmptyJournal,
  recordBattle,
  recordCatch,
  getRecentEvents,
  getTrainerProgression,
  loadJournal,
  saveJournal,
} from './game-journal';
import type {
  GameJournal,
  TrainerBattleRecord,
  CatchRecord,
} from './game-journal';

// ── localStorage mock ────────────────────────────────────────────────────────

let store: Record<string, string> = {};

beforeEach(() => {
  store = {};
  vi.stubGlobal('localStorage', {
    getItem: vi.fn((key: string) => store[key] ?? null),
    setItem: vi.fn((key: string, value: string) => {
      store[key] = value;
    }),
    removeItem: vi.fn((key: string) => {
      delete store[key];
    }),
    clear: vi.fn(() => {
      store = {};
    }),
  });
});

// ── Helpers ──────────────────────────────────────────────────────────────────

function makeBattleRecord(overrides?: Partial<TrainerBattleRecord>): TrainerBattleRecord {
  return {
    trainerId: 42,
    trainerClass: 'Youngster',
    trainerName: 'Joey',
    trainerTeam: ['Rattata'],
    playerTeam: ['Torchic'],
    result: 'won',
    timestamp: Date.now(),
    ...overrides,
  };
}

function makeCatchRecord(overrides?: Partial<CatchRecord>): CatchRecord {
  return {
    species: 'Zigzagoon',
    nickname: 'Ziggy',
    location: 'Route 101',
    level: 3,
    nature: 'Jolly',
    timestamp: Date.now(),
    ...overrides,
  };
}

// ── Tests ────────────────────────────────────────────────────────────────────

describe('createEmptyJournal', () => {
  it('has correct structure', () => {
    const journal = createEmptyJournal();
    expect(journal).toEqual({
      badges: [],
      defeatedTrainers: [],
      caughtPokemon: [],
      playerTeamHistory: [],
      significantMoments: [],
      trainerProgressions: {},
    });
  });
});

describe('recordBattle', () => {
  let journal: GameJournal;

  beforeEach(() => {
    journal = createEmptyJournal();
  });

  it('adds battle record and significant moment', () => {
    const record = makeBattleRecord();
    const updated = recordBattle(journal, record);

    expect(updated.defeatedTrainers).toHaveLength(1);
    expect(updated.defeatedTrainers[0]).toEqual(record);
    expect(updated.significantMoments).toHaveLength(1);
    expect(updated.significantMoments[0]).toContain('Defeated');
    expect(updated.significantMoments[0]).toContain('Joey');
  });

  it('updates trainer progression on loss', () => {
    const record = makeBattleRecord({ result: 'lost', trainerId: 99 });
    const updated = recordBattle(journal, record);

    expect(updated.trainerProgressions[99]).toBeDefined();
    expect(updated.trainerProgressions[99].timesDefeatedPlayer).toBe(1);
    expect(updated.trainerProgressions[99].trainerId).toBe(99);
  });

  it('does NOT update trainer progression on win', () => {
    const record = makeBattleRecord({ result: 'won', trainerId: 99 });
    const updated = recordBattle(journal, record);

    expect(updated.trainerProgressions[99]).toBeUndefined();
  });
});

describe('recordCatch', () => {
  it('adds catch record and significant moment', () => {
    const journal = createEmptyJournal();
    const record = makeCatchRecord();
    const updated = recordCatch(journal, record);

    expect(updated.caughtPokemon).toHaveLength(1);
    expect(updated.caughtPokemon[0]).toEqual(record);
    expect(updated.significantMoments).toHaveLength(1);
    expect(updated.significantMoments[0]).toContain('Caught');
    expect(updated.significantMoments[0]).toContain('Ziggy');
    expect(updated.significantMoments[0]).toContain('Route 101');
  });
});

describe('getRecentEvents', () => {
  it('returns last N events', () => {
    const journal = createEmptyJournal();
    journal.significantMoments = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];

    expect(getRecentEvents(journal, 3)).toEqual(['e', 'f', 'g']);
    expect(getRecentEvents(journal, 5)).toEqual(['c', 'd', 'e', 'f', 'g']);
    expect(getRecentEvents(journal)).toEqual(['c', 'd', 'e', 'f', 'g']); // default 5
  });
});

describe('getTrainerProgression', () => {
  it('returns undefined for unknown trainer', () => {
    const journal = createEmptyJournal();
    expect(getTrainerProgression(journal, 999)).toBeUndefined();
  });

  it('returns data for known trainer', () => {
    let journal = createEmptyJournal();
    const record = makeBattleRecord({ result: 'lost', trainerId: 50 });
    journal = recordBattle(journal, record);

    const prog = getTrainerProgression(journal, 50);
    expect(prog).toBeDefined();
    expect(prog!.trainerId).toBe(50);
    expect(prog!.timesDefeatedPlayer).toBe(1);
  });

  it('increments timesDefeatedPlayer on multiple losses to same trainer', () => {
    let journal = createEmptyJournal();

    journal = recordBattle(journal, makeBattleRecord({ result: 'lost', trainerId: 50 }));
    journal = recordBattle(journal, makeBattleRecord({ result: 'lost', trainerId: 50 }));
    journal = recordBattle(journal, makeBattleRecord({ result: 'lost', trainerId: 50 }));

    const prog = getTrainerProgression(journal, 50);
    expect(prog).toBeDefined();
    expect(prog!.timesDefeatedPlayer).toBe(3);
  });
});

describe('loadJournal / saveJournal', () => {
  it('roundtrips via localStorage', () => {
    const journal = createEmptyJournal();
    journal.badges = ['Stone Badge', 'Knuckle Badge'];
    journal.significantMoments = ['Defeated Roxanne'];

    saveJournal(journal);

    const loaded = loadJournal();
    expect(loaded.badges).toEqual(['Stone Badge', 'Knuckle Badge']);
    expect(loaded.significantMoments).toEqual(['Defeated Roxanne']);
  });

  it('returns empty journal when localStorage is empty', () => {
    const loaded = loadJournal();
    expect(loaded).toEqual(createEmptyJournal());
  });

  it('returns empty journal when localStorage has corrupted data', () => {
    store['pokemon-ai-journal'] = '{invalid json!!!';
    const loaded = loadJournal();
    expect(loaded).toEqual(createEmptyJournal());
  });
});
