import { MemoryReader } from './reader';
import { decodeGen3Text } from './gen3-text';
import { SPECIES_NAMES, MOVE_NAMES, NATURE_NAMES } from './pokemon-data';
import type { PokemonSummary, BattlePokemonSummary } from './pokemon-data';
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
  EWRAM_BATTLE_MONS,
  BATTLE_MON_SIZE,
  BATTLE_MON,
  EWRAM_STRING_VAR4,
  STRING_VAR4_SIZE,
} from './addresses';

export interface GameState {
  playerName: string;
  badges: number;
  mapGroup: number;
  mapNumber: number;
  playerX: number;
  playerY: number;
  partyCount: number;
  party: PokemonSummary[];
  isInBattle: boolean;
  battleOutcome: number;
  dialogueActive: boolean;
}

/**
 * Read the full game state from memory.
 * This is called each frame (or on demand) to get the current state.
 */
export function readGameState(reader: MemoryReader): GameState {
  // Read SaveBlock2 pointer from IWRAM
  const sb2Ptr = reader.readPointer(IWRAM_SAVEBLOCK2_PTR);
  // Read SaveBlock1 pointer from IWRAM
  const sb1Ptr = reader.readPointer(IWRAM_SAVEBLOCK1_PTR);

  // Player name (8 bytes, Gen3 encoded)
  const nameBytes = reader.readBytes(sb2Ptr + SB2_PLAYER_NAME, 8);
  const playerName = decodeGen3Text(nameBytes);

  // Badges (u16 bitfield — each bit represents one badge)
  const badgeBits = reader.readU16(sb2Ptr + SB2_BADGES);
  let badges = 0;
  for (let i = 0; i < 8; i++) {
    if (badgeBits & (1 << i)) badges++;
  }

  // Map location
  const mapGroup = reader.readU8(sb1Ptr + SB1_LOCATION_MAP_GROUP);
  const mapNumber = reader.readU8(sb1Ptr + SB1_LOCATION_MAP_NUM);
  const playerX = reader.readU16(sb1Ptr + SB1_PLAYER_X);
  const playerY = reader.readU16(sb1Ptr + SB1_PLAYER_Y);

  // Party
  const partyCount = reader.readU8(sb1Ptr + SB1_PARTY_COUNT);
  const party: PokemonSummary[] = [];
  const partyBase = sb1Ptr + SB1_PARTY_DATA;

  for (let i = 0; i < Math.min(partyCount, 6); i++) {
    const pokemon = readPartyPokemon(reader, partyBase + i * MON_SIZE);
    if (pokemon && pokemon.species > 0) {
      party.push(pokemon);
    }
  }

  // Battle state
  const battleTypeFlags = reader.readU32(EWRAM_BATTLE_TYPE_FLAGS);
  const isInBattle = battleTypeFlags !== 0;
  const battleOutcome = reader.readU8(EWRAM_BATTLE_OUTCOME);

  // Dialogue state
  const messageBoxMode = reader.readU8(EWRAM_FIELD_MESSAGE_BOX_MODE);
  const dialogueActive = messageBoxMode !== FIELD_MESSAGE_BOX_HIDDEN;

  return {
    playerName,
    badges,
    mapGroup,
    mapNumber,
    playerX,
    playerY,
    partyCount,
    party,
    isInBattle,
    battleOutcome,
    dialogueActive,
  };
}

/**
 * Read a single party Pokemon from the save data.
 * Pokemon are stored in the "party format" which includes:
 * - 48 bytes header (personality, OT ID, nickname, etc.)
 * - 48 bytes data (substructures, encrypted with personality XOR OT ID)
 * - 4 status fields (level, HP, etc. — unencrypted)
 */
