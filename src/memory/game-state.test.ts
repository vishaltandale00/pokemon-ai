import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryReader } from './reader';
import { encodeGen3Text } from './gen3-text';
import {
  readGameState,
  readBattlePokemon,
  readDialogueText,
  getSubstructOrder,
} from './game-state';
import {
  IWRAM_SAVEBLOCK2_PTR,
  IWRAM_SAVEBLOCK1_PTR,
  SB2_PLAYER_NAME,
  SB2_BADGES,
  SB1_PLAYER_X,
  SB1_PLAYER_Y,
  SB1_LOCATION_MAP_NUM,
  SB1_LOCATION_MAP_GROUP,
  SB1_PARTY_COUNT,
  SB1_PARTY_DATA,
  MON_SIZE,
  MON_PERSONALITY,
  MON_OT_ID,
  MON_NICKNAME,
  MON_LEVEL,
  MON_HP,
  MON_MAX_HP,
  MON_STATUS,
  EWRAM_BATTLE_TYPE_FLAGS,
  EWRAM_BATTLE_OUTCOME,
  EWRAM_FIELD_MESSAGE_BOX_MODE,
  FIELD_MESSAGE_BOX_HIDDEN,
  FIELD_MESSAGE_BOX_NORMAL,
  EWRAM_BATTLE_MONS,
  BATTLE_MON_SIZE,
  BATTLE_MON,
  EWRAM_STRING_VAR4,
} from './addresses';

// ── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Create a mock MemoryReader backed by a sparse Map<number, number> (byte-level).
 * This avoids allocating a 64MB+ buffer for GBA address space.
 */
