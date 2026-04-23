/**
 * Memory reader/writer for the mGBA WASM emulator.
 * Provides typed read/write access to GBA memory regions via the Emscripten heap.
 *
 * mGBA maps each GBA memory region (ROM, EWRAM, IWRAM) into separate buffers
 * within its WASM heap. Each region may have a different offset from the GBA
 * address to the WASM heap index. We calibrate each region independently.
 */

import {
  EWRAM_BATTLE_OUTCOME,
  EWRAM_BATTLE_TYPE_FLAGS,
  EWRAM_FIELD_MESSAGE_BOX_MODE,
  EWRAM_PLAYER_PARTY,
  IWRAM_SAVEBLOCK1_PTR,
  IWRAM_SAVEBLOCK2_PTR,
  SB1_LOCATION_MAP_GROUP,
  SB1_LOCATION_MAP_NUM,
  SB1_PARTY_COUNT,
  SB1_PARTY_DATA,
  SB1_PLAYER_X,
  SB1_PLAYER_Y,
  SB2_PLAYER_GENDER,
  SB2_TRAINER_ID,
  MON_SIZE,
  MON_LEVEL,
  MON_HP,
  MON_MAX_HP,
  MON_OT_ID,
  MON_PERSONALITY,
} from './addresses';

export interface EmulatorMemory {
  HEAPU8: Uint8Array;
  HEAPU16: Uint16Array;
  HEAPU32: Uint32Array;
}

export type CalibrationStartMode = 'continue' | 'new';

export interface CalibrationOptions {
  expectedStartMode?: CalibrationStartMode;
  minScore?: number;
}

export interface CalibrationCandidateDiagnostics {
  ewramOffset: number;
  iwramOffset: number;
  score: number;
  reason: string;
  partyCount: number;
  hasLikelyName: boolean;
  trainerIdNonZero: boolean;
  hasSaveBlockParty: boolean;
  hasGlobalParty: boolean;
  mapGroup: number;
  mapNumber: number;
  battleActive: boolean;
  temporalConsistent: boolean;
  temporalReason: string;
}

export interface CalibrationDiagnostics {
  romOffset: number;
  ewramOffset: number;
  iwramOffset: number;
  selectedScore: number;
  expectedStartMode: CalibrationStartMode;
  minScore: number;
  topCandidates: CalibrationCandidateDiagnostics[];
  failureReason?: string;
}

// GBA memory region boundaries
const ROM_START   = 0x08000000;
const EWRAM_START = 0x02000000;
const EWRAM_END   = 0x02040000; // 256KB
const IWRAM_START = 0x03000000;
const IWRAM_END   = 0x03008000; // 32KB
const IWRAM_POKEMON_STORAGE_PTR = 0x03005D94; // gPokemonStoragePtr in Emerald

const VALID_FIELD_MESSAGE_MODES = new Set([0, 1, 2, 3]);
const VALID_BATTLE_OUTCOMES = new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 128]);
const MIN_SB1_SB2_DELTA = 0x800;
const MAX_SB1_SB2_DELTA = 0x20000;
const MIN_SB3_SB1_DELTA = 0x1000;
const MAX_SB3_SB1_DELTA = 0x30000;
const MAX_PLAUSIBLE_MAP_GROUP = 0x3f;
const MAX_PLAUSIBLE_MAP_NUM = 0x7f;
const HIGH_CONFIDENCE_COORD = 512;
const MAX_PLAUSIBLE_COORD = 2000;
const MIN_MON_LEVEL = 1;
const MAX_MON_LEVEL = 100;
const MAX_MON_HP = 999;
const MIN_CALIBRATION_SCORE = 8;
const TEMPORAL_SAMPLE_COUNT = 3;
const TEMPORAL_SAMPLE_DELAY_MS = 75;
const TOP_CANDIDATE_LIMIT = 5;

interface PartySanity {
  ok: boolean;
  score: number;
  reason?: string;
}

interface CandidateSignals {
  partyCount: number;
  hasLikelyName: boolean;
  trainerIdNonZero: boolean;
  hasSaveBlockParty: boolean;
  hasGlobalParty: boolean;
  mapGroup: number;
  mapNumber: number;
  battleActive: boolean;
}

interface ValidationResult {
  ok: boolean;
  score: number;
  reason: string;
  signals: CandidateSignals;
}

interface TemporalSample {
  mapGroup: number;
  mapNumber: number;
  partyCount: number;
  battleActive: boolean;
  fieldMessageMode: number;
  hasLikelyName: boolean;
  trainerIdNonZero: boolean;
}

interface TemporalValidation {
  ok: boolean;
  reason: string;
}

interface CandidateEvaluation {
  ewramOffset: number;
  iwramOffset: number;
  score: number;
  reason: string;
  signals: CandidateSignals;
  temporal: TemporalValidation;
}

/**
 * MemoryReader provides typed access to the GBA's memory-mapped address space
 * through the mGBA WASM emulator's Emscripten heap.
 *
 * GBA memory layout:
 * - 0x02000000-0x0203FFFF: EWRAM (256KB)
 * - 0x03000000-0x03007FFF: IWRAM (32KB)
 * - 0x08000000+: ROM
 *
 * Each region is calibrated independently since mGBA may place them
 * at different positions in the WASM heap.
 */
export class MemoryReader {
  private module: EmulatorMemory | null = null;
  private calibrated: boolean = false;
  private calibrationDiagnostics: CalibrationDiagnostics | null = null;

  // Per-region offsets: add to GBA address to get heap index
  private romOffset: number = 0;
  private ewramOffset: number = 0;
  private iwramOffset: number = 0;

