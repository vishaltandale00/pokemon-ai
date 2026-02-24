/**
 * Tests for Pokemon data lookup tables and interfaces.
 *
 * Verifies that the static data extracted from pokeemerald is complete
 * and correctly mapped.
 */

import { describe, it, expect } from 'vitest';
import {
  SPECIES_NAMES,
  MOVE_NAMES,
  NATURE_NAMES,
  TYPE_NAMES,
  type PokemonSummary,
  type BattlePokemonSummary,
} from './pokemon-data';

// ─── SPECIES_NAMES ──────────────────────────────────────────────────────────

describe('SPECIES_NAMES', () => {
  it('has Bulbasaur at ID 1', () => {
    expect(SPECIES_NAMES[1]).toBe('Bulbasaur');
  });

  it('has Pikachu at ID 25', () => {
    expect(SPECIES_NAMES[25]).toBe('Pikachu');
  });

  it('has Torchic at ID 280', () => {
    expect(SPECIES_NAMES[280]).toBe('Torchic');
  });

  it('has Rayquaza at ID 406', () => {
    expect(SPECIES_NAMES[406]).toBe('Rayquaza');
  });

  it('has SPECIES_NONE mapped to "??????????"', () => {
    expect(SPECIES_NAMES[0]).toBe('??????????');
  });

  it('has special-case names correct', () => {
    expect(SPECIES_NAMES[29]).toBe('Nidoran♀');
    expect(SPECIES_NAMES[32]).toBe('Nidoran♂');
    expect(SPECIES_NAMES[83]).toBe("Farfetch'd");
    expect(SPECIES_NAMES[122]).toBe('Mr. Mime');
    expect(SPECIES_NAMES[250]).toBe('Ho-Oh');
    expect(SPECIES_NAMES[233]).toBe('Porygon2');
  });

  it('covers all Gen I Pokemon (1-151)', () => {
    for (let i = 1; i <= 151; i++) {
      expect(SPECIES_NAMES[i]).toBeDefined();
      expect(SPECIES_NAMES[i].length).toBeGreaterThan(0);
    }
  });

  it('covers all Gen II Pokemon (152-251)', () => {
    for (let i = 152; i <= 251; i++) {
      expect(SPECIES_NAMES[i]).toBeDefined();
      expect(SPECIES_NAMES[i].length).toBeGreaterThan(0);
    }
  });

  it('covers all Gen III Pokemon (277-411)', () => {
    for (let i = 277; i <= 411; i++) {
      expect(SPECIES_NAMES[i]).toBeDefined();
      expect(SPECIES_NAMES[i].length).toBeGreaterThan(0);
    }
  });

  it('has Egg at ID 412', () => {
    expect(SPECIES_NAMES[412]).toBe('Egg');
  });
});

// ─── MOVE_NAMES ─────────────────────────────────────────────────────────────

describe('MOVE_NAMES', () => {
  it('has Pound at ID 1', () => {
    expect(MOVE_NAMES[1]).toBe('Pound');
  });

  it('has Thunderbolt at ID 85', () => {
    expect(MOVE_NAMES[85]).toBe('Thunderbolt');
  });

  it('has Flamethrower at ID 53', () => {
    expect(MOVE_NAMES[53]).toBe('Flamethrower');
  });

  it('has MOVE_NONE mapped to "-"', () => {
    expect(MOVE_NAMES[0]).toBe('-');
  });

  it('has the last move Psycho Boost at ID 354', () => {
    expect(MOVE_NAMES[354]).toBe('Psycho Boost');
  });

  it('preserves in-game compound names', () => {
    expect(MOVE_NAMES[49]).toBe('SonicBoom');
    expect(MOVE_NAMES[61]).toBe('BubbleBeam');
    expect(MOVE_NAMES[76]).toBe('SolarBeam');
    expect(MOVE_NAMES[9]).toBe('ThunderPunch');
    expect(MOVE_NAMES[84]).toBe('ThunderShock');
    expect(MOVE_NAMES[120]).toBe('Selfdestruct');
    expect(MOVE_NAMES[223]).toBe('DynamicPunch');
    expect(MOVE_NAMES[245]).toBe('ExtremeSpeed');
    expect(MOVE_NAMES[246]).toBe('AncientPower');
  });

  it('preserves hyphenated names', () => {
    expect(MOVE_NAMES[28]).toBe('Sand-Attack');
    expect(MOVE_NAMES[38]).toBe('Double-Edge');
    expect(MOVE_NAMES[189]).toBe('Mud-Slap');
    expect(MOVE_NAMES[199]).toBe('Lock-On');
    expect(MOVE_NAMES[261]).toBe('Will-O-Wisp');
  });

  it('covers all 354 moves (IDs 1-354)', () => {
    for (let i = 1; i <= 354; i++) {
      expect(MOVE_NAMES[i]).toBeDefined();
      expect(MOVE_NAMES[i].length).toBeGreaterThan(0);
    }
  });
});

