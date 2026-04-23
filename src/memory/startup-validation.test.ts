import { describe, expect, it, vi } from 'vitest';
import type { MemoryReader } from './reader';
import type { GameState } from './game-state';
import { readGameState } from './game-state';
import { evaluateStartupState, sampleStartupCoherence } from './startup-validation';

vi.mock('./game-state', () => ({
  readGameState: vi.fn(),
}));

function makeReader(trainerId: number): MemoryReader {
  return {
    readPointer: vi.fn().mockReturnValue(0x02001000),
    readU32: vi.fn().mockImplementation((addr: number) => {
      if (addr === 0x0200100A) return trainerId;
      return 0;
    }),
  } as unknown as MemoryReader;
}

const coherentContinueState: GameState = {
  playerName: 'VS',
  badges: 0,
  mapGroup: 1,
  mapNumber: 0,
  playerX: 10,
  playerY: 9,
  partyCount: 1,
  party: [
    {
      species: 252,
      speciesName: 'Treecko',
      nickname: 'TREECKO',
      level: 5,
      hp: 19,
      maxHp: 19,
      moves: [],
      nature: 'Hardy',
      isEgg: false,
      statusCondition: 0,
    },
  ],
  isInBattle: false,
  battleOutcome: 0,
  dialogueActive: false,
};

describe('startup-validation', () => {
  it('rejects incoherent continue-mode state', () => {
    const result = evaluateStartupState(
      {
        ...coherentContinueState,
        playerName: 'À Ó Ó',
        partyCount: 0,
        party: [],
      },
      'continue',
      0,
    );
    expect(result.ok).toBe(false);
  });

  it('returns false when startup samples remain incoherent', async () => {
    vi.mocked(readGameState).mockReturnValue({
      ...coherentContinueState,
      playerName: 'À Ó Ó',
      partyCount: 0,
      party: [],
    });

    const reader = makeReader(0);
    const result = await sampleStartupCoherence(reader, 'continue', {
      durationMs: 10,
      intervalMs: 1,
      minCoherentSamples: 2,
    });

    expect(result.ok).toBe(false);
  });

  it('returns true once coherent samples appear after initial noise', async () => {
    let call = 0;
    vi.mocked(readGameState).mockImplementation(() => {
      call += 1;
      if (call <= 2) {
        return {
          ...coherentContinueState,
          playerName: 'À Ó Ó',
          partyCount: 0,
          party: [],
        };
      }
      return coherentContinueState;
    });

    const reader = makeReader(0x12345678);
    const result = await sampleStartupCoherence(reader, 'continue', {
      durationMs: 20,
      intervalMs: 1,
      minCoherentSamples: 2,
    });

    expect(result.ok).toBe(true);
  });
});