  /**
   * Attach to the mGBA WASM module after initialization.
   * The module object must have HEAPU8, HEAPU16, HEAPU32.
   */
  attach(module: EmulatorMemory): void {
    this.module = module;
    this.calibrated = false;
    this.calibrationDiagnostics = null;
  }

  /**
   * Detach from the emulator module.
   */
  detach(): void {
    this.module = null;
    this.calibrated = false;
    this.romOffset = 0;
    this.ewramOffset = 0;
    this.iwramOffset = 0;
    this.calibrationDiagnostics = null;
  }

  isAttached(): boolean {
    return this.module !== null;
  }

  isCalibrated(): boolean {
    return this.calibrated;
  }

  /**
   * Calibrate by finding GBA memory regions within the WASM heap.
   *
   * Strategy:
   * 1. Find ROM by scanning for 'POKEMON EMER' signature at GBA 0x080000A0
   * 2. Try validated single-offset mapping (ROM/EWRAM/IWRAM contiguous)
   * 3. If that fails, locate IWRAM via SaveBlock pointers then locate EWRAM
   *    by validating candidate mappings against stable runtime invariants.
   *
   * Returns true only when all 3 regions are mapped with runtime validation.
   */
  calibrate(options?: CalibrationOptions): boolean {
    if (!this.module) return false;

    const expectedStartMode = options?.expectedStartMode ?? 'continue';
    const minScore = options?.minScore ?? MIN_CALIBRATION_SCORE;
    const heap = this.module.HEAPU8;
    this.calibrationDiagnostics = null;

    // Step 1: Find ROM via signature scan
    const romFound = this.findRom(heap);
    if (!romFound) {
      console.warn('[MemoryReader] ROM signature not found in WASM heap');
      this.setCalibrationFailure(expectedStartMode, minScore, 'ROM signature not found');
      return false;
    }

    console.log(`[MemoryReader] ROM found: heapSize=${heap.length}, romOffset=${this.romOffset}`);

    // Step 2: Try validated single-offset mapping first (fast path).
    if (this.tryValidatedMapping(heap, this.romOffset, this.romOffset, 'single-offset', expectedStartMode, minScore)) {
      return true;
    }

    // Step 3: Non-contiguous mapping path.
    console.log('[MemoryReader] Single-offset mapping failed validation, scanning per-region...');

    if (!this.findIwram(heap)) {
      console.error('[MemoryReader] Cannot locate IWRAM in WASM heap');
      this.setCalibrationFailure(expectedStartMode, minScore, 'Cannot locate IWRAM in WASM heap');
      return false;
    }
    console.log(`[MemoryReader] IWRAM offset: ${this.iwramOffset}`);

    const ewramSearch = this.findEwram(heap, expectedStartMode, minScore);
    if (!ewramSearch.ok) {
      console.error('[MemoryReader] Cannot locate EWRAM in WASM heap');
      this.setCalibrationFailure(
        expectedStartMode,
        minScore,
        ewramSearch.reason,
        ewramSearch.candidates,
      );
      return false;
    }
    this.ewramOffset = ewramSearch.selected.ewramOffset;
    console.log(`[MemoryReader] EWRAM offset: ${this.ewramOffset}`);

    const finalCheck = this.validateCalibrationOffsets(
      heap,
      this.ewramOffset,
      this.iwramOffset,
      expectedStartMode,
    );
    if (!finalCheck.ok) {
      console.error(`[MemoryReader] Final calibration validation failed: ${finalCheck.reason}`);
      this.setCalibrationFailure(
        expectedStartMode,
        minScore,
        `Final calibration validation failed: ${finalCheck.reason}`,
        ewramSearch.candidates,
      );
      return false;
    }
    if (finalCheck.score < minScore) {
      console.error(
        `[MemoryReader] Final calibration score too weak: ${finalCheck.score} (<${minScore})`,
      );
      this.setCalibrationFailure(
        expectedStartMode,
        minScore,
        `Final calibration score too weak: ${finalCheck.score} (<${minScore})`,
        ewramSearch.candidates,
      );
      return false;
    }

    this.calibrated = true;
    this.calibrationDiagnostics = {
      romOffset: this.romOffset,
      ewramOffset: this.ewramOffset,
      iwramOffset: this.iwramOffset,
      selectedScore: finalCheck.score,
      expectedStartMode,
      minScore,
      topCandidates: ewramSearch.candidates.map((candidate) =>
        this.toCandidateDiagnostics(candidate),
      ),
    };
    console.log(`[MemoryReader] Calibration success (score=${finalCheck.score})`);
    return true;
  }

  /**
   * Manually set the offset for all regions (for testing or known configurations).
   */
  setOffset(offset: number): void {
    this.romOffset = offset;
    this.ewramOffset = offset;
    this.iwramOffset = offset;
    this.calibrated = true;
  }

  /**
   * Get calibration info for debugging.
   */
  getCalibrationInfo(): { romOffset: number; ewramOffset: number; iwramOffset: number } {
    return {
      romOffset: this.romOffset,
      ewramOffset: this.ewramOffset,
      iwramOffset: this.iwramOffset,
    };
  }

  getCalibrationDiagnostics(): CalibrationDiagnostics | null {
    return this.calibrationDiagnostics;
  }

