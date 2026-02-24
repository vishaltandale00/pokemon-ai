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
  IWRAM_SAVEBLOCK1_PTR,
  IWRAM_SAVEBLOCK2_PTR,
  SB1_LOCATION_MAP_GROUP,
  SB1_LOCATION_MAP_NUM,
  SB1_PARTY_COUNT,
  SB1_PLAYER_X,
  SB1_PLAYER_Y,
} from './addresses';

export interface EmulatorMemory {
  HEAPU8: Uint8Array;
  HEAPU16: Uint16Array;
  HEAPU32: Uint32Array;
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
  calibrate(): boolean {
    if (!this.module) return false;

    const heap = this.module.HEAPU8;

    // Step 1: Find ROM via signature scan
    const romFound = this.findRom(heap);
    if (!romFound) {
      console.warn('[MemoryReader] ROM signature not found in WASM heap');
      return false;
    }

    console.log(`[MemoryReader] ROM found: heapSize=${heap.length}, romOffset=${this.romOffset}`);

    // Step 2: Try validated single-offset mapping first (fast path).
    if (this.tryValidatedMapping(heap, this.romOffset, this.romOffset, 'single-offset')) {
      return true;
    }

    // Step 3: Non-contiguous mapping path.
    console.log('[MemoryReader] Single-offset mapping failed validation, scanning per-region...');

    if (!this.findIwram(heap)) {
      console.error('[MemoryReader] Cannot locate IWRAM in WASM heap');
      return false;
    }
    console.log(`[MemoryReader] IWRAM offset: ${this.iwramOffset}`);

    if (!this.findEwram(heap)) {
      console.error('[MemoryReader] Cannot locate EWRAM in WASM heap');
      return false;
    }
    console.log(`[MemoryReader] EWRAM offset: ${this.ewramOffset}`);

    const finalCheck = this.validateCalibrationOffsets(heap, this.ewramOffset, this.iwramOffset);
    if (!finalCheck.ok) {
      console.error(`[MemoryReader] Final calibration validation failed: ${finalCheck.reason}`);
      return false;
    }

    this.calibrated = true;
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
  ): boolean {
    const validation = this.validateCalibrationOffsets(heap, ewramOffset, iwramOffset);
    if (!validation.ok) {
      console.log(`[MemoryReader] ${label} rejected: ${validation.reason}`);
      return false;
    }

    this.ewramOffset = ewramOffset;
    this.iwramOffset = iwramOffset;
    this.calibrated = true;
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
    if (value === 0x00) return true; // space
    if (value >= 0xa1 && value <= 0xee) return true; // digits/letters
    if (value >= 0xab && value <= 0xba) return true; // punctuation/symbols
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

  private validateCalibrationOffsets(
    heap: Uint8Array,
    ewramOffset: number,
    iwramOffset: number,
  ): { ok: boolean; score: number; reason: string } {
    const sb2PtrIdx = IWRAM_SAVEBLOCK2_PTR + iwramOffset;
    const sb1PtrIdx = IWRAM_SAVEBLOCK1_PTR + iwramOffset;
    const sb3PtrIdx = IWRAM_POKEMON_STORAGE_PTR + iwramOffset;

    if (!this.inBounds(heap, sb2PtrIdx, 4) || !this.inBounds(heap, sb1PtrIdx, 4)) {
      return { ok: false, score: 0, reason: 'saveblock pointer addresses out of bounds' };
    }

    const sb2Ptr = this.readU32At(heap, sb2PtrIdx);
    const sb1Ptr = this.readU32At(heap, sb1PtrIdx);
    const sb3Ptr = this.inBounds(heap, sb3PtrIdx, 4) ? this.readU32At(heap, sb3PtrIdx) : 0;

    if (!this.isEwramPointer(sb2Ptr) || !this.isEwramPointer(sb1Ptr) || sb1Ptr === sb2Ptr) {
      return { ok: false, score: 0, reason: 'invalid saveblock pointers' };
    }
    if (!this.isEwramPointer(sb3Ptr)) {
      return { ok: false, score: 0, reason: 'invalid pokemon storage pointer' };
    }
    if (!(sb2Ptr < sb1Ptr && sb1Ptr < sb3Ptr)) {
      return { ok: false, score: 0, reason: 'saveblock pointer ordering invalid' };
    }
    const sb1Sb2Delta = sb1Ptr - sb2Ptr;
    const sb3Sb1Delta = sb3Ptr - sb1Ptr;
    if (sb1Sb2Delta < MIN_SB1_SB2_DELTA || sb1Sb2Delta > MAX_SB1_SB2_DELTA) {
      return { ok: false, score: 0, reason: `saveblock1/saveblock2 delta invalid (0x${sb1Sb2Delta.toString(16)})` };
    }
    if (sb3Sb1Delta < MIN_SB3_SB1_DELTA || sb3Sb1Delta > MAX_SB3_SB1_DELTA) {
      return { ok: false, score: 0, reason: `storage/saveblock1 delta invalid (0x${sb3Sb1Delta.toString(16)})` };
    }

    const sb2Idx = sb2Ptr + ewramOffset;
    const sb1Idx = sb1Ptr + ewramOffset;
    if (
      !this.inBounds(heap, sb2Idx, 0x30) ||
      !this.inBounds(heap, sb1Idx + SB1_PARTY_COUNT, 1) ||
      !this.inBounds(heap, sb1Idx + SB1_PLAYER_Y, 2)
    ) {
      return { ok: false, score: 0, reason: 'saveblock target memory out of bounds' };
    }

    const partyCount = heap[sb1Idx + SB1_PARTY_COUNT];
    if (partyCount > 6) {
      return { ok: false, score: 0, reason: `invalid party count (${partyCount})` };
    }

    const fieldMessageModeIdx = EWRAM_FIELD_MESSAGE_BOX_MODE + ewramOffset;
    if (!this.inBounds(heap, fieldMessageModeIdx, 1)) {
      return { ok: false, score: 0, reason: 'field message mode out of bounds' };
    }
    const fieldMessageMode = heap[fieldMessageModeIdx];
    if (!VALID_FIELD_MESSAGE_MODES.has(fieldMessageMode)) {
      return { ok: false, score: 0, reason: `invalid field message mode (${fieldMessageMode})` };
    }

    const battleOutcomeIdx = EWRAM_BATTLE_OUTCOME + ewramOffset;
    if (!this.inBounds(heap, battleOutcomeIdx, 1)) {
      return { ok: false, score: 0, reason: 'battle outcome out of bounds' };
    }
    const battleOutcome = heap[battleOutcomeIdx];
    if (!VALID_BATTLE_OUTCOMES.has(battleOutcome)) {
      return { ok: false, score: 0, reason: `invalid battle outcome (${battleOutcome})` };
    }

    const battleTypeFlagsIdx = EWRAM_BATTLE_TYPE_FLAGS + ewramOffset;
    if (!this.inBounds(heap, battleTypeFlagsIdx, 4)) {
      return { ok: false, score: 0, reason: 'battle flags out of bounds' };
    }
    const battleTypeFlags = this.readU32At(heap, battleTypeFlagsIdx);
    if (battleTypeFlags > 0x01ffffff) {
      return { ok: false, score: 0, reason: `implausible battle flags (0x${battleTypeFlags.toString(16)})` };
    }

    // Score optional signals to pick the best candidate when multiple pass.
    // We intentionally keep live-state checks soft here because calibration
    // may run before the game reaches a stable overworld state.
    let score = 6; // mandatory checks passed

    if (this.hasLikelyPlayerName(heap, sb2Idx)) {
      score += 1;
    }

    const mapGroup = heap[sb1Idx + SB1_LOCATION_MAP_GROUP];
    const mapNumber = heap[sb1Idx + SB1_LOCATION_MAP_NUM];
    if (!(mapGroup === 0 && mapNumber === 0)) {
      score += 1;
    }

    const playerX = this.readU16At(heap, sb1Idx + SB1_PLAYER_X);
    const playerY = this.readU16At(heap, sb1Idx + SB1_PLAYER_Y);
    if (playerX <= 2000 && playerY <= 2000) {
      score += 1;
    }

    // Badge bitfield has at most 8 bits set.
    const badges = this.readU16At(heap, sb2Idx + 0x28);
    if (this.popcount16(badges) <= 8) {
      score += 1;
    }

    // gStringVar4 usually contains a 0xFF terminator nearby.
    // Weight this higher to avoid selecting zero-filled false-positive EWRAM windows.
    const stringVar4Idx = 0x02034E28 + ewramOffset;
    if (this.inBounds(heap, stringVar4Idx, 256)) {
      let hasTerminator = false;
      for (let i = 0; i < 256; i++) {
        if (heap[stringVar4Idx + i] === 0xff) {
          hasTerminator = true;
          break;
        }
      }
      if (hasTerminator) score += 2;
    }

    return { ok: true, score, reason: 'ok' };
  }

  /**
   * Find EWRAM in the WASM heap by validating candidates against runtime invariants.
   */
  private findEwram(heap: Uint8Array): boolean {
    const ewramSize = 0x40000; // 256KB
    const maxBase = heap.length - ewramSize;
    let bestOffset: number | null = null;
    let bestScore = -1;

    const scan = (start: number, end: number, step: number): void => {
      for (let base = start; base <= end; base += step) {
        const candidateOffset = base - EWRAM_START;
        const validation = this.validateCalibrationOffsets(heap, candidateOffset, this.iwramOffset);
        if (validation.ok && validation.score > bestScore) {
          bestScore = validation.score;
          bestOffset = candidateOffset;
        }
      }
    };

    // Coarse scan across the heap.
    scan(0, maxBase, 0x1000);

    // If not found, do a finer scan around discovered IWRAM location.
    if (bestOffset === null) {
      const iwramHeapBase = IWRAM_START + this.iwramOffset;
      const window = 32 * 1024 * 1024;
      const start = Math.max(0, iwramHeapBase - window);
      const end = Math.min(maxBase, iwramHeapBase + window);
      scan(start, end, 0x100);
    }

    if (bestOffset === null) {
      return false;
    }

    this.ewramOffset = bestOffset;
    return true;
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
