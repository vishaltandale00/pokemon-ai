// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryReader } from '../memory/reader';
import { BattleMonitor } from './battle-monitor';
import type { BattlePokemonSummary } from '../memory/pokemon-data';
import * as ADDR from '../memory/addresses';

// Mock the game-state module so we control readBattlePokemon
vi.mock('../memory/game-state', () => ({
  readBattlePokemon: vi.fn(),
}));

import { readBattlePokemon } from '../memory/game-state';
const mockReadBattlePokemon = vi.mocked(readBattlePokemon);

// ── Helpers ──────────────────────────────────────────────────────────────────

function createMockReader() {
  const memory = new Map<number, number>();
  const reader = new MemoryReader();

  function writeU8(addr: number, value: number) {
    memory.set(addr, value & 0xFF);
  }

  function writeU16(addr: number, value: number) {
    memory.set(addr, value & 0xFF);
    memory.set(addr + 1, (value >> 8) & 0xFF);
  }

  function writeU32(addr: number, value: number) {
    memory.set(addr, value & 0xFF);
    memory.set(addr + 1, (value >> 8) & 0xFF);
    memory.set(addr + 2, (value >> 16) & 0xFF);
    memory.set(addr + 3, (value >> 24) & 0xFF);
  }

  vi.spyOn(reader, 'isAttached').mockReturnValue(true);
  vi.spyOn(reader, 'isCalibrated').mockReturnValue(true);

  vi.spyOn(reader, 'readU8').mockImplementation((addr: number) => {
    return memory.get(addr) ?? 0;
  });

  vi.spyOn(reader, 'readU16').mockImplementation((addr: number) => {
    const lo = memory.get(addr) ?? 0;
    const hi = memory.get(addr + 1) ?? 0;
    return lo | (hi << 8);
  });

  vi.spyOn(reader, 'readU32').mockImplementation((addr: number) => {
    const b0 = memory.get(addr) ?? 0;
    const b1 = memory.get(addr + 1) ?? 0;
    const b2 = memory.get(addr + 2) ?? 0;
    const b3 = memory.get(addr + 3) ?? 0;
    return (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0;
  });

  return { reader, memory, writeU8, writeU16, writeU32 };
}

function makePokemon(overrides: Partial<BattlePokemonSummary> = {}): BattlePokemonSummary {
  return {
    species: 6,
    speciesName: 'Charizard',
    nickname: 'CHARIZARD',
    level: 50,
    hp: 150,
    maxHp: 150,
    moves: [
      { id: 53, name: 'Flamethrower', pp: 15 },
      { id: 58, name: 'Ice Beam', pp: 10 },
      { id: 89, name: 'Earthquake', pp: 10 },
      { id: 94, name: 'Psychic', pp: 10 },
    ],
    nature: 'Modest',
    isEgg: false,
    statusCondition: 0,
    attack: 130,
    defense: 110,
    speed: 150,
    spAttack: 180,
    spDefense: 130,
    statStages: { attack: 0, defense: 0, speed: 0, spAttack: 0, spDefense: 0, accuracy: 0, evasion: 0 },
    ...overrides,
  };
}

// ── Tests ────────────────────────────────────────────────────────────────────

describe('BattleMonitor', () => {
  let mock: ReturnType<typeof createMockReader>;
  let monitor: BattleMonitor;

  beforeEach(() => {
    vi.clearAllMocks();
    mock = createMockReader();
    monitor = new BattleMonitor(mock.reader);

    // Default: no battle
    mock.writeU32(ADDR.EWRAM_BATTLE_TYPE_FLAGS, 0);
    mock.writeU8(ADDR.EWRAM_BATTLE_OUTCOME, 0);
  });

  // 1. Returns 'none' when not attached
  it('returns none when reader is not attached', () => {
    vi.spyOn(mock.reader, 'isAttached').mockReturnValue(false);

    const event = monitor.poll();
    expect(event).toEqual({ type: 'none' });
  });

  it('returns none when reader is not calibrated', () => {
    vi.spyOn(mock.reader, 'isCalibrated').mockReturnValue(false);

    const event = monitor.poll();
    expect(event).toEqual({ type: 'none' });
  });

  // 2. Detects battle_started (trainer battle)
  it('detects battle_started for trainer battle', () => {
    const playerMon = makePokemon({ species: 6, speciesName: 'Charizard', hp: 150, maxHp: 150 });
    const opponentMon = makePokemon({ species: 3, speciesName: 'Venusaur', hp: 120, maxHp: 120 });
    mockReadBattlePokemon.mockImplementation((_, idx) => idx === 0 ? playerMon : opponentMon);

    // Set trainer battle flags (0x08 = BATTLE_TYPE_TRAINER)
    mock.writeU32(ADDR.EWRAM_BATTLE_TYPE_FLAGS, 0x08);
    mock.writeU16(ADDR.EWRAM_TRAINER_BATTLE_OPP_A, 42);

    const event = monitor.poll();
    expect(event).toEqual({
      type: 'battle_started',
      isTrainerBattle: true,
      trainerId: 42,
    });
  });

  // 3. Detects battle_started (wild battle)
  it('detects battle_started for wild battle', () => {
    const playerMon = makePokemon({ species: 6, speciesName: 'Charizard', hp: 150, maxHp: 150 });
    const opponentMon = makePokemon({ species: 25, speciesName: 'Pikachu', hp: 55, maxHp: 55 });
    mockReadBattlePokemon.mockImplementation((_, idx) => idx === 0 ? playerMon : opponentMon);

    // Wild battle: flags set but no trainer flag (0x08)
    mock.writeU32(ADDR.EWRAM_BATTLE_TYPE_FLAGS, 0x04);

    const event = monitor.poll();
    expect(event).toEqual({
      type: 'battle_started',
      isTrainerBattle: false,
      trainerId: 0,
    });
  });

  // 4. Detects battle_ended with outcome
  it('detects battle_ended with outcome', () => {
    const playerMon = makePokemon();
    const opponentMon = makePokemon({ species: 3, speciesName: 'Venusaur' });
    mockReadBattlePokemon.mockImplementation((_, idx) => idx === 0 ? playerMon : opponentMon);

    // Start a battle first
    mock.writeU32(ADDR.EWRAM_BATTLE_TYPE_FLAGS, 0x04);
    monitor.poll(); // battle_started

    // Set outcome mid-battle
    mock.writeU8(ADDR.EWRAM_BATTLE_OUTCOME, ADDR.B_OUTCOME.WON);
    monitor.poll(); // outcome tracked but not emitted

    // End the battle
    mock.writeU32(ADDR.EWRAM_BATTLE_TYPE_FLAGS, 0);
    const event = monitor.poll();
    expect(event).toEqual({
      type: 'battle_ended',
      outcome: ADDR.B_OUTCOME.WON,
    });
  });

  // 5. Detects pokemon_fainted (player side)
  it('detects pokemon_fainted on player side', () => {
    const playerMon = makePokemon({ species: 6, speciesName: 'Charizard', hp: 150, maxHp: 150 });
    const opponentMon = makePokemon({ species: 3, speciesName: 'Venusaur', hp: 120, maxHp: 120 });
    mockReadBattlePokemon.mockImplementation((_, idx) => idx === 0 ? playerMon : opponentMon);

    // Start battle
    mock.writeU32(ADDR.EWRAM_BATTLE_TYPE_FLAGS, 0x04);
    monitor.poll(); // battle_started

    // Player pokemon faints
    playerMon.hp = 0;
    const event = monitor.poll();
    expect(event).toEqual({
      type: 'pokemon_fainted',
      side: 'player',
      pokemon: 'Charizard',
    });
  });

  // 6. Detects pokemon_fainted (opponent side)
  it('detects pokemon_fainted on opponent side', () => {
    const playerMon = makePokemon({ species: 6, speciesName: 'Charizard', hp: 150, maxHp: 150 });
    const opponentMon = makePokemon({ species: 3, speciesName: 'Venusaur', hp: 120, maxHp: 120 });
    mockReadBattlePokemon.mockImplementation((_, idx) => idx === 0 ? playerMon : opponentMon);

    // Start battle
    mock.writeU32(ADDR.EWRAM_BATTLE_TYPE_FLAGS, 0x04);
    monitor.poll(); // battle_started

    // Opponent pokemon faints
    opponentMon.hp = 0;
    const event = monitor.poll();
    expect(event).toEqual({
      type: 'pokemon_fainted',
      side: 'opponent',
      pokemon: 'Venusaur',
    });
  });

  // 7. Detects hp_changed
  it('detects hp_changed on player side', () => {
    const playerMon = makePokemon({ species: 6, speciesName: 'Charizard', hp: 150, maxHp: 150 });
    const opponentMon = makePokemon({ species: 3, speciesName: 'Venusaur', hp: 120, maxHp: 120 });
    mockReadBattlePokemon.mockImplementation((_, idx) => idx === 0 ? playerMon : opponentMon);

    // Start battle
    mock.writeU32(ADDR.EWRAM_BATTLE_TYPE_FLAGS, 0x04);
    monitor.poll(); // battle_started

    // Player takes damage
    playerMon.hp = 100;
    const event = monitor.poll();
    expect(event).toEqual({
      type: 'hp_changed',
      side: 'player',
      pokemon: 'Charizard',
      from: 150,
      to: 100,
      maxHp: 150,
    });
  });

  it('detects hp_changed on opponent side', () => {
    const playerMon = makePokemon({ species: 6, speciesName: 'Charizard', hp: 150, maxHp: 150 });
    const opponentMon = makePokemon({ species: 3, speciesName: 'Venusaur', hp: 120, maxHp: 120 });
    mockReadBattlePokemon.mockImplementation((_, idx) => idx === 0 ? playerMon : opponentMon);

    // Start battle
    mock.writeU32(ADDR.EWRAM_BATTLE_TYPE_FLAGS, 0x04);
    monitor.poll(); // battle_started

    // Opponent takes damage
    opponentMon.hp = 80;
    const event = monitor.poll();
    expect(event).toEqual({
      type: 'hp_changed',
      side: 'opponent',
      pokemon: 'Venusaur',
      from: 120,
      to: 80,
      maxHp: 120,
    });
  });

  // 8. Detects pokemon_switched
  it('detects pokemon_switched on player side', () => {
    const playerMon = makePokemon({ species: 6, speciesName: 'Charizard', hp: 150, maxHp: 150 });
    const opponentMon = makePokemon({ species: 3, speciesName: 'Venusaur', hp: 120, maxHp: 120 });
    mockReadBattlePokemon.mockImplementation((_, idx) => idx === 0 ? playerMon : opponentMon);

    // Start battle
    mock.writeU32(ADDR.EWRAM_BATTLE_TYPE_FLAGS, 0x04);
    monitor.poll(); // battle_started

    // Player switches to Blastoise
    playerMon.species = 9;
    playerMon.speciesName = 'Blastoise';
    playerMon.hp = 140;
    playerMon.maxHp = 140;

    const event = monitor.poll();
    expect(event).toEqual({
      type: 'pokemon_switched',
      side: 'player',
      pokemon: 'Blastoise',
    });
  });

  it('detects pokemon_switched on opponent side', () => {
    const playerMon = makePokemon({ species: 6, speciesName: 'Charizard', hp: 150, maxHp: 150 });
    const opponentMon = makePokemon({ species: 3, speciesName: 'Venusaur', hp: 120, maxHp: 120 });
    mockReadBattlePokemon.mockImplementation((_, idx) => idx === 0 ? playerMon : opponentMon);

    // Start battle
    mock.writeU32(ADDR.EWRAM_BATTLE_TYPE_FLAGS, 0x04);
    monitor.poll(); // battle_started

    // Opponent switches to Alakazam
    opponentMon.species = 65;
    opponentMon.speciesName = 'Alakazam';
    opponentMon.hp = 90;
    opponentMon.maxHp = 90;

    const event = monitor.poll();
    expect(event).toEqual({
      type: 'pokemon_switched',
      side: 'opponent',
      pokemon: 'Alakazam',
    });
  });

  // 9. isInBattle tracks correctly
  it('isInBattle tracks battle lifecycle', () => {
    const playerMon = makePokemon();
    const opponentMon = makePokemon({ species: 3, speciesName: 'Venusaur' });
    mockReadBattlePokemon.mockImplementation((_, idx) => idx === 0 ? playerMon : opponentMon);

    expect(monitor.isInBattle).toBe(false);

    // Start battle
    mock.writeU32(ADDR.EWRAM_BATTLE_TYPE_FLAGS, 0x04);
    monitor.poll();
    expect(monitor.isInBattle).toBe(true);

    // End battle
    mock.writeU32(ADDR.EWRAM_BATTLE_TYPE_FLAGS, 0);
    monitor.poll();
    expect(monitor.isInBattle).toBe(false);
  });

  // 10. currentTrainerId set on trainer battle
  it('currentTrainerId is set on trainer battle', () => {
    const playerMon = makePokemon();
    const opponentMon = makePokemon({ species: 3, speciesName: 'Venusaur' });
    mockReadBattlePokemon.mockImplementation((_, idx) => idx === 0 ? playerMon : opponentMon);

    expect(monitor.currentTrainerId).toBe(0);
    expect(monitor.isTrainerBattle).toBe(false);

    // Start trainer battle
    mock.writeU32(ADDR.EWRAM_BATTLE_TYPE_FLAGS, 0x08);
    mock.writeU16(ADDR.EWRAM_TRAINER_BATTLE_OPP_A, 99);
    monitor.poll();

    expect(monitor.currentTrainerId).toBe(99);
    expect(monitor.isTrainerBattle).toBe(true);
  });

  // 11. reset() clears all state
  it('reset() clears all state', () => {
    const playerMon = makePokemon();
    const opponentMon = makePokemon({ species: 3, speciesName: 'Venusaur' });
    mockReadBattlePokemon.mockImplementation((_, idx) => idx === 0 ? playerMon : opponentMon);

    // Enter a battle
    mock.writeU32(ADDR.EWRAM_BATTLE_TYPE_FLAGS, 0x08);
    mock.writeU16(ADDR.EWRAM_TRAINER_BATTLE_OPP_A, 77);
    monitor.poll();

    expect(monitor.isInBattle).toBe(true);
    expect(monitor.currentTrainerId).toBe(77);
    expect(monitor.isTrainerBattle).toBe(true);

    // Reset
    monitor.reset();

    expect(monitor.isInBattle).toBe(false);
    expect(monitor.currentTrainerId).toBe(0);
    expect(monitor.isTrainerBattle).toBe(false);
  });

  // getPlayerPokemon / getOpponentPokemon
  it('getPlayerPokemon returns null when not in battle', () => {
    expect(monitor.getPlayerPokemon()).toBeNull();
  });

  it('getOpponentPokemon returns null when not in battle', () => {
    expect(monitor.getOpponentPokemon()).toBeNull();
  });

  it('getPlayerPokemon returns data during battle', () => {
    const playerMon = makePokemon({ species: 6, speciesName: 'Charizard' });
    const opponentMon = makePokemon({ species: 3, speciesName: 'Venusaur' });
    mockReadBattlePokemon.mockImplementation((_, idx) => idx === 0 ? playerMon : opponentMon);

    mock.writeU32(ADDR.EWRAM_BATTLE_TYPE_FLAGS, 0x04);
    monitor.poll(); // enter battle

    const result = monitor.getPlayerPokemon();
    expect(result).toEqual(playerMon);
  });

  it('getOpponentPokemon returns data during battle', () => {
    const playerMon = makePokemon({ species: 6, speciesName: 'Charizard' });
    const opponentMon = makePokemon({ species: 3, speciesName: 'Venusaur' });
    mockReadBattlePokemon.mockImplementation((_, idx) => idx === 0 ? playerMon : opponentMon);

    mock.writeU32(ADDR.EWRAM_BATTLE_TYPE_FLAGS, 0x04);
    monitor.poll(); // enter battle

    const result = monitor.getOpponentPokemon();
    expect(result).toEqual(opponentMon);
  });

  // Returns 'none' when no state change
  it('returns none when no state changes in battle', () => {
    const playerMon = makePokemon({ species: 6, speciesName: 'Charizard', hp: 150, maxHp: 150 });
    const opponentMon = makePokemon({ species: 3, speciesName: 'Venusaur', hp: 120, maxHp: 120 });
    mockReadBattlePokemon.mockImplementation((_, idx) => idx === 0 ? playerMon : opponentMon);

    mock.writeU32(ADDR.EWRAM_BATTLE_TYPE_FLAGS, 0x04);
    monitor.poll(); // battle_started

    // Poll again with no changes
    const event = monitor.poll();
    expect(event).toEqual({ type: 'none' });
  });
});