  /**
   * Convert a GBA address to a WASM heap index using the appropriate region offset.
   */
  private toHeapIndex(gbaAddr: number): number {
    if (gbaAddr >= ROM_START) {
      return gbaAddr + this.romOffset;
    } else if (gbaAddr >= IWRAM_START && gbaAddr < IWRAM_END) {
      return gbaAddr + this.iwramOffset;
    } else if (gbaAddr >= EWRAM_START && gbaAddr < EWRAM_END) {
      return gbaAddr + this.ewramOffset;
    }
    // Fallback: use EWRAM offset for unknown regions
    return gbaAddr + this.ewramOffset;
  }

  // ── Read operations ──────────────────────────────────────────────────

  readU8(gbaAddr: number): number {
    if (!this.module) throw new Error('MemoryReader not attached');
    return this.module.HEAPU8[this.toHeapIndex(gbaAddr)];
  }

  readU16(gbaAddr: number): number {
    if (!this.module) throw new Error('MemoryReader not attached');
    const idx = this.toHeapIndex(gbaAddr);
    // Little-endian read (GBA is ARM = little-endian)
    return this.module.HEAPU8[idx] | (this.module.HEAPU8[idx + 1] << 8);
  }

  readU32(gbaAddr: number): number {
    if (!this.module) throw new Error('MemoryReader not attached');
    const idx = this.toHeapIndex(gbaAddr);
    return (
      this.module.HEAPU8[idx] |
      (this.module.HEAPU8[idx + 1] << 8) |
      (this.module.HEAPU8[idx + 2] << 16) |
      (this.module.HEAPU8[idx + 3] << 24)
    ) >>> 0; // unsigned
  }

  readBytes(gbaAddr: number, length: number): Uint8Array {
    if (!this.module) throw new Error('MemoryReader not attached');
    const start = this.toHeapIndex(gbaAddr);
    return this.module.HEAPU8.slice(start, start + length);
  }

  readPointer(gbaAddr: number): number {
    return this.readU32(gbaAddr);
  }

  // ── Write operations ─────────────────────────────────────────────────

  writeU8(gbaAddr: number, value: number): void {
    if (!this.module) throw new Error('MemoryReader not attached');
    this.module.HEAPU8[this.toHeapIndex(gbaAddr)] = value & 0xFF;
  }

  writeU16(gbaAddr: number, value: number): void {
    if (!this.module) throw new Error('MemoryReader not attached');
    const idx = this.toHeapIndex(gbaAddr);
    this.module.HEAPU8[idx] = value & 0xFF;
    this.module.HEAPU8[idx + 1] = (value >> 8) & 0xFF;
  }

  writeU32(gbaAddr: number, value: number): void {
    if (!this.module) throw new Error('MemoryReader not attached');
    const idx = this.toHeapIndex(gbaAddr);
    this.module.HEAPU8[idx] = value & 0xFF;
    this.module.HEAPU8[idx + 1] = (value >> 8) & 0xFF;
    this.module.HEAPU8[idx + 2] = (value >> 16) & 0xFF;
    this.module.HEAPU8[idx + 3] = (value >> 24) & 0xFF;
  }

  writeBytes(gbaAddr: number, data: Uint8Array): void {
    if (!this.module) throw new Error('MemoryReader not attached');
    const start = this.toHeapIndex(gbaAddr);
    this.module.HEAPU8.set(data, start);
  }

  // ── Private calibration methods ──────────────────────────────────────

  /**
   * Find ROM in the WASM heap by scanning for the 'POKEMON EMER' signature.
   */
  private findRom(heap: Uint8Array): boolean {
    const signature = [0x50, 0x4F, 0x4B, 0x45, 0x4D, 0x4F, 0x4E, 0x20, 0x45, 0x4D, 0x45, 0x52];
    const romGbaAddr = 0x080000A0;

    for (let i = 0; i < heap.length - signature.length; i++) {
      let match = true;
      for (let j = 0; j < signature.length; j++) {
        if (heap[i + j] !== signature[j]) {
          match = false;
          break;
        }
      }
      if (match) {
        this.romOffset = i - romGbaAddr;
        return true;
      }
    }
    return false;
  }

  private tryValidatedMapping(
    heap: Uint8Array,
    ewramOffset: number,
    iwramOffset: number,
    label: string,
    expectedStartMode: CalibrationStartMode,
    minScore: number,
  ): boolean {
    const validation = this.validateCalibrationOffsets(
      heap,
      ewramOffset,
      iwramOffset,
      expectedStartMode,
    );
    if (!validation.ok) {
      console.log(`[MemoryReader] ${label} rejected: ${validation.reason}`);
      return false;
    }
    const temporal = this.collectTemporalSignals(heap, ewramOffset, iwramOffset);
    if (!temporal.ok) {
      console.log(`[MemoryReader] ${label} rejected: ${temporal.reason}`);
      return false;
    }
    if (validation.score < minScore) {
      console.log(
        `[MemoryReader] ${label} rejected: weak validation score ${validation.score} (<${minScore})`,
      );
      return false;
    }

    this.ewramOffset = ewramOffset;
    this.iwramOffset = iwramOffset;
    this.calibrated = true;
    this.calibrationDiagnostics = {
      romOffset: this.romOffset,
      ewramOffset: this.ewramOffset,
      iwramOffset: this.iwramOffset,
      selectedScore: validation.score,
      expectedStartMode,
      minScore,
      topCandidates: [
        this.toCandidateDiagnostics({
          ewramOffset,
          iwramOffset,
          score: validation.score,
          reason: validation.reason,
          signals: validation.signals,
          temporal,
        }),
      ],
    };
    console.log(`[MemoryReader] ${label} accepted (score=${validation.score})`);
    return true;
  }