function createMockReader() {
  const memory = new Map<number, number>();

  const reader = new MemoryReader();

  // Helper to write a u8
  function writeU8(addr: number, value: number) {
    memory.set(addr, value & 0xFF);
  }

  // Helper to write a u16 (little-endian)
  function writeU16(addr: number, value: number) {
    memory.set(addr, value & 0xFF);
    memory.set(addr + 1, (value >> 8) & 0xFF);
  }

  // Helper to write a u32 (little-endian)
  function writeU32(addr: number, value: number) {
    memory.set(addr, value & 0xFF);
    memory.set(addr + 1, (value >> 8) & 0xFF);
    memory.set(addr + 2, (value >> 16) & 0xFF);
    memory.set(addr + 3, (value >> 24) & 0xFF);
  }

  // Helper to write a byte array
  function writeBytes(addr: number, data: Uint8Array | number[]) {
    for (let i = 0; i < data.length; i++) {
      memory.set(addr + i, data[i]);
    }
  }

  // Mock the reader methods to use our sparse map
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

  vi.spyOn(reader, 'readBytes').mockImplementation((addr: number, length: number) => {
    const result = new Uint8Array(length);
    for (let i = 0; i < length; i++) {
      result[i] = memory.get(addr + i) ?? 0;
    }
    return result;
  });

  vi.spyOn(reader, 'readPointer').mockImplementation((addr: number) => {
    const b0 = memory.get(addr) ?? 0;
    const b1 = memory.get(addr + 1) ?? 0;
    const b2 = memory.get(addr + 2) ?? 0;
    const b3 = memory.get(addr + 3) ?? 0;
    return (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0;
  });

  return { reader, memory, writeU8, writeU16, writeU32, writeBytes };
}

/**
 * Write encrypted party Pokemon substructure data.
 * The 4 sub-blocks (Growth, Attacks, EVs, Misc) are reordered by personality % 24
 * and XOR encrypted with (personality ^ otId).
 */
function writePartyPokemonSubstructs(
  writeU32Fn: (addr: number, value: number) => void,
  baseAddr: number,
  personality: number,
  otId: number,
  opts: {
    species: number;
    move1?: number;
    move2?: number;
    move3?: number;
    move4?: number;
    pp1?: number;
    pp2?: number;
    pp3?: number;
    pp4?: number;
    isEgg?: boolean;
  },
) {
  const encKey = personality ^ otId;
  const order = getSubstructOrder(personality % 24);

  // Build the 4 sub-blocks as arrays of 3 u32 each (12 bytes)
  // Growth (id=0): [species | heldItem, experience, ppBonuses | friendship]
  const growth = [opts.species & 0xFFFF, 0, 0];
  // Attacks (id=1): [move1 | move2, move3 | move4, pp1 | pp2 | pp3 | pp4]
  const m1 = opts.move1 ?? 0;
  const m2 = opts.move2 ?? 0;
  const m3 = opts.move3 ?? 0;
  const m4 = opts.move4 ?? 0;
  const attacks = [
    (m1 & 0xFFFF) | ((m2 & 0xFFFF) << 16),
    (m3 & 0xFFFF) | ((m4 & 0xFFFF) << 16),
    ((opts.pp1 ?? 0) & 0xFF) |
      (((opts.pp2 ?? 0) & 0xFF) << 8) |
      (((opts.pp3 ?? 0) & 0xFF) << 16) |
      (((opts.pp4 ?? 0) & 0xFF) << 24),
  ];
  // EVs (id=2): all zeros for tests
  const evs = [0, 0, 0];
  // Misc (id=3): bit 30 = isEgg
  const misc = [opts.isEgg ? 0x40000000 : 0, 0, 0];

  const subBlocks = [growth, attacks, evs, misc];

  // Write the 12 u32 values in the order determined by personality
  const substructBase = baseAddr + 32;
  for (let slot = 0; slot < 4; slot++) {
    const blockId = order[slot]; // which block goes in this slot
    const block = subBlocks[blockId];
    for (let w = 0; w < 3; w++) {
      // Encrypt with XOR key, then write as unsigned
      const encrypted = (block[w] ^ encKey) >>> 0;
      writeU32Fn(substructBase + slot * 12 + w * 4, encrypted);
    }
  }
}

// ── Test constants ───────────────────────────────────────────────────────────

// Fake EWRAM pointers for SaveBlocks
const FAKE_SB2_PTR = 0x02020000;
const FAKE_SB1_PTR = 0x02025000;

// ── Tests ────────────────────────────────────────────────────────────────────

describe('getSubstructOrder', () => {
  it('returns GAEM for index 0', () => {
    expect(getSubstructOrder(0)).toEqual([0, 1, 2, 3]);
  });

  it('returns GAME for index 1', () => {
    expect(getSubstructOrder(1)).toEqual([0, 1, 3, 2]);
  });

  it('returns MEAG for index 23', () => {
    expect(getSubstructOrder(23)).toEqual([3, 2, 1, 0]);
  });

  it('returns all 24 orders with unique permutations', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 24; i++) {
      const order = getSubstructOrder(i);
      expect(order).toHaveLength(4);
      // Each order must contain exactly {0,1,2,3}
      expect([...order].sort()).toEqual([0, 1, 2, 3]);
      const key = order.join(',');
      expect(seen.has(key)).toBe(false);
      seen.add(key);
    }
    expect(seen.size).toBe(24);
  });

  it('falls back to GAEM for out-of-range index', () => {
    expect(getSubstructOrder(99)).toEqual([0, 1, 2, 3]);
  });
});

