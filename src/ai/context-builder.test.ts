import { describe, it, expect } from 'vitest';
import {
  buildNPCDialoguePrompt,
  buildDialogueSystemPrompt,
  buildPreBattlePrompt,
  buildPostBattlePrompt,
  buildBattleAIPrompt,
  buildBattleAISystemPrompt,
  getTrainerIntelligence,
} from './context-builder';
import type { DialogueContext, BattleContext } from './context-builder';
import type { PokemonSummary, BattlePokemonSummary } from '../memory/pokemon-data';

// ── Test helpers ──────────────────────────────────────────────────────────────

function makePokemonSummary(overrides?: Partial<PokemonSummary>): PokemonSummary {
  return {
    species: 6,
    speciesName: 'Charizard',
    nickname: 'Blaze',
    level: 45,
    hp: 130,
    maxHp: 150,
    moves: [
      { id: 53, name: 'Flamethrower', pp: 15 },
      { id: 19, name: 'Fly', pp: 15 },
    ],
    nature: 'Adamant',
    isEgg: false,
    statusCondition: 0,
    ...overrides,
  };
}

function makeBattlePokemonSummary(overrides?: Partial<BattlePokemonSummary>): BattlePokemonSummary {
  return {
    ...makePokemonSummary(),
    attack: 120,
    defense: 90,
    speed: 110,
    spAttack: 130,
    spDefense: 95,
    statStages: {
      attack: 0,
      defense: 0,
      speed: 0,
      spAttack: 0,
      spDefense: 0,
      accuracy: 0,
      evasion: 0,
    },
    ...overrides,
  };
}

function makeDialogueContext(overrides?: Partial<DialogueContext>): DialogueContext {
  return {
    playerName: 'Ash',
    badges: 3,
    mapGroup: 1,
    mapNumber: 5,
    originalText: 'Welcome to Rustboro City!',
    party: [makePokemonSummary()],
    ...overrides,
  };
}

function makeBattleContext(overrides?: Partial<BattleContext>): BattleContext {
  return {
    playerPokemon: makeBattlePokemonSummary({ speciesName: 'Blaziken', nickname: 'Torch', level: 40 }),
    opponentPokemon: makeBattlePokemonSummary({ speciesName: 'Gardevoir', nickname: '', level: 38 }),
    playerTeam: [makePokemonSummary()],
    ...overrides,
  };
}

// ── buildDialogueSystemPrompt ───────────────────────────────────────────────

describe('buildDialogueSystemPrompt', () => {
  it('mentions character limit', () => {
    const prompt = buildDialogueSystemPrompt();
    expect(prompt).toContain('70 characters');
  });

  it('mentions GBA text box constraints', () => {
    const prompt = buildDialogueSystemPrompt();
    expect(prompt).toContain('35 chars per line');
    expect(prompt).toContain('2 lines per box');
  });
});

// ── buildNPCDialoguePrompt ──────────────────────────────────────────────────

describe('buildNPCDialoguePrompt', () => {
  it('includes player name', () => {
    const prompt = buildNPCDialoguePrompt(makeDialogueContext());
    expect(prompt).toContain('Ash');
  });

  it('includes badge count', () => {
    const prompt = buildNPCDialoguePrompt(makeDialogueContext({ badges: 5 }));
    expect(prompt).toContain('5/8');
  });

  it('includes team information', () => {
    const prompt = buildNPCDialoguePrompt(makeDialogueContext());
    expect(prompt).toContain('Blaze (Lv.45)');
  });

  it('uses speciesName when no nickname', () => {
    const prompt = buildNPCDialoguePrompt(
      makeDialogueContext({
        party: [makePokemonSummary({ nickname: '' })],
      }),
    );
    expect(prompt).toContain('Charizard (Lv.45)');
  });

  it('includes original text', () => {
    const prompt = buildNPCDialoguePrompt(makeDialogueContext());
    expect(prompt).toContain('Welcome to Rustboro City!');
  });

  it('includes recent events when provided', () => {
    const ctx = makeDialogueContext({
      recentEvents: ['Defeated Brawly', 'Caught a Ralts'],
    });
    const prompt = buildNPCDialoguePrompt(ctx);
    expect(prompt).toContain('Defeated Brawly');
    expect(prompt).toContain('Caught a Ralts');
  });

  it('shows "none yet" when party is empty', () => {
    const prompt = buildNPCDialoguePrompt(makeDialogueContext({ party: [] }));
    expect(prompt).toContain('none yet');
  });
});