  private readU16At(heap: Uint8Array, idx: number): number {
    return heap[idx] | (heap[idx + 1] << 8);
  }

  private readU32At(heap: Uint8Array, idx: number): number {
    return (
      heap[idx] |
      (heap[idx + 1] << 8) |
      (heap[idx + 2] << 16) |
      (heap[idx + 3] << 24)
    ) >>> 0;
  }

  private inBounds(heap: Uint8Array, idx: number, size: number): boolean {
    return idx >= 0 && idx + size <= heap.length;
  }

  private isEwramPointer(ptr: number): boolean {
    return ptr >= EWRAM_START && ptr < EWRAM_END;
  }

  private popcount16(value: number): number {
    let v = value & 0xffff;
    let count = 0;
    while (v) {
      v &= v - 1;
      count++;
    }
    return count;
  }

  private isLikelyNameByte(value: number): boolean {
    // Space
    if (value === 0x00) return true;
    // Digits
    if (value >= 0xa1 && value <= 0xaa) return true;
    // A-Z
    if (value >= 0xbb && value <= 0xd4) return true;
    // a-z
    if (value >= 0xd5 && value <= 0xee) return true;
    return false;
  }

  private hasLikelyPlayerName(heap: Uint8Array, sb2Idx: number): boolean {
    // SaveBlock2 player name is 8 bytes (PLAYER_NAME_LENGTH + EOS).
    let sawPrintable = false;
    let sawTerminator = false;
    for (let i = 0; i < 8; i++) {
      const b = heap[sb2Idx + i];
      if (b === 0xff) {
        sawTerminator = true;
        break;
      }
      if (!this.isLikelyNameByte(b)) {
        return false;
      }
      if (b !== 0x00) {
        sawPrintable = true;
      }
    }
    return sawPrintable && sawTerminator;
  }

  private getMonSanity(heap: Uint8Array, monBase: number): PartySanity {
    if (!this.inBounds(heap, monBase + MON_MAX_HP, 2)) {
      return { ok: false, score: 0, reason: 'mon out of bounds' };
    }
    const level = heap[monBase + MON_LEVEL];
    const hp = this.readU16At(heap, monBase + MON_HP);
    const maxHp = this.readU16At(heap, monBase + MON_MAX_HP);
    const personality = this.readU32At(heap, monBase + MON_PERSONALITY);
    const otId = this.readU32At(heap, monBase + MON_OT_ID);

    const levelPlausible = level >= MIN_MON_LEVEL && level <= MAX_MON_LEVEL;
    const hpPlausible = maxHp > 0 && maxHp <= MAX_MON_HP && hp <= maxHp;
    const identityPlausible = (personality | otId) !== 0;
    if (!levelPlausible || !hpPlausible || !identityPlausible) {
      return { ok: false, score: 0, reason: 'mon stat sanity failed' };
    }

    return { ok: true, score: 3 };
  }

  private getSaveBlockPartySanity(
    heap: Uint8Array,
    sb1Idx: number,
    partyCount: number,
  ): PartySanity {
    if (partyCount === 0) {
      return { ok: true, score: 1 };
    }

    const mon0Base = sb1Idx + SB1_PARTY_DATA;
    const mon0 = this.getMonSanity(heap, mon0Base);
    if (!mon0.ok) return { ok: false, score: 0, reason: mon0.reason };

    const monsToCheck = Math.min(partyCount, 2);
    let bonus = mon0.score;
    for (let i = 1; i < monsToCheck; i++) {
      const mon = this.getMonSanity(heap, sb1Idx + SB1_PARTY_DATA + i * MON_SIZE);
      if (mon.ok) bonus += 1;
    }
    return { ok: true, score: bonus };
  }

  private getGlobalPartySanity(heap: Uint8Array, ewramOffset: number, partyCount: number): PartySanity {
    if (partyCount === 0) {
      return { ok: true, score: 1 };
    }
    const mon0Base = EWRAM_PLAYER_PARTY + ewramOffset;
    return this.getMonSanity(heap, mon0Base);
  }