describe('readGameState', () => {
  let mock: ReturnType<typeof createMockReader>;

  beforeEach(() => {
    mock = createMockReader();

    // Set up SaveBlock pointers in IWRAM
    mock.writeU32(IWRAM_SAVEBLOCK2_PTR, FAKE_SB2_PTR);
    mock.writeU32(IWRAM_SAVEBLOCK1_PTR, FAKE_SB1_PTR);

    // Default: not in battle, no dialogue
    mock.writeU32(EWRAM_BATTLE_TYPE_FLAGS, 0);
    mock.writeU8(EWRAM_BATTLE_OUTCOME, 0);
    mock.writeU8(EWRAM_FIELD_MESSAGE_BOX_MODE, FIELD_MESSAGE_BOX_HIDDEN);
  });

  it('reads player name from SaveBlock2', () => {
    // Write "RED" in Gen3 encoding
    const encoded = encodeGen3Text('RED', 8);
    mock.writeBytes(FAKE_SB2_PTR + SB2_PLAYER_NAME, encoded);

    const state = readGameState(mock.reader);
    expect(state.playerName).toBe('RED');
  });

  it('reads map location from SaveBlock1', () => {
    mock.writeU8(FAKE_SB1_PTR + SB1_LOCATION_MAP_GROUP, 3);
    mock.writeU8(FAKE_SB1_PTR + SB1_LOCATION_MAP_NUM, 7);
    mock.writeU16(FAKE_SB1_PTR + SB1_PLAYER_X, 42);
    mock.writeU16(FAKE_SB1_PTR + SB1_PLAYER_Y, 99);

    // Need a player name so decoding doesn't crash
    mock.writeBytes(FAKE_SB2_PTR + SB2_PLAYER_NAME, [0xFF]);

    const state = readGameState(mock.reader);
    expect(state.mapGroup).toBe(3);
    expect(state.mapNumber).toBe(7);
    expect(state.playerX).toBe(42);
    expect(state.playerY).toBe(99);
  });

  it('reads a party with one Pokemon', () => {
    mock.writeBytes(FAKE_SB2_PTR + SB2_PLAYER_NAME, [0xFF]);

    // Party count = 1
    mock.writeU8(FAKE_SB1_PTR + SB1_PARTY_COUNT, 1);

    const monAddr = FAKE_SB1_PTR + SB1_PARTY_DATA;
    const personality = 0x00000000; // personality 0 => order GAEM, nature Hardy (0%25=0)
    const otId = 0x00000000;

    mock.writeU32(monAddr + MON_PERSONALITY, personality);
    mock.writeU32(monAddr + MON_OT_ID, otId);
    // Nickname: terminator = empty (will be cleared if it matches uppercased species name)
    mock.writeBytes(monAddr + MON_NICKNAME, [0xFF, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    mock.writeU8(monAddr + MON_LEVEL, 5);
    mock.writeU16(monAddr + MON_HP, 20);
    mock.writeU16(monAddr + MON_MAX_HP, 20);
    mock.writeU32(monAddr + MON_STATUS, 0);

    // Gen 3 internal species IDs differ from National Dex numbers.
    // Treecko's internal ID is 277, not 252.
    writePartyPokemonSubstructs(mock.writeU32, monAddr, personality, otId, {
      species: 277, // Treecko (internal Gen 3 ID)
      move1: 1,     // Pound
      pp1: 35,
    });

    const state = readGameState(mock.reader);
    expect(state.partyCount).toBe(1);
    expect(state.party).toHaveLength(1);

    const mon = state.party[0];
    expect(mon.species).toBe(277);
    expect(mon.speciesName).toBe('Treecko');
    expect(mon.level).toBe(5);
    expect(mon.hp).toBe(20);
    expect(mon.maxHp).toBe(20);
    expect(mon.nature).toBe('Hardy');
    expect(mon.isEgg).toBe(false);
    expect(mon.moves).toHaveLength(1);
    expect(mon.moves[0].id).toBe(1);
    expect(mon.moves[0].name).toBe('Pound');
    expect(mon.moves[0].pp).toBe(35);
  });

  it('reads a party with multiple Pokemon', () => {
    mock.writeBytes(FAKE_SB2_PTR + SB2_PLAYER_NAME, [0xFF]);
    mock.writeU8(FAKE_SB1_PTR + SB1_PARTY_COUNT, 3);

    const speciesList = [277, 25, 6]; // Treecko (internal=277), Pikachu, Charizard
    const levels = [5, 25, 50];

    for (let i = 0; i < 3; i++) {
      const monAddr = FAKE_SB1_PTR + SB1_PARTY_DATA + i * MON_SIZE;
      const personality = i; // simple personalities
      const otId = 0x00000000;

      mock.writeU32(monAddr + MON_PERSONALITY, personality);
      mock.writeU32(monAddr + MON_OT_ID, otId);
      mock.writeBytes(monAddr + MON_NICKNAME, [0xFF, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
      mock.writeU8(monAddr + MON_LEVEL, levels[i]);
      mock.writeU16(monAddr + MON_HP, 50 + i * 50);
      mock.writeU16(monAddr + MON_MAX_HP, 50 + i * 50);
      mock.writeU32(monAddr + MON_STATUS, 0);

      writePartyPokemonSubstructs(mock.writeU32, monAddr, personality, otId, {
        species: speciesList[i],
        move1: 1,
        pp1: 35,
      });
    }

    const state = readGameState(mock.reader);
    expect(state.partyCount).toBe(3);
    expect(state.party).toHaveLength(3);
    expect(state.party[0].speciesName).toBe('Treecko');
    expect(state.party[1].speciesName).toBe('Pikachu');
    expect(state.party[2].speciesName).toBe('Charizard');
    expect(state.party[0].level).toBe(5);
    expect(state.party[1].level).toBe(25);
    expect(state.party[2].level).toBe(50);
  });

  it('caps party at 6 even if partyCount is higher', () => {
    mock.writeBytes(FAKE_SB2_PTR + SB2_PLAYER_NAME, [0xFF]);
    mock.writeU8(FAKE_SB1_PTR + SB1_PARTY_COUNT, 10); // corrupt value

    // Only write 6 valid Pokemon
    for (let i = 0; i < 6; i++) {
      const monAddr = FAKE_SB1_PTR + SB1_PARTY_DATA + i * MON_SIZE;
      const personality = 0;
      const otId = 0;
      mock.writeU32(monAddr + MON_PERSONALITY, personality);
      mock.writeU32(monAddr + MON_OT_ID, otId);
      mock.writeBytes(monAddr + MON_NICKNAME, [0xFF, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
      mock.writeU8(monAddr + MON_LEVEL, 5);
      mock.writeU16(monAddr + MON_HP, 20);
      mock.writeU16(monAddr + MON_MAX_HP, 20);
      mock.writeU32(monAddr + MON_STATUS, 0);
      writePartyPokemonSubstructs(mock.writeU32, monAddr, personality, otId, {
        species: 1, // Bulbasaur
        move1: 1,
        pp1: 35,
      });
    }

    const state = readGameState(mock.reader);
    // Should read at most 6, not 10
    expect(state.party.length).toBeLessThanOrEqual(6);
  });
});

describe('badges bitfield counting', () => {
  let mock: ReturnType<typeof createMockReader>;

  beforeEach(() => {
    mock = createMockReader();
    mock.writeU32(IWRAM_SAVEBLOCK2_PTR, FAKE_SB2_PTR);
    mock.writeU32(IWRAM_SAVEBLOCK1_PTR, FAKE_SB1_PTR);
    mock.writeBytes(FAKE_SB2_PTR + SB2_PLAYER_NAME, [0xFF]);
    mock.writeU32(EWRAM_BATTLE_TYPE_FLAGS, 0);
    mock.writeU8(EWRAM_BATTLE_OUTCOME, 0);
    mock.writeU8(EWRAM_FIELD_MESSAGE_BOX_MODE, FIELD_MESSAGE_BOX_HIDDEN);
  });

  it('returns 0 badges when no bits set', () => {
    mock.writeU16(FAKE_SB2_PTR + SB2_BADGES, 0b00000000);
    const state = readGameState(mock.reader);
    expect(state.badges).toBe(0);
  });

  it('returns 1 badge for first bit set', () => {
    mock.writeU16(FAKE_SB2_PTR + SB2_BADGES, 0b00000001);
    const state = readGameState(mock.reader);
    expect(state.badges).toBe(1);
  });

  it('returns 3 badges for three bits set', () => {
    mock.writeU16(FAKE_SB2_PTR + SB2_BADGES, 0b00010011); // bits 0, 1, 4
    const state = readGameState(mock.reader);
    expect(state.badges).toBe(3);
  });

  it('returns 8 badges for all bits set', () => {
    mock.writeU16(FAKE_SB2_PTR + SB2_BADGES, 0b11111111);
    const state = readGameState(mock.reader);
    expect(state.badges).toBe(8);
  });
});

describe('battle state detection', () => {
  let mock: ReturnType<typeof createMockReader>;

  beforeEach(() => {
    mock = createMockReader();
    mock.writeU32(IWRAM_SAVEBLOCK2_PTR, FAKE_SB2_PTR);
    mock.writeU32(IWRAM_SAVEBLOCK1_PTR, FAKE_SB1_PTR);
    mock.writeBytes(FAKE_SB2_PTR + SB2_PLAYER_NAME, [0xFF]);
    mock.writeU8(EWRAM_FIELD_MESSAGE_BOX_MODE, FIELD_MESSAGE_BOX_HIDDEN);
  });

  it('detects not in battle when battle type flags are 0', () => {
    mock.writeU32(EWRAM_BATTLE_TYPE_FLAGS, 0);
    mock.writeU8(EWRAM_BATTLE_OUTCOME, 0);
    const state = readGameState(mock.reader);
    expect(state.isInBattle).toBe(false);
    expect(state.battleOutcome).toBe(0);
  });

  it('detects in battle when battle type flags are non-zero', () => {
    mock.writeU32(EWRAM_BATTLE_TYPE_FLAGS, 0x00000001); // wild battle flag
    mock.writeU8(EWRAM_BATTLE_OUTCOME, 0);
    const state = readGameState(mock.reader);
    expect(state.isInBattle).toBe(true);
  });

  it('reads battle outcome value', () => {
    mock.writeU32(EWRAM_BATTLE_TYPE_FLAGS, 0x00000001);
    mock.writeU8(EWRAM_BATTLE_OUTCOME, 1); // B_OUTCOME_WON
    const state = readGameState(mock.reader);
    expect(state.battleOutcome).toBe(1);
  });
});

describe('dialogue state detection', () => {
  let mock: ReturnType<typeof createMockReader>;

  beforeEach(() => {
    mock = createMockReader();
    mock.writeU32(IWRAM_SAVEBLOCK2_PTR, FAKE_SB2_PTR);
    mock.writeU32(IWRAM_SAVEBLOCK1_PTR, FAKE_SB1_PTR);
    mock.writeBytes(FAKE_SB2_PTR + SB2_PLAYER_NAME, [0xFF]);
    mock.writeU32(EWRAM_BATTLE_TYPE_FLAGS, 0);
    mock.writeU8(EWRAM_BATTLE_OUTCOME, 0);
  });

  it('detects no dialogue when message box is hidden', () => {
    mock.writeU8(EWRAM_FIELD_MESSAGE_BOX_MODE, FIELD_MESSAGE_BOX_HIDDEN);
    const state = readGameState(mock.reader);
    expect(state.dialogueActive).toBe(false);
  });

  it('detects dialogue active when message box is normal', () => {
    mock.writeU8(EWRAM_FIELD_MESSAGE_BOX_MODE, FIELD_MESSAGE_BOX_NORMAL);
    const state = readGameState(mock.reader);
    expect(state.dialogueActive).toBe(true);
  });

  it('detects dialogue active for any non-hidden mode', () => {
    mock.writeU8(EWRAM_FIELD_MESSAGE_BOX_MODE, 3); // AUTO_SCROLL
    const state = readGameState(mock.reader);
    expect(state.dialogueActive).toBe(true);
  });
});

describe('readBattlePokemon', () => {
  let mock: ReturnType<typeof createMockReader>;

  beforeEach(() => {
    mock = createMockReader();
  });

  it('returns null for species 0 (empty slot)', () => {
    // species defaults to 0 in our sparse map
    const result = readBattlePokemon(mock.reader, 0);
    expect(result).toBeNull();
  });

  it('reads battle Pokemon with stats and moves', () => {
    const base = EWRAM_BATTLE_MONS + 0 * BATTLE_MON_SIZE; // battler 0

    mock.writeU16(base + BATTLE_MON.SPECIES, 6); // Charizard
    mock.writeU16(base + BATTLE_MON.ATTACK, 84);
    mock.writeU16(base + BATTLE_MON.DEFENSE, 78);
    mock.writeU16(base + BATTLE_MON.SPEED, 100);
    mock.writeU16(base + BATTLE_MON.SP_ATTACK, 109);
    mock.writeU16(base + BATTLE_MON.SP_DEFENSE, 85);

    mock.writeU16(base + BATTLE_MON.MOVE1, 7);  // Fire Punch
    mock.writeU16(base + BATTLE_MON.MOVE2, 53); // Flamethrower
    mock.writeU16(base + BATTLE_MON.MOVE3, 0);  // empty
    mock.writeU16(base + BATTLE_MON.MOVE4, 0);  // empty
    mock.writeU8(base + BATTLE_MON.PP1, 15);
    mock.writeU8(base + BATTLE_MON.PP2, 10);

    mock.writeU16(base + BATTLE_MON.HP, 200);
    mock.writeU16(base + BATTLE_MON.MAX_HP, 266);
    mock.writeU8(base + BATTLE_MON.LEVEL, 50);
    mock.writeU32(base + BATTLE_MON.STATUS1, 0);

    // Nickname: "ZARD" in Gen3
    const nameBytes = encodeGen3Text('ZARD', 10);
    mock.writeBytes(base + BATTLE_MON.NICKNAME, nameBytes);

    // Stat stages: all neutral (6)
    for (let i = 0; i < 7; i++) {
      mock.writeU8(base + BATTLE_MON.STAT_STAGES + i, 6);
    }

    const mon = readBattlePokemon(mock.reader, 0);
    expect(mon).not.toBeNull();
    expect(mon!.species).toBe(6);
    expect(mon!.speciesName).toBe('Charizard');
    expect(mon!.level).toBe(50);
    expect(mon!.hp).toBe(200);
    expect(mon!.maxHp).toBe(266);
    expect(mon!.attack).toBe(84);
    expect(mon!.defense).toBe(78);
    expect(mon!.speed).toBe(100);
    expect(mon!.spAttack).toBe(109);
    expect(mon!.spDefense).toBe(85);
    expect(mon!.moves).toHaveLength(2);
    expect(mon!.moves[0].name).toBe('Fire Punch');
    expect(mon!.moves[0].pp).toBe(15);
    expect(mon!.moves[1].pp).toBe(10);
  });

  it('reads stat stages correctly (boosted and debuffed)', () => {
    const base = EWRAM_BATTLE_MONS + 0 * BATTLE_MON_SIZE;

    mock.writeU16(base + BATTLE_MON.SPECIES, 25); // Pikachu
    mock.writeU16(base + BATTLE_MON.ATTACK, 55);
    mock.writeU16(base + BATTLE_MON.DEFENSE, 40);
    mock.writeU16(base + BATTLE_MON.SPEED, 90);
    mock.writeU16(base + BATTLE_MON.SP_ATTACK, 50);
    mock.writeU16(base + BATTLE_MON.SP_DEFENSE, 50);
    mock.writeU16(base + BATTLE_MON.MOVE1, 85); // Thunderbolt
    mock.writeU8(base + BATTLE_MON.PP1, 15);
    mock.writeU16(base + BATTLE_MON.HP, 70);
    mock.writeU16(base + BATTLE_MON.MAX_HP, 70);
    mock.writeU8(base + BATTLE_MON.LEVEL, 30);
    mock.writeU32(base + BATTLE_MON.STATUS1, 0);
    mock.writeBytes(base + BATTLE_MON.NICKNAME, encodeGen3Text('PIKA', 10));

    // Stat stages: attack +2, defense -1, speed +1, rest neutral
    mock.writeU8(base + BATTLE_MON.STAT_STAGES + 0, 8);  // attack: 8-6 = +2
    mock.writeU8(base + BATTLE_MON.STAT_STAGES + 1, 5);  // defense: 5-6 = -1
    mock.writeU8(base + BATTLE_MON.STAT_STAGES + 2, 7);  // speed: 7-6 = +1
    mock.writeU8(base + BATTLE_MON.STAT_STAGES + 3, 6);  // spAtk: 6-6 = 0
    mock.writeU8(base + BATTLE_MON.STAT_STAGES + 4, 6);  // spDef: 6-6 = 0
    mock.writeU8(base + BATTLE_MON.STAT_STAGES + 5, 6);  // accuracy: 0
    mock.writeU8(base + BATTLE_MON.STAT_STAGES + 6, 6);  // evasion: 0

    const mon = readBattlePokemon(mock.reader, 0);
    expect(mon).not.toBeNull();
    expect(mon!.statStages.attack).toBe(2);
    expect(mon!.statStages.defense).toBe(-1);
    expect(mon!.statStages.speed).toBe(1);
    expect(mon!.statStages.spAttack).toBe(0);
    expect(mon!.statStages.spDefense).toBe(0);
    expect(mon!.statStages.accuracy).toBe(0);
    expect(mon!.statStages.evasion).toBe(0);
  });

  it('reads battle Pokemon at different battler indices', () => {
    // Write a Pokemon at battler index 1 (opponent in singles)
    const base = EWRAM_BATTLE_MONS + 1 * BATTLE_MON_SIZE;

    mock.writeU16(base + BATTLE_MON.SPECIES, 150); // Mewtwo
    mock.writeU16(base + BATTLE_MON.ATTACK, 110);
    mock.writeU16(base + BATTLE_MON.DEFENSE, 90);
    mock.writeU16(base + BATTLE_MON.SPEED, 130);
    mock.writeU16(base + BATTLE_MON.SP_ATTACK, 154);
    mock.writeU16(base + BATTLE_MON.SP_DEFENSE, 90);
    mock.writeU16(base + BATTLE_MON.MOVE1, 94); // Psychic
    mock.writeU8(base + BATTLE_MON.PP1, 10);
    mock.writeU16(base + BATTLE_MON.HP, 300);
    mock.writeU16(base + BATTLE_MON.MAX_HP, 322);
    mock.writeU8(base + BATTLE_MON.LEVEL, 70);
    mock.writeU32(base + BATTLE_MON.STATUS1, 0);
    mock.writeBytes(base + BATTLE_MON.NICKNAME, encodeGen3Text('MEWTWO', 10));
    for (let i = 0; i < 7; i++) {
      mock.writeU8(base + BATTLE_MON.STAT_STAGES + i, 6);
    }

    // Battler 0 should be empty
    expect(readBattlePokemon(mock.reader, 0)).toBeNull();

    // Battler 1 should have Mewtwo
    const mon = readBattlePokemon(mock.reader, 1);
    expect(mon).not.toBeNull();
    expect(mon!.speciesName).toBe('Mewtwo');
    expect(mon!.level).toBe(70);
  });
});

describe('readDialogueText', () => {
  let mock: ReturnType<typeof createMockReader>;

  beforeEach(() => {
    mock = createMockReader();
  });

  it('reads and decodes Gen3 text from gStringVar4', () => {
    const encoded = encodeGen3Text('Hello World!');
    mock.writeBytes(EWRAM_STRING_VAR4, encoded);

    const text = readDialogueText(mock.reader);
    expect(text).toBe('Hello World!');
  });

  it('returns empty string when buffer starts with terminator', () => {
    mock.writeU8(EWRAM_STRING_VAR4, 0xFF); // EOS terminator

    const text = readDialogueText(mock.reader);
    expect(text).toBe('');
  });

  it('reads text truncated at terminator within the buffer', () => {
    const encoded = encodeGen3Text('Short');
    mock.writeBytes(EWRAM_STRING_VAR4, encoded);
    // The rest of the buffer is 0x00 (space in Gen3), but the terminator in the encoded
    // text stops decoding.

    const text = readDialogueText(mock.reader);
    expect(text).toBe('Short');
  });
});
