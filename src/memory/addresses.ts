/**
 * Pokemon Emerald US v1.0 (SHA1: f3ae088181bf583e55daf962a92bb46f4f1d07b7)
 * Memory address constants derived from pret/pokeemerald decompilation.
 *
 * HOW TO GET THE EWRAM STATIC ADDRESSES:
 *   cd ~/ProjectsDev/pokeemerald
 *   make -j$(nproc)
 *   arm-none-eabi-nm -n pokeemerald.elf | grep -E "gStringVar|sTextPrinters|sFieldMessageBoxMode|sGlobalScriptContext"
 *
 * Addresses marked CALIBRATE_FROM_BUILD must be filled in from the above command.
 * Addresses marked KNOWN are confirmed from community documentation and are stable.
 */

// ─── GBA memory region bases ─────────────────────────────────────────────────

export const GBA_EWRAM_BASE  = 0x02000000; // 256 KB external work RAM
export const GBA_IWRAM_BASE  = 0x03000000; // 32 KB internal work RAM
export const GBA_ROM_BASE    = 0x08000000; // ROM (cartridge)
export const GBA_SRAM_BASE   = 0x0E000000; // Save RAM (32 KB)

export const GBA_EWRAM_SIZE  = 0x40000;    // 256 KB
export const GBA_IWRAM_SIZE  = 0x8000;     // 32 KB

// ─── ROM header offsets (from GBA_ROM_BASE) ──────────────────────────────────

export const ROM_TITLE_OFFSET       = 0xA0; // 12-byte ASCII game title
export const ROM_GAME_CODE_OFFSET   = 0xAC; // 4-byte game code: BPEE
export const ROM_HEADER_CHECKSUM    = 0xBD; // 1-byte header checksum

// Pokemon Emerald US signatures
export const EMERALD_GAME_TITLE = [
  0x50, 0x4F, 0x4B, 0x45, 0x4D, 0x4F, 0x4E, 0x20, 0x45, 0x4D, 0x45, 0x52,
]; // "POKEMON EMER"
export const EMERALD_GAME_CODE = [0x42, 0x50, 0x45, 0x45]; // "BPEE"

// ─── IWRAM addresses (KNOWN — from pokeemerald COMMON_DATA section) ──────────
// These are confirmed stable across all US Emerald v1.0 ROMs.

/** Pointer to SaveBlock2 (player/trainer data) in EWRAM. */
export const IWRAM_SAVEBLOCK2_PTR   = 0x03005D8C;

/** Pointer to SaveBlock1 (map, party, flags, vars) in EWRAM. */
export const IWRAM_SAVEBLOCK1_PTR   = 0x03005D90;

// Offsets from GBA_IWRAM_BASE for faster arithmetic
export const IWRAM_OFFSET_SAVEBLOCK2_PTR = IWRAM_SAVEBLOCK2_PTR - GBA_IWRAM_BASE; // 0x5D8C
export const IWRAM_OFFSET_SAVEBLOCK1_PTR = IWRAM_SAVEBLOCK1_PTR - GBA_IWRAM_BASE; // 0x5D90

// ─── SaveBlock2 struct offsets (from include/global.h) ───────────────────────
// These are byte offsets within the SaveBlock2 struct.

export const SB2_PLAYER_NAME        = 0x00; // u8[8] — Gen3 encoded player name
export const SB2_PLAYER_GENDER      = 0x08; // u8    — 0=MALE, 1=FEMALE
export const SB2_TRAINER_ID         = 0x0A; // u8[4] — 4-byte trainer ID
export const SB2_BADGES             = 0x28; // The badge bitfield (check pokeemerald for exact offset)

// ─── SaveBlock1 struct offsets (from include/global.h line 984) ──────────────

export const SB1_PLAYER_X           = 0x00; // s16 — player x coordinate (SaveBlock1.pos.x)
export const SB1_PLAYER_Y           = 0x02; // s16 — player y coordinate (SaveBlock1.pos.y)
export const SB1_LOCATION_MAP_GROUP = 0x04; // u8  — current map group (SaveBlock1.location.mapGroup)
export const SB1_LOCATION_MAP_NUM   = 0x05; // u8  — current map number (SaveBlock1.location.mapNum)
export const SB1_PARTY_COUNT        = 0x234; // u8 — party size (0-6)
export const SB1_PARTY_DATA         = 0x238; // Pokemon[6] — party Pokemon structs

// ─── Pokemon struct offsets (Gen III, from bulbapedia) ───────────────────────
// Each Pokemon is 100 bytes (0x64). Data is XOR encrypted with personality+OT_ID.

export const MON_SIZE               = 0x64; // bytes per Pokemon struct
export const MON_PERSONALITY        = 0x00; // u32
export const MON_OT_ID              = 0x04; // u32
export const MON_NICKNAME           = 0x08; // u8[10] — Gen3 encoded
export const MON_LANGUAGE           = 0x12; // u8
export const MON_LEVEL              = 0x54; // u8 (in battle stats sub-struct)
export const MON_HP                 = 0x56; // u16 current HP
export const MON_MAX_HP             = 0x58; // u16 max HP
export const MON_STATUS             = 0x50; // u32 status condition

// ─── EWRAM static addresses — CALIBRATE_FROM_BUILD ───────────────────────────
// These MUST be filled in from the pokeemerald build output.
// Run: arm-none-eabi-nm -n pokeemerald.elf | grep "gStringVar\|sTextPrinters\|sFieldMessageBoxMode"
//
// Example expected output (addresses will vary slightly by build):
//   02034b28 B gStringVar1
//   02034c28 B gStringVar2
//   02034d28 B gStringVar3
//   02034e28 B gStringVar4
//   0203426c b sFieldMessageBoxMode    (note: lowercase = static/file-local)
//   02034688 b sTextPrinters