  private validateCalibrationOffsets(
    heap: Uint8Array,
    ewramOffset: number,
    iwramOffset: number,
    expectedStartMode: CalibrationStartMode,
  ): ValidationResult {
    const emptySignals: CandidateSignals = {
      partyCount: 0,
      hasLikelyName: false,
      trainerIdNonZero: false,
      hasSaveBlockParty: false,
      hasGlobalParty: false,
      mapGroup: 0,
      mapNumber: 0,
      battleActive: false,
    };
    const sb2PtrIdx = IWRAM_SAVEBLOCK2_PTR + iwramOffset;
    const sb1PtrIdx = IWRAM_SAVEBLOCK1_PTR + iwramOffset;
    const sb3PtrIdx = IWRAM_POKEMON_STORAGE_PTR + iwramOffset;

    if (!this.inBounds(heap, sb2PtrIdx, 4) || !this.inBounds(heap, sb1PtrIdx, 4)) {
      return { ok: false, score: 0, reason: 'saveblock pointer addresses out of bounds', signals: emptySignals };
    }

    const sb2Ptr = this.readU32At(heap, sb2PtrIdx);
    const sb1Ptr = this.readU32At(heap, sb1PtrIdx);
    const sb3Ptr = this.inBounds(heap, sb3PtrIdx, 4) ? this.readU32At(heap, sb3PtrIdx) : 0;

    if (!this.isEwramPointer(sb2Ptr) || !this.isEwramPointer(sb1Ptr) || sb1Ptr === sb2Ptr) {
      return { ok: false, score: 0, reason: 'invalid saveblock pointers', signals: emptySignals };
    }
    if (!this.isEwramPointer(sb3Ptr)) {
      return { ok: false, score: 0, reason: 'invalid pokemon storage pointer', signals: emptySignals };
    }
    if (!(sb2Ptr < sb1Ptr && sb1Ptr < sb3Ptr)) {
      return { ok: false, score: 0, reason: 'saveblock pointer ordering invalid', signals: emptySignals };
    }
    const sb1Sb2Delta = sb1Ptr - sb2Ptr;
    const sb3Sb1Delta = sb3Ptr - sb1Ptr;
    if (sb1Sb2Delta < MIN_SB1_SB2_DELTA || sb1Sb2Delta > MAX_SB1_SB2_DELTA) {
      return {
        ok: false,
        score: 0,
        reason: `saveblock1/saveblock2 delta invalid (0x${sb1Sb2Delta.toString(16)})`,
        signals: emptySignals,
      };
    }
    if (sb3Sb1Delta < MIN_SB3_SB1_DELTA || sb3Sb1Delta > MAX_SB3_SB1_DELTA) {
      return {
        ok: false,
        score: 0,
        reason: `storage/saveblock1 delta invalid (0x${sb3Sb1Delta.toString(16)})`,
        signals: emptySignals,
      };
    }

    const sb2Idx = sb2Ptr + ewramOffset;
    const sb1Idx = sb1Ptr + ewramOffset;
    if (
      !this.inBounds(heap, sb2Idx, 0x30) ||
      !this.inBounds(heap, sb1Idx + SB1_PARTY_COUNT, 1) ||
      !this.inBounds(heap, sb1Idx + SB1_PLAYER_Y, 2)
    ) {
      return { ok: false, score: 0, reason: 'saveblock target memory out of bounds', signals: emptySignals };
    }

    const partyCount = heap[sb1Idx + SB1_PARTY_COUNT];
    if (partyCount > 6) {
      return { ok: false, score: 0, reason: `invalid party count (${partyCount})`, signals: emptySignals };
    }

    const playerGender = heap[sb2Idx + SB2_PLAYER_GENDER];
    if (playerGender > 1) {
      return { ok: false, score: 0, reason: `invalid player gender (${playerGender})`, signals: emptySignals };
    }

    const fieldMessageModeIdx = EWRAM_FIELD_MESSAGE_BOX_MODE + ewramOffset;
    if (!this.inBounds(heap, fieldMessageModeIdx, 1)) {
      return { ok: false, score: 0, reason: 'field message mode out of bounds', signals: emptySignals };
    }
    const fieldMessageMode = heap[fieldMessageModeIdx];
    if (!VALID_FIELD_MESSAGE_MODES.has(fieldMessageMode)) {
      return { ok: false, score: 0, reason: `invalid field message mode (${fieldMessageMode})`, signals: emptySignals };
    }

    const battleOutcomeIdx = EWRAM_BATTLE_OUTCOME + ewramOffset;
    if (!this.inBounds(heap, battleOutcomeIdx, 1)) {
      return { ok: false, score: 0, reason: 'battle outcome out of bounds', signals: emptySignals };
    }
    const battleOutcome = heap[battleOutcomeIdx];
    if (!VALID_BATTLE_OUTCOMES.has(battleOutcome)) {
      return { ok: false, score: 0, reason: `invalid battle outcome (${battleOutcome})`, signals: emptySignals };
    }

    const battleTypeFlagsIdx = EWRAM_BATTLE_TYPE_FLAGS + ewramOffset;
    if (!this.inBounds(heap, battleTypeFlagsIdx, 4)) {
      return { ok: false, score: 0, reason: 'battle flags out of bounds', signals: emptySignals };
    }
    const battleTypeFlags = this.readU32At(heap, battleTypeFlagsIdx);
    if (battleTypeFlags > 0x01ffffff) {
      return {
        ok: false,
        score: 0,
        reason: `implausible battle flags (0x${battleTypeFlags.toString(16)})`,
        signals: emptySignals,
      };
    }

    const mapGroup = heap[sb1Idx + SB1_LOCATION_MAP_GROUP];
    const mapNumber = heap[sb1Idx + SB1_LOCATION_MAP_NUM];
    const trainerId0 = heap[sb2Idx + SB2_TRAINER_ID];
    const trainerId1 = heap[sb2Idx + SB2_TRAINER_ID + 1];
    const trainerId2 = heap[sb2Idx + SB2_TRAINER_ID + 2];
    const trainerId3 = heap[sb2Idx + SB2_TRAINER_ID + 3];
    const trainerIdNonZero = (trainerId0 | trainerId1 | trainerId2 | trainerId3) !== 0;

    const battleActive = battleTypeFlags !== 0;
    const mapResolved = !(mapGroup === 0 && mapNumber === 0);
    const hasLikelyName = this.hasLikelyPlayerName(heap, sb2Idx);
    if (partyCount > 0 && !hasLikelyName) {
      return {
        ok: false,
        score: 0,
        reason: 'party present but player name decode is implausible',
        signals: {
          ...emptySignals,
          partyCount,
          mapGroup,
          mapNumber,
          battleActive,
        },
      };
    }
    if (
      partyCount > 0 &&
      !battleActive &&
      !mapResolved
    ) {
      return {
        ok: false,
        score: 0,
        reason: 'party present but map location unresolved (0/0)',
        signals: {
          ...emptySignals,
          partyCount,
          hasLikelyName,
          trainerIdNonZero,
          mapGroup,
          mapNumber,
          battleActive,
        },
      };
    }
    if (
      partyCount === 0 &&
      !hasLikelyName &&
      !mapResolved &&
      !trainerIdNonZero
    ) {
      return {
        ok: false,
        score: 0,
        reason: 'unresolved zero-state candidate',
        signals: {
          ...emptySignals,
          partyCount,
          hasLikelyName,
          trainerIdNonZero,
          mapGroup,
          mapNumber,
          battleActive,
        },
      };
    }

    const saveBlockParty = this.getSaveBlockPartySanity(heap, sb1Idx, partyCount);
    const globalParty = this.getGlobalPartySanity(heap, ewramOffset, partyCount);
    if (partyCount > 0 && (!saveBlockParty.ok || !globalParty.ok)) {
      return {
        ok: false,
        score: 0,
        reason: 'party data sanity check failed',
        signals: {
          ...emptySignals,
          partyCount,
          hasLikelyName,
          trainerIdNonZero,
          hasSaveBlockParty: saveBlockParty.ok,
          hasGlobalParty: globalParty.ok,
          mapGroup,
          mapNumber,
          battleActive,
        },
      };
    }

    if (expectedStartMode === 'continue' && partyCount > 0 && !trainerIdNonZero) {
      return {
        ok: false,
        score: 0,
        reason: 'continue mode requires nonzero trainer id when party is present',
        signals: {
          ...emptySignals,
          partyCount,
          hasLikelyName,
          trainerIdNonZero,
          hasSaveBlockParty: saveBlockParty.ok,
          hasGlobalParty: globalParty.ok,
          mapGroup,
          mapNumber,
          battleActive,
        },
      };
    }

    // Score optional signals to pick the best candidate when multiple pass.
    // We intentionally keep live-state checks soft here because calibration
    // may run before the game reaches a stable overworld state.
    let score = 6; // mandatory checks passed

    if (hasLikelyName) {
      score += 2;
    }

    if (mapGroup <= MAX_PLAUSIBLE_MAP_GROUP && mapNumber <= MAX_PLAUSIBLE_MAP_NUM && mapResolved) {
      score += 1;
    }

    const playerX = this.readU16At(heap, sb1Idx + SB1_PLAYER_X);
    const playerY = this.readU16At(heap, sb1Idx + SB1_PLAYER_Y);
    if (playerX <= HIGH_CONFIDENCE_COORD && playerY <= HIGH_CONFIDENCE_COORD) {
      score += 2;
    } else if (playerX <= MAX_PLAUSIBLE_COORD && playerY <= MAX_PLAUSIBLE_COORD) {
      score += 1;
    }

    // Badge bitfield has at most 8 bits set.
    const badges = this.readU16At(heap, sb2Idx + 0x28);
    if (this.popcount16(badges) <= 8) {
      score += 1;
    }

    if (trainerIdNonZero) {
      score += 1;
    }

    score += saveBlockParty.score;
    score += globalParty.score;

    // gStringVar4 usually contains readable bytes plus a 0xFF terminator nearby.
    const stringVar4Idx = 0x02034E28 + ewramOffset;
    if (this.inBounds(heap, stringVar4Idx, 256)) {
      let hasTerminator = false;
      let printableBeforeTerminator = false;
      for (let i = 0; i < 256; i++) {
        const value = heap[stringVar4Idx + i];
        if (value === 0xff) {
          hasTerminator = true;
          break;
        }
        if (value >= 0xa1 && value <= 0xee) {
          printableBeforeTerminator = true;
        }
      }
      if (hasTerminator && printableBeforeTerminator) score += 1;
    }

    if (!battleActive && mapResolved) {
      score += 1;
    }
    if (expectedStartMode === 'continue') {
      if (partyCount > 0 && saveBlockParty.ok && globalParty.ok) {
        score += 6;
      } else if (partyCount === 0) {
        score -= 6;
      }
      if (hasLikelyName && trainerIdNonZero) {
        score += 2;
      }
    } else if (partyCount === 0) {
      score += 1;
    }

    return {
      ok: true,
      score,
      reason: 'ok',
      signals: {
        partyCount,
        hasLikelyName,
        trainerIdNonZero,
        hasSaveBlockParty: partyCount > 0 ? saveBlockParty.ok : false,
        hasGlobalParty: partyCount > 0 ? globalParty.ok : false,
        mapGroup,
        mapNumber,
        battleActive,
      },
    };
  }