// ── buildPreBattlePrompt ────────────────────────────────────────────────────

describe('buildPreBattlePrompt', () => {
  it('includes trainer class and name', () => {
    const ctx = {
      ...makeBattleContext(),
      trainerClass: 'Ace Trainer',
      trainerName: 'Mary',
    };
    const prompt = buildPreBattlePrompt(ctx);
    expect(prompt).toContain('Ace Trainer');
    expect(prompt).toContain('Mary');
  });

  it('includes player team', () => {
    const ctx = {
      ...makeBattleContext(),
      trainerClass: 'Youngster',
      trainerName: 'Joey',
    };
    const prompt = buildPreBattlePrompt(ctx);
    expect(prompt).toContain('Blaze (Lv.45)');
  });

  it('includes opponent lead pokemon', () => {
    const ctx = {
      ...makeBattleContext(),
      trainerClass: 'Youngster',
      trainerName: 'Joey',
    };
    const prompt = buildPreBattlePrompt(ctx);
    expect(prompt).toContain('Gardevoir');
    expect(prompt).toContain('Lv.38');
  });
});

// ── buildPostBattlePrompt ───────────────────────────────────────────────────

describe('buildPostBattlePrompt', () => {
  const baseCtx = {
    ...makeBattleContext(),
    trainerClass: 'Gym Leader',
    trainerName: 'Wattson',
  };

  it('generates a defeat line when player won', () => {
    const prompt = buildPostBattlePrompt(baseCtx, true);
    expect(prompt).toContain('just lost');
    expect(prompt).toContain('defeated');
    expect(prompt).toContain('Blaziken');
  });

  it('generates a victory line when player lost', () => {
    const prompt = buildPostBattlePrompt(baseCtx, false);
    expect(prompt).toContain('just beat');
    expect(prompt).toContain('come back stronger');
    expect(prompt).toContain('Gardevoir');
  });

  it('references both pokemon in win scenario', () => {
    const prompt = buildPostBattlePrompt(baseCtx, true);
    expect(prompt).toContain('Blaziken');
    expect(prompt).toContain('Gardevoir');
  });

  it('references both pokemon in loss scenario', () => {
    const prompt = buildPostBattlePrompt(baseCtx, false);
    expect(prompt).toContain('Blaziken');
    expect(prompt).toContain('Gardevoir');
  });
});

// ── buildBattleAIPrompt ─────────────────────────────────────────────────────

describe('buildBattleAIPrompt', () => {
  it('lists moves with indices', () => {
    const ctx = makeBattleContext({
      opponentPokemon: makeBattlePokemonSummary({
        speciesName: 'Alakazam',
        moves: [
          { id: 94, name: 'Psychic', pp: 10 },
          { id: 247, name: 'Shadow Ball', pp: 15 },
          { id: 85, name: 'Thunderbolt', pp: 15 },
          { id: 105, name: 'Recover', pp: 10 },
        ],
      }),
    });
    const prompt = buildBattleAIPrompt(ctx);
    expect(prompt).toContain('0: Psychic (10 PP)');
    expect(prompt).toContain('1: Shadow Ball (15 PP)');
    expect(prompt).toContain('2: Thunderbolt (15 PP)');
    expect(prompt).toContain('3: Recover (10 PP)');
  });

  it('includes stat stages when non-zero', () => {
    const ctx = makeBattleContext({
      opponentPokemon: makeBattlePokemonSummary({
        statStages: {
          attack: 2,
          defense: 0,
          speed: -1,
          spAttack: 0,
          spDefense: 0,
          accuracy: 0,
          evasion: 0,
        },
      }),
    });
    const prompt = buildBattleAIPrompt(ctx);
    expect(prompt).toContain('Your stat changes:');
    expect(prompt).toContain('attack +2');
    expect(prompt).toContain('speed -1');
  });

  it('omits stat changes line when all stages are zero', () => {
    const ctx = makeBattleContext();
    const prompt = buildBattleAIPrompt(ctx);
    expect(prompt).not.toContain('Your stat changes:');
  });

  it('includes opponent stat stages when non-zero', () => {
    const ctx = makeBattleContext({
      playerPokemon: makeBattlePokemonSummary({
        statStages: {
          attack: 0,
          defense: 1,
          speed: 0,
          spAttack: 0,
          spDefense: 0,
          accuracy: 0,
          evasion: 0,
        },
      }),
    });
    const prompt = buildBattleAIPrompt(ctx);
    expect(prompt).toContain('Opponent stat changes:');
    expect(prompt).toContain('defense +1');
  });

  it('shows wild pokemon context when no trainer class', () => {
    const ctx = makeBattleContext({ trainerClass: undefined });
    const prompt = buildBattleAIPrompt(ctx);
    expect(prompt).toContain('You are a wild Pokemon.');
  });

  it('shows trainer context when trainer class provided', () => {
    const ctx = makeBattleContext({ trainerClass: 'Gym Leader', trainerName: 'Brock' });
    const prompt = buildBattleAIPrompt(ctx);
    expect(prompt).toContain('controlled by a Gym Leader');
    expect(prompt).toContain('named Brock');
  });

  it('includes HP values for both pokemon', () => {
    const ctx = makeBattleContext({
      playerPokemon: makeBattlePokemonSummary({ hp: 80, maxHp: 120 }),
      opponentPokemon: makeBattlePokemonSummary({ hp: 50, maxHp: 100 }),
    });
    const prompt = buildBattleAIPrompt(ctx);
    expect(prompt).toContain('Your HP: 50/100');
    expect(prompt).toContain('Opponent HP: 80/120');
  });
});