function readPartyPokemon(reader: MemoryReader, addr: number): PokemonSummary | null {
  const personality = reader.readU32(addr + MON_PERSONALITY);
  const otId = reader.readU32(addr + MON_OT_ID);

  // Nickname (10 bytes Gen3 encoded)
  const nicknameBytes = reader.readBytes(addr + MON_NICKNAME, 10);
  const nickname = decodeGen3Text(nicknameBytes);

  // Level, HP from the unencrypted party fields (after the encrypted substructures)
  const level = reader.readU8(addr + MON_LEVEL);
  const hp = reader.readU16(addr + MON_HP);
  const maxHp = reader.readU16(addr + MON_MAX_HP);
  const statusCondition = reader.readU32(addr + MON_STATUS);

  // Species and moves are in the encrypted substructure.
  // The encryption key is personality XOR otId.
  const encryptionKey = personality ^ otId;

  // The 48 bytes of substructure data start at offset 32
  const substructBase = addr + 32;
  // Read all 48 bytes of substructure (encrypted) as 12 u32 words
  const subData = new Uint32Array(12);
  for (let i = 0; i < 12; i++) {
    subData[i] = reader.readU32(substructBase + i * 4) ^ encryptionKey;
  }

  // The substructure order is determined by personality % 24
  // There are 4 substructures (Growth, Attacks, EVs/Condition, Misc), each 12 bytes (3 u32s)
  const substructOrder = getSubstructOrder(personality % 24);

  // Growth substructure contains species, held item, experience
  const growthIdx = substructOrder.indexOf(0); // 0 = Growth
  const growthBase = growthIdx * 3; // each sub is 3 u32s (12 bytes)
  const species = subData[growthBase] & 0xFFFF;

  // Attacks substructure contains 4 moves and 4 PP values
  const attackIdx = substructOrder.indexOf(1); // 1 = Attacks
  const attackBase = attackIdx * 3;
  const move1 = subData[attackBase] & 0xFFFF;
  const move2 = (subData[attackBase] >> 16) & 0xFFFF;
  const move3 = subData[attackBase + 1] & 0xFFFF;
  const move4 = (subData[attackBase + 1] >> 16) & 0xFFFF;
  const pp1 = subData[attackBase + 2] & 0xFF;
  const pp2 = (subData[attackBase + 2] >> 8) & 0xFF;
  const pp3 = (subData[attackBase + 2] >> 16) & 0xFF;
  const pp4 = (subData[attackBase + 2] >> 24) & 0xFF;

  // Nature is derived from personality % 25
  const nature = personality % 25;

  // Check if egg (from misc substructure, bit 30 of the first word)
  const miscIdx = substructOrder.indexOf(3); // 3 = Misc
  const miscBase = miscIdx * 3;
  const miscData0 = subData[miscBase];
  const isEgg = (miscData0 & 0x40000000) !== 0;

  const speciesName = SPECIES_NAMES[species] || `Pokemon #${species}`;
  const moves = [
    { id: move1, name: MOVE_NAMES[move1] || `Move #${move1}`, pp: pp1 },
    { id: move2, name: MOVE_NAMES[move2] || `Move #${move2}`, pp: pp2 },
    { id: move3, name: MOVE_NAMES[move3] || `Move #${move3}`, pp: pp3 },
    { id: move4, name: MOVE_NAMES[move4] || `Move #${move4}`, pp: pp4 },
  ].filter(m => m.id !== 0); // filter out empty move slots

  return {
    species,
    speciesName,
    nickname: nickname === speciesName.toUpperCase() ? '' : nickname,
    level,
    hp,
    maxHp,
    moves,
    nature: NATURE_NAMES[nature] || 'Hardy',
    isEgg,
    statusCondition,
  };
}

/**
 * Read a battle Pokemon from gBattleMons.
 * These are in a simpler format — unencrypted, directly readable.
 */