  private setCalibrationFailure(
    expectedStartMode: CalibrationStartMode,
    minScore: number,
    reason: string,
    candidates: CandidateEvaluation[] = [],
  ): void {
    this.calibrationDiagnostics = {
      romOffset: this.romOffset,
      ewramOffset: this.ewramOffset,
      iwramOffset: this.iwramOffset,
      selectedScore: 0,
      expectedStartMode,
      minScore,
      topCandidates: candidates.map((candidate) => this.toCandidateDiagnostics(candidate)),
      failureReason: reason,
    };
  }

  private toCandidateDiagnostics(candidate: CandidateEvaluation): CalibrationCandidateDiagnostics {
    return {
      ewramOffset: candidate.ewramOffset,
      iwramOffset: candidate.iwramOffset,
      score: candidate.score,
      reason: candidate.reason,
      partyCount: candidate.signals.partyCount,
      hasLikelyName: candidate.signals.hasLikelyName,
      trainerIdNonZero: candidate.signals.trainerIdNonZero,
      hasSaveBlockParty: candidate.signals.hasSaveBlockParty,
      hasGlobalParty: candidate.signals.hasGlobalParty,
      mapGroup: candidate.signals.mapGroup,
      mapNumber: candidate.signals.mapNumber,
      battleActive: candidate.signals.battleActive,
      temporalConsistent: candidate.temporal.ok,
      temporalReason: candidate.temporal.reason,
    };
  }

