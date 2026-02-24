// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import type { LLMProvider } from '../ai/llm-provider';
import type { PokemonSummary } from '../memory/pokemon-data';
import type { TrainerProgression } from '../ai/game-journal';
import {
  calculateXpGain,
  calculateNewLevel,
  updateProgressionOnLoss,
  applyProgression,
  generateDynamicTeam,
  getDefaultTeam,
} from './trainer-progression';

// ── Helpers ──────────────────────────────────────────────────────────────────

function makePokemon(overrides: Partial<PokemonSummary> = {}): PokemonSummary {
  return {
    species: 255,
    speciesName: 'Torchic',
    nickname: 'Torchic',
    level: 10,
    hp: 30,
    maxHp: 30,
    moves: [{ id: 52, name: 'Ember', pp: 25 }],
    nature: 'Adamant',
    isEgg: false,
    statusCondition: 0,
    ...overrides,
  };
}

function mockLLMProvider(response: string | Error): LLMProvider {
  return {
    name: 'mock',
    generate: response instanceof Error
      ? vi.fn().mockRejectedValue(response)
      : vi.fn().mockResolvedValue(response),
    isAvailable: vi.fn().mockResolvedValue(true),
  };
}

// ── calculateXpGain ──────────────────────────────────────────────────────────

describe('calculateXpGain', () => {
  it('calculates XP with default values', () => {
    // (60 * 10) / (5 * 1) = 120
    expect(calculateXpGain(10)).toBe(120);
  });

  it('divides by surviving enemy count', () => {
    // (60 * 10) / (5 * 3) = 40
    expect(calculateXpGain(10, 60, 3)).toBe(40);
  });
});

// ── calculateNewLevel ────────────────────────────────────────────────────────

describe('calculateNewLevel', () => {
  it('stays at current level when XP is insufficient', () => {
    // xpForLevel(11) - xpForLevel(10) = 1331 - 1000 = 331
    expect(calculateNewLevel(10, 10, 100)).toBe(10);
  });

  it('advances when XP is sufficient', () => {
    // xpForLevel(11) - xpForLevel(10) = 1331 - 1000 = 331
    // 350 >= 331 → level up to 11
    // xpForLevel(12) - xpForLevel(11) = 1728 - 1331 = 397; 350 < 397 → stop
    expect(calculateNewLevel(10, 10, 350)).toBe(11);
  });

  it('respects max level cap', () => {
    // Even with huge XP, can't go more than maxLevelCap above base
    expect(calculateNewLevel(10, 10, 999999, 2)).toBe(12);
  });

  it('caps at 100', () => {
    // currentLevel 99, baseLevel 95 with cap 10 → min(advanced, 105) but also < 100 guard
    // The while loop stops at level < 100, so max is 100
    expect(calculateNewLevel(99, 95, 999999, 10)).toBe(100);
  });
});

// ── updateProgressionOnLoss ──────────────────────────────────────────────────

describe('updateProgressionOnLoss', () => {
  const playerTeam = [makePokemon({ level: 15 })];
  const trainerTeam = [{ species: 280, level: 12 }];

  it('creates new progression when none exists', () => {
    const result = updateProgressionOnLoss(undefined, 42, playerTeam, trainerTeam);

    expect(result.trainerId).toBe(42);
    expect(result.timesDefeatedPlayer).toBe(1);
    expect(result.totalXpGained).toBeGreaterThan(0);
    expect(result.pokemonLevels).toHaveLength(1);
    expect(result.pokemonLevels[0].species).toBe(280);
    expect(result.pokemonLevels[0].baseLevel).toBe(12);
  });

  it('accumulates XP on repeated losses', () => {
    const first = updateProgressionOnLoss(undefined, 42, playerTeam, trainerTeam);
    const second = updateProgressionOnLoss(first, 42, playerTeam, trainerTeam);

    expect(second.totalXpGained).toBeGreaterThan(first.totalXpGained);
    expect(second.timesDefeatedPlayer).toBe(2);
  });

  it('halves XP for gym leaders', () => {
    const normal = updateProgressionOnLoss(undefined, 42, playerTeam, trainerTeam, false);
    const gym = updateProgressionOnLoss(undefined, 42, playerTeam, trainerTeam, true);

    // Gym leader XP should be roughly half (floor division may differ by 1)
    expect(gym.totalXpGained).toBeLessThan(normal.totalXpGained);
    expect(gym.totalXpGained).toBe(Math.floor(normal.totalXpGained / 2));
  });

  it('increments timesDefeatedPlayer', () => {
    const existing: TrainerProgression = {
      trainerId: 42,
      totalXpGained: 100,
      timesDefeatedPlayer: 3,
      pokemonLevels: [{ species: 280, baseLevel: 12, currentLevel: 12 }],
      lastBattle: 0,
    };
    const result = updateProgressionOnLoss(existing, 42, playerTeam, trainerTeam);
    expect(result.timesDefeatedPlayer).toBe(4);
  });
});