export function readBattlePokemon(reader: MemoryReader, battlerIndex: number): BattlePokemonSummary | null {
  const base = EWRAM_BATTLE_MONS + battlerIndex * BATTLE_MON_SIZE;

  const species = reader.readU16(base + BATTLE_MON.SPECIES);
  if (species === 0) return null;

  const attack = reader.readU16(base + BATTLE_MON.ATTACK);
  const defense = reader.readU16(base + BATTLE_MON.DEFENSE);
  const speed = reader.readU16(base + BATTLE_MON.SPEED);
  const spAttack = reader.readU16(base + BATTLE_MON.SP_ATTACK);
  const spDefense = reader.readU16(base + BATTLE_MON.SP_DEFENSE);

  const move1 = reader.readU16(base + BATTLE_MON.MOVE1);
  const move2 = reader.readU16(base + BATTLE_MON.MOVE2);
  const move3 = reader.readU16(base + BATTLE_MON.MOVE3);
  const move4 = reader.readU16(base + BATTLE_MON.MOVE4);
  const pp1 = reader.readU8(base + BATTLE_MON.PP1);
  const pp2 = reader.readU8(base + BATTLE_MON.PP2);
  const pp3 = reader.readU8(base + BATTLE_MON.PP3);
  const pp4 = reader.readU8(base + BATTLE_MON.PP4);

  const hp = reader.readU16(base + BATTLE_MON.HP);
  const maxHp = reader.readU16(base + BATTLE_MON.MAX_HP);
  const level = reader.readU8(base + BATTLE_MON.LEVEL);
  const status1 = reader.readU32(base + BATTLE_MON.STATUS1);

  const nicknameBytes = reader.readBytes(base + BATTLE_MON.NICKNAME, 10);
  const nickname = decodeGen3Text(nicknameBytes);

  // Stat stages (7 values: atk, def, spd, spAtk, spDef, acc, evasion)
  // Stored as u8 values where 6 = neutral, 0 = -6, 12 = +6
  const stageBase = base + BATTLE_MON.STAT_STAGES;
  const readStage = (offset: number) => reader.readU8(stageBase + offset) - 6;

  const speciesName = SPECIES_NAMES[species] || `Pokemon #${species}`;
  const moves = [
    { id: move1, name: MOVE_NAMES[move1] || `Move #${move1}`, pp: pp1 },
    { id: move2, name: MOVE_NAMES[move2] || `Move #${move2}`, pp: pp2 },
    { id: move3, name: MOVE_NAMES[move3] || `Move #${move3}`, pp: pp3 },
    { id: move4, name: MOVE_NAMES[move4] || `Move #${move4}`, pp: pp4 },
  ].filter(m => m.id !== 0);

  return {
    species,
    speciesName,
    nickname,
    level,
    hp,
    maxHp,
    moves,
    nature: '', // not stored in battle struct
    isEgg: false,
    statusCondition: status1,
    attack,
    defense,
    speed,
    spAttack,
    spDefense,
    statStages: {
      attack: readStage(0),
      defense: readStage(1),
      speed: readStage(2),
      spAttack: readStage(3),
      spDefense: readStage(4),
      accuracy: readStage(5),
      evasion: readStage(6),
    },
  };
}

/**
 * Read the current dialogue text from gStringVar4.
 */
export function readDialogueText(reader: MemoryReader): string {
  const bytes = reader.readBytes(EWRAM_STRING_VAR4, STRING_VAR4_SIZE);
  return decodeGen3Text(bytes);
}

// Substructure order lookup table for Gen3 Pokemon data.
// personality % 24 determines the order of the 4 substructures:
// G=Growth(0), A=Attacks(1), E=EVs(2), M=Misc(3)
export function getSubstructOrder(index: number): number[] {
  const orders: number[][] = [
    [0, 1, 2, 3], // GAEM
    [0, 1, 3, 2], // GAME
    [0, 2, 1, 3], // GEAM
    [0, 2, 3, 1], // GEMA
    [0, 3, 1, 2], // GMAE
    [0, 3, 2, 1], // GMEA
    [1, 0, 2, 3], // AGEM
    [1, 0, 3, 2], // AGME
    [1, 2, 0, 3], // AEGM
    [1, 2, 3, 0], // AEMG
    [1, 3, 0, 2], // AMGE
    [1, 3, 2, 0], // AMEG
    [2, 0, 1, 3], // EGAM
    [2, 0, 3, 1], // EGMA
    [2, 1, 0, 3], // EAGM
    [2, 1, 3, 0], // EAMG
    [2, 3, 0, 1], // EMGA
    [2, 3, 1, 0], // EMAG
    [3, 0, 1, 2], // MGAE
    [3, 0, 2, 1], // MGEA
    [3, 1, 0, 2], // MAGE
    [3, 1, 2, 0], // MAEG
    [3, 2, 0, 1], // MEGA
    [3, 2, 1, 0], // MEAG
  ];
  return orders[index] || orders[0];
}