  private keepTopCandidates(candidates: CandidateEvaluation[], candidate: CandidateEvaluation): void {
    candidates.push(candidate);
    candidates.sort((a, b) => b.score - a.score);
    if (candidates.length > TOP_CANDIDATE_LIMIT) {
      candidates.length = TOP_CANDIDATE_LIMIT;
    }
  }

  private rankCandidates(
    mode: CalibrationStartMode,
    candidates: CandidateEvaluation[],
  ): CandidateEvaluation[] {
    const sorted = [...candidates];
    sorted.sort((a, b) => {
      if (mode === 'continue') {
        const aParty = a.signals.hasSaveBlockParty && a.signals.hasGlobalParty;
        const bParty = b.signals.hasSaveBlockParty && b.signals.hasGlobalParty;
        if (aParty !== bParty) return aParty ? -1 : 1;
      }
      if (a.signals.hasLikelyName !== b.signals.hasLikelyName) {
        return a.signals.hasLikelyName ? -1 : 1;
      }
      const aOverworld = !a.signals.battleActive && !(a.signals.mapGroup === 0 && a.signals.mapNumber === 0);
      const bOverworld = !b.signals.battleActive && !(b.signals.mapGroup === 0 && b.signals.mapNumber === 0);
      if (aOverworld !== bOverworld) return aOverworld ? -1 : 1;
      return b.score - a.score;
    });
    return sorted;
  }

  private sampleCandidate(
    heap: Uint8Array,
    ewramOffset: number,
    iwramOffset: number,
  ): TemporalSample | null {
    const sb2PtrIdx = IWRAM_SAVEBLOCK2_PTR + iwramOffset;
    const sb1PtrIdx = IWRAM_SAVEBLOCK1_PTR + iwramOffset;
    if (!this.inBounds(heap, sb2PtrIdx, 4) || !this.inBounds(heap, sb1PtrIdx, 4)) return null;

    const sb2Ptr = this.readU32At(heap, sb2PtrIdx);
    const sb1Ptr = this.readU32At(heap, sb1PtrIdx);
    if (!this.isEwramPointer(sb2Ptr) || !this.isEwramPointer(sb1Ptr)) return null;

    const sb2Idx = sb2Ptr + ewramOffset;
    const sb1Idx = sb1Ptr + ewramOffset;
    if (!this.inBounds(heap, sb2Idx + SB2_TRAINER_ID, 4) || !this.inBounds(heap, sb1Idx + SB1_PARTY_COUNT, 1)) {
      return null;
    }

    const fieldMessageModeIdx = EWRAM_FIELD_MESSAGE_BOX_MODE + ewramOffset;
    const battleTypeFlagsIdx = EWRAM_BATTLE_TYPE_FLAGS + ewramOffset;
    if (!this.inBounds(heap, fieldMessageModeIdx, 1) || !this.inBounds(heap, battleTypeFlagsIdx, 4)) {
      return null;
    }

    const trainerId = this.readU32At(heap, sb2Idx + SB2_TRAINER_ID);
    return {
      mapGroup: heap[sb1Idx + SB1_LOCATION_MAP_GROUP],
      mapNumber: heap[sb1Idx + SB1_LOCATION_MAP_NUM],
      partyCount: heap[sb1Idx + SB1_PARTY_COUNT],
      battleActive: this.readU32At(heap, battleTypeFlagsIdx) !== 0,
      fieldMessageMode: heap[fieldMessageModeIdx],
      hasLikelyName: this.hasLikelyPlayerName(heap, sb2Idx),
      trainerIdNonZero: trainerId !== 0,
    };
  }

  private sleepMs(ms: number): void {
    if (ms <= 0) return;
    const end = Date.now() + ms;
    while (Date.now() < end) {
      // Intentional short busy wait to sample temporal coherence during startup.
    }
  }

  private collectTemporalSignals(
    heap: Uint8Array,
    ewramOffset: number,
    iwramOffset: number,
  ): TemporalValidation {
    const sampleDelayMs = typeof window === 'undefined' ? 0 : TEMPORAL_SAMPLE_DELAY_MS;
    const samples: TemporalSample[] = [];
    for (let i = 0; i < TEMPORAL_SAMPLE_COUNT; i++) {
      const sample = this.sampleCandidate(heap, ewramOffset, iwramOffset);
      if (!sample) {
        return { ok: false, reason: 'temporal sampling failed' };
      }
      samples.push(sample);
      if (i < TEMPORAL_SAMPLE_COUNT - 1) {
        this.sleepMs(sampleDelayMs);
      }
    }

    const first = samples[0];
    const stableMap = samples.every((s) => s.mapGroup === first.mapGroup && s.mapNumber === first.mapNumber);
    const stableParty = samples.every((s) => s.partyCount === first.partyCount);
    const stableBattle = samples.every((s) => s.battleActive === first.battleActive);
    const stableIdentity = samples.every(
      (s) => s.hasLikelyName === first.hasLikelyName && s.trainerIdNonZero === first.trainerIdNonZero,
    );
    if (!(stableMap && stableParty && stableBattle && stableIdentity)) {
      return { ok: false, reason: 'temporal inconsistency across samples' };
    }

    const battleMapContradiction = samples.every(
      (s) =>
        s.battleActive &&
        s.fieldMessageMode === 0 &&
        !(s.mapGroup === 0 && s.mapNumber === 0),
    );
    if (battleMapContradiction) {
      return { ok: false, reason: 'battle/map contradiction across temporal samples' };
    }

    return { ok: true, reason: 'ok' };
  }