/** Address of gStringVar4[0x3E8] — the dialogue text injection target. */
export const EWRAM_STRING_VAR4: number = 0x02034E28; // gStringVar4 (from nm: 02034e28 B gStringVar4)

/** Address of sFieldMessageBoxMode — 1-byte field message box state. */
export const EWRAM_FIELD_MESSAGE_BOX_MODE: number = 0x0203426C; // sFieldMessageBoxMode (from nm: 0203426c b sFieldMessageBoxMode)

/** Address of sTextPrinters[32] — text printer array (each entry is 0x22 bytes). */
export const EWRAM_TEXT_PRINTERS: number = 0x02034688; // sTextPrinters (from nm: 02034688 b sTextPrinters)

/** Address of sGlobalScriptContext — script execution state. */
export const EWRAM_GLOBAL_SCRIPT_CONTEXT: number = 0x00000000; // TODO: get from pokeemerald build (unused currently)

// ─── Struct size constants ────────────────────────────────────────────────────

export const TEXT_PRINTER_SIZE      = 0x22; // sizeof(TextPrinter)
export const SCRIPT_CONTEXT_SIZE    = 0x70; // sizeof(ScriptContext)
export const STRING_VAR4_SIZE       = 0x3E8; // 1000 bytes

// ─── TextPrinter struct offsets (from include/text.h) ────────────────────────
// These are byte offsets within a TextPrinter (starts with TextPrinterTemplate).

export const TP_CURRENT_CHAR        = 0x00; // u32 pointer — current text position
export const TP_WINDOW_ID           = 0x04; // u8
export const TP_FONT_ID             = 0x05; // u8
export const TP_X                   = 0x06; // u8
export const TP_Y                   = 0x07; // u8
export const TP_CURRENT_X           = 0x08; // u8
export const TP_CURRENT_Y           = 0x09; // u8
export const TP_ACTIVE              = 0x1B; // u8 — 1 when printer is active
export const TP_STATE               = 0x1C; // u8 — RENDER_STATE_*
export const TP_TEXT_SPEED          = 0x1D; // u8

// ─── Field message box mode values (from src/field_message_box.c) ────────────

export const FIELD_MESSAGE_BOX_HIDDEN     = 0;
export const FIELD_MESSAGE_BOX_UNUSED     = 1;
export const FIELD_MESSAGE_BOX_NORMAL     = 2;
export const FIELD_MESSAGE_BOX_AUTO_SCROLL = 3;

// ─── Gen3 text control bytes (from charmap.txt) ──────────────────────────────

export const GEN3_SPACE             = 0x00;
export const GEN3_NEWLINE           = 0xFE; // '\n' in scripts
export const GEN3_PARAGRAPH         = 0xFB; // '\p' — new paragraph / wait
export const GEN3_SCROLL            = 0xFA; // '\l' — scroll up
export const GEN3_TERMINATOR        = 0xFF; // end of string ($ in charmap.txt)
export const GEN3_PLAYER_NAME       = [0xFD, 0x01]; // ${PLAYER} placeholder

// Textbox limits (35 chars × 2 lines per box)
export const TEXTBOX_CHARS_PER_LINE = 35;
export const TEXTBOX_LINES_PER_BOX  = 2;

// ─── Battle system addresses (Pokemon Emerald US v1.0) ───────────────────────

export const EWRAM_BATTLE_MONS = 0x02024084;        // gBattleMons[4] - active battlers
export const EWRAM_BATTLE_OUTCOME = 0x02024474;      // gBattleOutcome
export const EWRAM_BATTLE_TYPE_FLAGS = 0x02022FEC;    // gBattleTypeFlags
export const EWRAM_TRAINER_BATTLE_OPP_A = 0x020386AE; // gTrainerBattleOpponent_A
export const EWRAM_ENEMY_PARTY = 0x0202402C;          // gEnemyParty[6]
export const EWRAM_PLAYER_PARTY = 0x020244EC;         // gPlayerParty[6]
export const EWRAM_AI_THINKING_STRUCT = 0x02024478;   // AI_THINKING_STRUCT

// Battle mon struct layout (each gBattleMons entry is 0x58 = 88 bytes)
export const BATTLE_MON_SIZE = 0x58;
export const BATTLE_MON = {
  SPECIES: 0x00,       // u16
  ATTACK: 0x02,        // u16
  DEFENSE: 0x04,       // u16
  SPEED: 0x06,         // u16
  SP_ATTACK: 0x08,     // u16
  SP_DEFENSE: 0x0A,    // u16
  MOVE1: 0x0C,         // u16
  MOVE2: 0x0E,         // u16
  MOVE3: 0x10,         // u16
  MOVE4: 0x12,         // u16
  PP1: 0x24,           // u8
  PP2: 0x25,           // u8
  PP3: 0x26,           // u8
  PP4: 0x27,           // u8
  HP: 0x28,            // u16
  MAX_HP: 0x2C,        // u16
  LEVEL: 0x2A,         // u8
  STATUS1: 0x4C,       // u32
  STATUS2: 0x50,       // u32
  STAT_STAGES: 0x18,   // u8[8] (attack, defense, speed, spAtk, spDef, accuracy, evasion)
  NICKNAME: 0x30,      // u8[POKEMON_NAME_LENGTH + 1]
};

// Battle outcome values
export const B_OUTCOME = {
  NONE: 0,
  WON: 1,
  LOST: 2,
  DRAW: 3,
  RAN: 4,
  PLAYER_TELEPORTED: 5,
  MON_FLED: 6,
  CAUGHT: 7,
  NO_SAFARI_BALLS: 8,
  FORFEITED: 9,
  MON_TELEPORTED: 10,
  LINK_BATTLE_RAN: 128,
};