// ── applyProgression ─────────────────────────────────────────────────────────

describe('applyProgression', () => {
  it('returns empty map for no progression', () => {
    const { levelBoosts } = applyProgression(undefined);
    expect(levelBoosts.size).toBe(0);
  });

  it('returns correct level boosts', () => {
    const progression: TrainerProgression = {
      trainerId: 1,
      totalXpGained: 500,
      timesDefeatedPlayer: 2,
      pokemonLevels: [
        { species: 280, baseLevel: 10, currentLevel: 13 },
        { species: 281, baseLevel: 12, currentLevel: 12 },  // no boost
      ],
      lastBattle: 0,
    };

    const { levelBoosts } = applyProgression(progression);
    expect(levelBoosts.get(280)).toBe(3);
    expect(levelBoosts.has(281)).toBe(false);
    expect(levelBoosts.size).toBe(1);
  });
});

// ── generateDynamicTeam ──────────────────────────────────────────────────────

describe('generateDynamicTeam', () => {
  const playerTeam = [makePokemon({ level: 15, speciesName: 'Torchic' })];

  it('returns team from LLM response', async () => {
    const llmResponse = JSON.stringify([
      { species: 'Lotad', level: 14, moves: ['Absorb', 'Nature Power', 'Astonish', 'Growl'] },
      { species: 'Wingull', level: 15, moves: ['Water Gun', 'Growl', 'Wing Attack', 'Supersonic'] },
    ]);
    const provider = mockLLMProvider(llmResponse);

    const team = await generateDynamicTeam(provider, playerTeam, 'Youngster', 2, 14, 2);

    expect(team).toHaveLength(2);
    expect(team[0].species).toBe('Lotad');
    expect(team[1].species).toBe('Wingull');
    expect(team[0].moves).toHaveLength(4);
    expect(provider.generate).toHaveBeenCalledTimes(1);
  });

  it('clamps levels within ±3 of vanilla level', async () => {
    const llmResponse = JSON.stringify([
      { species: 'Geodude', level: 50, moves: ['Tackle'] },  // way too high
      { species: 'Machop', level: 1, moves: ['Karate Chop'] },  // way too low
    ]);
    const provider = mockLLMProvider(llmResponse);

    const team = await generateDynamicTeam(provider, playerTeam, 'Hiker', 4, 15, 2);

    expect(team[0].level).toBe(18);  // clamped to 15+3
    expect(team[1].level).toBe(12);  // clamped to 15-3
  });

  it('falls back to defaults on LLM error', async () => {
    const provider = mockLLMProvider(new Error('timeout'));

    const team = await generateDynamicTeam(provider, playerTeam, 'Hiker', 2, 14, 2);

    expect(team).toHaveLength(2);
    expect(team[0].species).toBe('Geodude');
    expect(team[1].species).toBe('Nosepass');
    expect(team[0].level).toBe(14);
  });
});

// ── getDefaultTeam ───────────────────────────────────────────────────────────

describe('getDefaultTeam', () => {
  it('returns class-appropriate Pokemon', () => {
    const bugTeam = getDefaultTeam('Bug Catcher', 8, 2);
    expect(bugTeam).toHaveLength(2);
    expect(bugTeam[0].species).toBe('Wurmple');
    expect(bugTeam[1].species).toBe('Beautifly');
    expect(bugTeam[0].level).toBe(8);
    expect(bugTeam[0].moves).toEqual([]);

    const hikerTeam = getDefaultTeam('Hiker', 20, 3);
    expect(hikerTeam).toHaveLength(3);
    expect(hikerTeam[0].species).toBe('Geodude');
    expect(hikerTeam[2].species).toBe('Machop');
  });

  it('falls back to generic pool for unknown class', () => {
    const team = getDefaultTeam('Unknown Trainer', 10, 2);
    expect(team).toHaveLength(2);
    expect(team[0].species).toBe('Zigzagoon');
    expect(team[1].species).toBe('Poochyena');
  });
});