  /**
   * Find EWRAM in the WASM heap by validating candidates against runtime invariants.
   */
  private findEwram(
    heap: Uint8Array,
    expectedStartMode: CalibrationStartMode,
    minScore: number,
  ): { ok: true; selected: CandidateEvaluation; candidates: CandidateEvaluation[] } | { ok: false; reason: string; candidates: CandidateEvaluation[] } {
    const ewramSize = 0x40000; // 256KB
    const maxBase = heap.length - ewramSize;
    const shortlist: CandidateEvaluation[] = [];

    const scan = (start: number, end: number, step: number): void => {
      for (let base = start; base <= end; base += step) {
        const candidateOffset = base - EWRAM_START;
        const validation = this.validateCalibrationOffsets(
          heap,
          candidateOffset,
          this.iwramOffset,
          expectedStartMode,
        );
        if (!validation.ok) continue;
        this.keepTopCandidates(shortlist, {
          ewramOffset: candidateOffset,
          iwramOffset: this.iwramOffset,
          score: validation.score,
          reason: validation.reason,
          signals: validation.signals,
          temporal: { ok: false, reason: 'not sampled' },
        });
      }
    };

    // Coarse scan across the heap.
    scan(0, maxBase, 0x1000);

    // Add finer candidates around IWRAM.
    const iwramHeapBase = IWRAM_START + this.iwramOffset;
    const window = 32 * 1024 * 1024;
    const start = Math.max(0, iwramHeapBase - window);
    const end = Math.min(maxBase, iwramHeapBase + window);
    scan(start, end, 0x100);

    if (shortlist.length === 0) {
      return { ok: false, reason: 'no EWRAM candidate passed structural validation', candidates: [] };
    }

    const ranked = this.rankCandidates(expectedStartMode, shortlist)
      .map((candidate) => ({
        ...candidate,
        temporal: this.collectTemporalSignals(heap, candidate.ewramOffset, candidate.iwramOffset),
      }))
      .filter((candidate) => candidate.temporal.ok);

    if (ranked.length === 0) {
      return { ok: false, reason: 'all EWRAM candidates failed temporal validation', candidates: shortlist };
    }

    const preferred = this.rankCandidates(expectedStartMode, ranked);
    const continueWithParty = preferred.filter(
      (candidate) => candidate.signals.hasSaveBlockParty && candidate.signals.hasGlobalParty,
    );
    const finalCandidates =
      expectedStartMode === 'continue' && continueWithParty.length > 0
        ? continueWithParty
        : preferred;

    const selected = finalCandidates[0];
    if (selected.score < minScore) {
      return {
        ok: false,
        reason: `EWRAM candidate score too weak: ${selected.score} (<${minScore})`,
        candidates: preferred,
      };
    }

    return { ok: true, selected, candidates: preferred };
  }

  /**
   * Find IWRAM in the WASM heap via SaveBlock pointers.
   */
  private findIwram(heap: Uint8Array): boolean {
    const iwramSize = 0x8000; // 32KB
    const step = 0x100;
    const sb2PtrOffset = IWRAM_SAVEBLOCK2_PTR - IWRAM_START;
    const sb1PtrOffset = IWRAM_SAVEBLOCK1_PTR - IWRAM_START;
    const sb3PtrOffset = IWRAM_POKEMON_STORAGE_PTR - IWRAM_START;

    for (let base = 0; base < heap.length - iwramSize; base += step) {
      const sb2Idx = base + sb2PtrOffset;
      const sb1Idx = base + sb1PtrOffset;
      const sb3Idx = base + sb3PtrOffset;
      if (!this.inBounds(heap, sb2Idx, 4) || !this.inBounds(heap, sb1Idx, 4) || !this.inBounds(heap, sb3Idx, 4)) {
        continue;
      }

      const sb2Ptr = this.readU32At(heap, sb2Idx);
      const sb1Ptr = this.readU32At(heap, sb1Idx);
      const sb3Ptr = this.readU32At(heap, sb3Idx);

      if (!this.isEwramPointer(sb2Ptr) || !this.isEwramPointer(sb1Ptr) || !this.isEwramPointer(sb3Ptr)) {
        continue;
      }
      if (sb1Ptr === sb2Ptr || sb2Ptr === sb3Ptr || sb1Ptr === sb3Ptr) {
        continue;
      }
      if (!(sb2Ptr < sb1Ptr && sb1Ptr < sb3Ptr)) {
        continue;
      }
      const sb1Sb2Delta = sb1Ptr - sb2Ptr;
      const sb3Sb1Delta = sb3Ptr - sb1Ptr;
      if (sb1Sb2Delta < MIN_SB1_SB2_DELTA || sb1Sb2Delta > MAX_SB1_SB2_DELTA) {
        continue;
      }
      if (sb3Sb1Delta < MIN_SB3_SB1_DELTA || sb3Sb1Delta > MAX_SB3_SB1_DELTA) {
        continue;
      }
      if ((sb1Ptr & 0x3) !== 0 || (sb2Ptr & 0x3) !== 0 || (sb3Ptr & 0x3) !== 0) {
        continue;
      }

      this.iwramOffset = base - IWRAM_START;
      return true;
    }

    return false;
  }
}

// Singleton instance for the application
export const memoryReader = new MemoryReader();