// ── getTrainerIntelligence ──────────────────────────────────────────────────

describe('getTrainerIntelligence', () => {
  it('returns 5 for undefined trainer class', () => {
    expect(getTrainerIntelligence(undefined)).toBe(5);
  });

  it('returns 2 for Youngster', () => {
    expect(getTrainerIntelligence('Youngster')).toBe(2);
  });

  it('returns 8 for Ace Trainer', () => {
    expect(getTrainerIntelligence('Ace Trainer')).toBe(8);
  });

  it('returns 10 for Champion', () => {
    expect(getTrainerIntelligence('Champion')).toBe(10);
  });

  it('returns 9 for Elite Four', () => {
    expect(getTrainerIntelligence('Elite Four')).toBe(9);
  });

  it('returns 8 for Gym Leader', () => {
    expect(getTrainerIntelligence('Gym Leader')).toBe(8);
  });

  it('returns 5 for unknown trainer class', () => {
    expect(getTrainerIntelligence('Team Magma Grunt')).toBe(5);
  });

  it('is case-insensitive', () => {
    expect(getTrainerIntelligence('ACE TRAINER')).toBe(8);
    expect(getTrainerIntelligence('champion')).toBe(10);
  });
});

// ── buildBattleAISystemPrompt ───────────────────────────────────────────────

describe('buildBattleAISystemPrompt', () => {
  it('includes intelligence level', () => {
    const prompt = buildBattleAISystemPrompt('Youngster');
    expect(prompt).toContain('Intelligence level: 2/10');
  });

  it('includes suboptimal hint for low intelligence', () => {
    const prompt = buildBattleAISystemPrompt('Youngster');
    expect(prompt).toContain('suboptimal');
  });

  it('does not include suboptimal hint for high intelligence', () => {
    const prompt = buildBattleAISystemPrompt('Champion');
    expect(prompt).not.toContain('suboptimal');
  });

  it('includes optimal play instructions for high intelligence', () => {
    const prompt = buildBattleAISystemPrompt('Ace Trainer');
    expect(prompt).toContain('optimally');
    expect(prompt).toContain('type advantages');
  });

  it('includes prediction instructions for elite-level intelligence', () => {
    const prompt = buildBattleAISystemPrompt('Elite Four');
    expect(prompt).toContain('predict switches');
    expect(prompt).toContain('win at all costs');
  });

  it('does not include prediction for mid-level intelligence', () => {
    const prompt = buildBattleAISystemPrompt('Hiker');
    expect(prompt).not.toContain('predict switches');
  });

  it('always includes move index instruction', () => {
    const prompt = buildBattleAISystemPrompt();
    expect(prompt).toContain('single digit (0, 1, 2, or 3)');
  });
});