// ─── NATURE_NAMES ───────────────────────────────────────────────────────────

describe('NATURE_NAMES', () => {
  it('has exactly 25 entries', () => {
    expect(NATURE_NAMES).toHaveLength(25);
  });

  it('starts with Hardy (index 0)', () => {
    expect(NATURE_NAMES[0]).toBe('Hardy');
  });

  it('ends with Quirky (index 24)', () => {
    expect(NATURE_NAMES[24]).toBe('Quirky');
  });

  it('has Adamant at index 3', () => {
    expect(NATURE_NAMES[3]).toBe('Adamant');
  });

  it('has Jolly at index 13', () => {
    expect(NATURE_NAMES[13]).toBe('Jolly');
  });

  it('has Modest at index 15', () => {
    expect(NATURE_NAMES[15]).toBe('Modest');
  });

  it('has Timid at index 10', () => {
    expect(NATURE_NAMES[10]).toBe('Timid');
  });
});

// ─── TYPE_NAMES ─────────────────────────────────────────────────────────────

describe('TYPE_NAMES', () => {
  it('has exactly 18 entries', () => {
    expect(TYPE_NAMES).toHaveLength(18);
  });

  it('starts with Normal (index 0)', () => {
    expect(TYPE_NAMES[0]).toBe('Normal');
  });

  it('ends with Dark (index 17)', () => {
    expect(TYPE_NAMES[17]).toBe('Dark');
  });

  it('has the ??? type at index 9', () => {
    expect(TYPE_NAMES[9]).toBe('???');
  });

  it('has Fire at index 10', () => {
    expect(TYPE_NAMES[10]).toBe('Fire');
  });

  it('has Steel at index 8', () => {
    expect(TYPE_NAMES[8]).toBe('Steel');
  });

  it('has Dragon at index 16', () => {
    expect(TYPE_NAMES[16]).toBe('Dragon');
  });
});

// ─── Interface type-checking ────────────────────────────────────────────────

describe('PokemonSummary interface', () => {
  it('can be constructed with valid data', () => {
    const summary: PokemonSummary = {
      species: 25,
      speciesName: 'Pikachu',
      nickname: 'Sparky',
      level: 50,
      hp: 95,
      maxHp: 110,
      moves: [
        { id: 85, name: 'Thunderbolt', pp: 15 },
        { id: 98, name: 'Quick Attack', pp: 30 },
        { id: 231, name: 'Iron Tail', pp: 15 },
        { id: 87, name: 'Thunder', pp: 10 },
      ],
      nature: 'Hasty',
      isEgg: false,
      statusCondition: 0,
    };

    expect(summary.species).toBe(25);
    expect(summary.speciesName).toBe('Pikachu');
    expect(summary.moves).toHaveLength(4);
    expect(summary.isEgg).toBe(false);
  });
});

describe('BattlePokemonSummary interface', () => {
  it('can be constructed with valid battle data', () => {
    const battle: BattlePokemonSummary = {
      species: 6,
      speciesName: 'Charizard',
      nickname: 'Char',
      level: 100,
      hp: 297,
      maxHp: 297,
      moves: [
        { id: 53, name: 'Flamethrower', pp: 15 },
        { id: 89, name: 'Earthquake', pp: 10 },
        { id: 337, name: 'Dragon Claw', pp: 15 },
        { id: 19, name: 'Fly', pp: 15 },
      ],
      nature: 'Adamant',
      isEgg: false,
      statusCondition: 0,
      attack: 267,
      defense: 192,
      speed: 236,
      spAttack: 254,
      spDefense: 207,
      statStages: {
        attack: 0,
        defense: 0,
        speed: 0,
        spAttack: 0,
        spDefense: 0,
        accuracy: 0,
        evasion: 0,
      },
    };

    expect(battle.attack).toBe(267);
    expect(battle.statStages.attack).toBe(0);
    expect(battle.moves).toHaveLength(4);
  });
});
