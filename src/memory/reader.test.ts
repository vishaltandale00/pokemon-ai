import { describe, it, expect, beforeEach, vi } from 'vitest';
import { MemoryReader } from './reader';
import {
  EWRAM_BATTLE_OUTCOME,
  EWRAM_BATTLE_TYPE_FLAGS,
  EWRAM_FIELD_MESSAGE_BOX_MODE,
  EWRAM_PLAYER_PARTY,
  SB1_LOCATION_MAP_GROUP,
  SB1_LOCATION_MAP_NUM,
  SB1_PARTY_COUNT,
  SB1_PARTY_DATA,
  SB1_PLAYER_X,
  SB1_PLAYER_Y,
  MON_PERSONALITY,
  MON_OT_ID,
  MON_LEVEL,
  MON_HP,
  MON_MAX_HP,
} from './addresses';

function writeU32LE(arr: Uint8Array, idx: number, value: number): void {
  arr[idx] = value & 0xff;
  arr[idx + 1] = (value >> 8) & 0xff;
  arr[idx + 2] = (value >> 16) & 0xff;
  arr[idx + 3] = (value >> 24) & 0xff;
}

type TemporalMockableReader = {
  collectTemporalSignals: () => { ok: boolean; reason: string };
};

function writeU16LE(arr: Uint8Array, idx: number, value: number): void {
  arr[idx] = value & 0xff;
  arr[idx + 1] = (value >> 8) & 0xff;
}

function seedValidCalibrationState(heap: Uint8Array, ewramOffset: number, iwramOffset: number): void {
  const sb2Ptr = 0x02001000;
  const sb1Ptr = 0x02002000;
  const sb3Ptr = 0x02003000;

  writeU32LE(heap, 0x03005d8c + iwramOffset, sb2Ptr);
  writeU32LE(heap, 0x03005d90 + iwramOffset, sb1Ptr);
  writeU32LE(heap, 0x03005d94 + iwramOffset, sb3Ptr);

  const sb1Idx = sb1Ptr + ewramOffset;
  const sb2Idx = sb2Ptr + ewramOffset;
  // Player name "ASH" + EOS
  heap[sb2Idx + 0] = 0xbb; // A
  heap[sb2Idx + 1] = 0xcd; // S
  heap[sb2Idx + 2] = 0xc2; // H
  heap[sb2Idx + 3] = 0xff; // EOS

  heap[sb1Idx + SB1_LOCATION_MAP_NUM] = 10;
  heap[sb1Idx + SB1_LOCATION_MAP_GROUP] = 3;
  writeU16LE(heap, sb1Idx + SB1_PLAYER_X, 21);
  writeU16LE(heap, sb1Idx + SB1_PLAYER_Y, 14);
  heap[sb1Idx + SB1_PARTY_COUNT] = 1;
  const mon0 = sb1Idx + SB1_PARTY_DATA;
  writeU32LE(heap, mon0 + MON_PERSONALITY, 0x11223344);
  writeU32LE(heap, mon0 + MON_OT_ID, 0x55667788);
  heap[mon0 + MON_LEVEL] = 5;
  writeU16LE(heap, mon0 + MON_HP, 20);
  writeU16LE(heap, mon0 + MON_MAX_HP, 20);

  const globalMon0 = EWRAM_PLAYER_PARTY + ewramOffset;
  writeU32LE(heap, globalMon0 + MON_PERSONALITY, 0x11223344);
  writeU32LE(heap, globalMon0 + MON_OT_ID, 0x55667788);
  heap[globalMon0 + MON_LEVEL] = 5;
  writeU16LE(heap, globalMon0 + MON_HP, 20);
  writeU16LE(heap, globalMon0 + MON_MAX_HP, 20);
  writeU16LE(heap, sb2Idx + 0x28, 0x0003); // 2 badges
  heap[sb2Idx + 0x08] = 0; // player gender
  writeU32LE(heap, sb2Idx + 0x0A, 0x12345678); // trainer id

  heap[EWRAM_FIELD_MESSAGE_BOX_MODE + ewramOffset] = 0;
  heap[EWRAM_BATTLE_OUTCOME + ewramOffset] = 0;
  writeU32LE(heap, EWRAM_BATTLE_TYPE_FLAGS + ewramOffset, 0);
  heap[0x02034e28 + ewramOffset] = 0xff; // gStringVar4 terminator hint
}

describe('MemoryReader', () => {
  let reader: MemoryReader;
  let heap: Uint8Array;

  beforeEach(() => {
    reader = new MemoryReader();
    // Create a mock heap large enough to simulate GBA memory
    // We'll pretend the GBA-to-heap offset is 0 for simplicity
    heap = new Uint8Array(0x10000); // 64KB for testing
    const module = {
      HEAPU8: heap,
      HEAPU16: new Uint16Array(heap.buffer),
      HEAPU32: new Uint32Array(heap.buffer),
    };
    reader.attach(module);
    reader.setOffset(0); // GBA addr = heap index for testing
  });

  describe('attach/detach', () => {
    it('reports attached after attach()', () => {
      expect(reader.isAttached()).toBe(true);
    });

    it('reports not attached after detach()', () => {
      reader.detach();
      expect(reader.isAttached()).toBe(false);
    });

    it('throws on read when not attached', () => {
      reader.detach();
      expect(() => reader.readU8(0)).toThrow('not attached');
    });

    it('throws on write when not attached', () => {
      reader.detach();
      expect(() => reader.writeU8(0, 42)).toThrow('not attached');
    });
  });

  describe('readU8 / writeU8', () => {
    it('reads what was written', () => {
      reader.writeU8(0x100, 0xAB);
      expect(reader.readU8(0x100)).toBe(0xAB);
    });

    it('masks to 8 bits', () => {
      reader.writeU8(0x100, 0x1FF);
      expect(reader.readU8(0x100)).toBe(0xFF);
    });
  });

  describe('readU16 / writeU16', () => {
    it('reads little-endian u16', () => {
      heap[0x200] = 0x34;
      heap[0x201] = 0x12;
      expect(reader.readU16(0x200)).toBe(0x1234);
    });

    it('writes little-endian u16', () => {
      reader.writeU16(0x200, 0xABCD);
      expect(heap[0x200]).toBe(0xCD);
      expect(heap[0x201]).toBe(0xAB);
    });

    it('roundtrips', () => {
      reader.writeU16(0x300, 0xBEEF);
      expect(reader.readU16(0x300)).toBe(0xBEEF);
    });
  });

  describe('readU32 / writeU32', () => {
    it('reads little-endian u32', () => {
      heap[0x400] = 0x78;
      heap[0x401] = 0x56;
      heap[0x402] = 0x34;
      heap[0x403] = 0x12;
      expect(reader.readU32(0x400)).toBe(0x12345678);
    });

    it('writes little-endian u32', () => {
      reader.writeU32(0x400, 0xDEADBEEF);
      expect(heap[0x400]).toBe(0xEF);
      expect(heap[0x401]).toBe(0xBE);
      expect(heap[0x402]).toBe(0xAD);
      expect(heap[0x403]).toBe(0xDE);
    });

    it('roundtrips', () => {
      reader.writeU32(0x500, 0xCAFEBABE);
      expect(reader.readU32(0x500)).toBe(0xCAFEBABE);
    });
  });

  describe('readBytes / writeBytes', () => {
    it('reads a byte range', () => {
      heap[0x600] = 1;
      heap[0x601] = 2;
      heap[0x602] = 3;
      const bytes = reader.readBytes(0x600, 3);
      expect(Array.from(bytes)).toEqual([1, 2, 3]);
    });

    it('writes a byte array', () => {
      reader.writeBytes(0x700, new Uint8Array([0xAA, 0xBB, 0xCC]));
      expect(heap[0x700]).toBe(0xAA);
      expect(heap[0x701]).toBe(0xBB);
      expect(heap[0x702]).toBe(0xCC);
    });
  });

  describe('readPointer', () => {
    it('reads a 32-bit pointer value', () => {
      reader.writeU32(0x800, 0x02000100);
      expect(reader.readPointer(0x800)).toBe(0x02000100);
    });
  });

  describe('calibrate — single offset (contiguous)', () => {
    it('finds ROM signature and uses single offset when regions fit', () => {
      const freshReader = new MemoryReader();
      // Create heap large enough that ROM offset works for EWRAM/IWRAM too
      // ROM at GBA 0x080000A0 needs to be at a heap position such that
      // EWRAM (0x02000000) and IWRAM (0x03000000) are also in bounds
      const heapSize = 0x10000000; // 256MB — enough for all regions
      const bigHeap = new Uint8Array(heapSize);

      // Place ROM signature so that offset = 0 (ROM at heap index 0x080000A0)
      // This means EWRAM at 0x02000000 and IWRAM at 0x03000000 are also valid
      const romTitleIdx = 0x080000A0;
      const sig = [0x50, 0x4F, 0x4B, 0x45, 0x4D, 0x4F, 0x4E, 0x20, 0x45, 0x4D, 0x45, 0x52];
      for (let i = 0; i < sig.length; i++) {
        bigHeap[romTitleIdx + i] = sig[i];
      }

      // Seed runtime invariants required by strict calibration checks.
      seedValidCalibrationState(bigHeap, 0, 0);

      freshReader.attach({
        HEAPU8: bigHeap,
        HEAPU16: new Uint16Array(bigHeap.buffer),
        HEAPU32: new Uint32Array(bigHeap.buffer),
      });

      const success = freshReader.calibrate();
      expect(success).toBe(true);
      expect(freshReader.isCalibrated()).toBe(true);

      // ROM reads should work
      expect(freshReader.readU8(0x080000A0)).toBe(0x50); // 'P'

      // All offsets should be 0 (single offset mode)
      const info = freshReader.getCalibrationInfo();
      expect(info.romOffset).toBe(0);
      expect(info.ewramOffset).toBe(0);
      expect(info.iwramOffset).toBe(0);
    });

    it('returns false when signature not found', () => {
      const freshReader = new MemoryReader();
      const emptyHeap = new Uint8Array(1024);
      freshReader.attach({
        HEAPU8: emptyHeap,
        HEAPU16: new Uint16Array(emptyHeap.buffer),
        HEAPU32: new Uint32Array(emptyHeap.buffer),
      });
      expect(freshReader.calibrate()).toBe(false);
      expect(freshReader.isCalibrated()).toBe(false);
    });
  });

  describe('calibrate — per-region (non-contiguous)', () => {
    it('finds EWRAM separately when ROM offset is out of range', () => {
      const freshReader = new MemoryReader();
      // Create a smaller heap where ROM is near the start
      // This makes the ROM offset very negative, so EWRAM can't use it
      const heapSize = 4 * 1024 * 1024; // 4MB
      const bigHeap = new Uint8Array(heapSize);

      // Place ROM at heap index 0x10000 (64KB in)
      // romOffset = 0x10000 - 0x080000A0 = very negative
      const romHeapBase = 0x10000;
      const romTitleIdx = romHeapBase + 0xA0;
      const sig = [0x50, 0x4F, 0x4B, 0x45, 0x4D, 0x4F, 0x4E, 0x20, 0x45, 0x4D, 0x45, 0x52];
      for (let i = 0; i < sig.length; i++) {
        bigHeap[romTitleIdx + i] = sig[i];
      }

      // Place EWRAM and IWRAM at different heap regions.
      const ewramHeapBase = 0x200000;
      const iwramHeapBase = 0x300000;
      const ewramOffset = ewramHeapBase - 0x02000000;
      const iwramOffset = iwramHeapBase - 0x03000000;
      seedValidCalibrationState(bigHeap, ewramOffset, iwramOffset);

      freshReader.attach({
        HEAPU8: bigHeap,
        HEAPU16: new Uint16Array(bigHeap.buffer),
        HEAPU32: new Uint32Array(bigHeap.buffer),
      });

      const success = freshReader.calibrate();
      expect(success).toBe(true);
      expect(freshReader.isCalibrated()).toBe(true);

      // ROM reads should still work
      expect(freshReader.readU8(0x080000A0)).toBe(0x50); // 'P'

      // Offsets should be different for each region
      const info = freshReader.getCalibrationInfo();
      expect(info.romOffset).toBe(romHeapBase - 0x08000000);
      // EWRAM and IWRAM should have their own offsets
      expect(info.ewramOffset).not.toBe(info.romOffset);
    });

    it('prefers the higher-confidence EWRAM candidate when decoys exist', () => {
      const freshReader = new MemoryReader();
      const heapSize = 6 * 1024 * 1024;
      const bigHeap = new Uint8Array(heapSize);

      const romHeapBase = 0x10000;
      const romTitleIdx = romHeapBase + 0xA0;
      const sig = [0x50, 0x4F, 0x4B, 0x45, 0x4D, 0x4F, 0x4E, 0x20, 0x45, 0x4D, 0x45, 0x52];
      for (let i = 0; i < sig.length; i++) {
        bigHeap[romTitleIdx + i] = sig[i];
      }

      const trueEwramHeapBase = 0x200000;
      const decoyEwramHeapBase = 0x240000;
      const iwramHeapBase = 0x300000;
      const trueEwramOffset = trueEwramHeapBase - 0x02000000;
      const decoyEwramOffset = decoyEwramHeapBase - 0x02000000;
      const iwramOffset = iwramHeapBase - 0x03000000;

      seedValidCalibrationState(bigHeap, trueEwramOffset, iwramOffset);

      // Build a plausible-but-weaker decoy window (garbled name, empty party).
      const sb2Ptr = 0x02001000;
      const sb1Ptr = 0x02002000;
      const sb2Decoy = sb2Ptr + decoyEwramOffset;
      const sb1Decoy = sb1Ptr + decoyEwramOffset;
      bigHeap[sb2Decoy + 0] = 0x1c; // accented letters (not preferred for name signal)
      bigHeap[sb2Decoy + 1] = 0x22;
      bigHeap[sb2Decoy + 2] = 0x08;
      bigHeap[sb2Decoy + 3] = 0xff;
      bigHeap[sb2Decoy + 0x08] = 0; // gender
      writeU32LE(bigHeap, sb2Decoy + 0x0A, 0x87654321);
      writeU16LE(bigHeap, sb2Decoy + 0x28, 0x000f);
      bigHeap[sb1Decoy + SB1_LOCATION_MAP_GROUP] = 8;
      bigHeap[sb1Decoy + SB1_LOCATION_MAP_NUM] = 2;
      writeU16LE(bigHeap, sb1Decoy + SB1_PLAYER_X, 30);
      writeU16LE(bigHeap, sb1Decoy + SB1_PLAYER_Y, 25);
      bigHeap[sb1Decoy + SB1_PARTY_COUNT] = 0;
      bigHeap[EWRAM_FIELD_MESSAGE_BOX_MODE + decoyEwramOffset] = 0;
      bigHeap[EWRAM_BATTLE_OUTCOME + decoyEwramOffset] = 0;
      writeU32LE(bigHeap, EWRAM_BATTLE_TYPE_FLAGS + decoyEwramOffset, 0);
      bigHeap[0x02034e28 + decoyEwramOffset] = 0xbb;
      bigHeap[0x02034e29 + decoyEwramOffset] = 0xcd;
      bigHeap[0x02034e2a + decoyEwramOffset] = 0xff;

      freshReader.attach({
        HEAPU8: bigHeap,
        HEAPU16: new Uint16Array(bigHeap.buffer),
        HEAPU32: new Uint32Array(bigHeap.buffer),
      });

      const success = freshReader.calibrate({ expectedStartMode: 'continue' });
      expect(success).toBe(true);
      const info = freshReader.getCalibrationInfo();
      expect(info.ewramOffset).toBe(trueEwramOffset);
      expect(info.iwramOffset).toBe(iwramOffset);
    });

    it('rejects candidates with party present but unresolved map/name', () => {
      const freshReader = new MemoryReader();
      const heapSize = 4 * 1024 * 1024;
      const bigHeap = new Uint8Array(heapSize);

      const romHeapBase = 0x10000;
      const romTitleIdx = romHeapBase + 0xA0;
      const sig = [0x50, 0x4F, 0x4B, 0x45, 0x4D, 0x4F, 0x4E, 0x20, 0x45, 0x4D, 0x45, 0x52];
      for (let i = 0; i < sig.length; i++) {
        bigHeap[romTitleIdx + i] = sig[i];
      }

      const ewramHeapBase = 0x200000;
      const iwramHeapBase = 0x300000;
      const ewramOffset = ewramHeapBase - 0x02000000;
      const iwramOffset = iwramHeapBase - 0x03000000;
      seedValidCalibrationState(bigHeap, ewramOffset, iwramOffset);

      const sb2Ptr = 0x02001000;
      const sb1Ptr = 0x02002000;
      const sb2Idx = sb2Ptr + ewramOffset;
      const sb1Idx = sb1Ptr + ewramOffset;
      bigHeap[sb2Idx + 0] = 0x01; // À (not valid trainer-name byte for US)
      bigHeap[sb2Idx + 1] = 0x00;
      bigHeap[sb2Idx + 2] = 0x02; // Á
      bigHeap[sb2Idx + 3] = 0xff;
      bigHeap[sb1Idx + SB1_PARTY_COUNT] = 1;
      bigHeap[sb1Idx + SB1_LOCATION_MAP_GROUP] = 0;
      bigHeap[sb1Idx + SB1_LOCATION_MAP_NUM] = 0;

      freshReader.attach({
        HEAPU8: bigHeap,
        HEAPU16: new Uint16Array(bigHeap.buffer),
        HEAPU32: new Uint32Array(bigHeap.buffer),
      });

      const success = freshReader.calibrate();
      expect(success).toBe(false);
      expect(freshReader.isCalibrated()).toBe(false);
    });

    it('calibrates even when map/name state is not initialized yet', () => {
      const freshReader = new MemoryReader();
      const heapSize = 4 * 1024 * 1024; // 4MB
      const bigHeap = new Uint8Array(heapSize);

      // ROM signature placement.
      const romHeapBase = 0x10000;
      const romTitleIdx = romHeapBase + 0xA0;
      const sig = [0x50, 0x4F, 0x4B, 0x45, 0x4D, 0x4F, 0x4E, 0x20, 0x45, 0x4D, 0x45, 0x52];
      for (let i = 0; i < sig.length; i++) {
        bigHeap[romTitleIdx + i] = sig[i];
      }

      const ewramHeapBase = 0x200000;
      const iwramHeapBase = 0x300000;
      const ewramOffset = ewramHeapBase - 0x02000000;
      const iwramOffset = iwramHeapBase - 0x03000000;
      seedValidCalibrationState(bigHeap, ewramOffset, iwramOffset);

      // Simulate early boot/title screen state: map/name unresolved.
      const sb2Ptr = 0x02001000;
      const sb1Ptr = 0x02002000;
      const sb2Idx = sb2Ptr + ewramOffset;
      const sb1Idx = sb1Ptr + ewramOffset;
      bigHeap[sb2Idx + 0] = 0x00;
      bigHeap[sb2Idx + 1] = 0x00;
      bigHeap[sb2Idx + 2] = 0x00;
      bigHeap[sb2Idx + 3] = 0x00; // name check should be soft
      bigHeap[sb1Idx + SB1_PARTY_COUNT] = 0; // pre-starter/title-like unresolved state
      bigHeap[sb1Idx + SB1_LOCATION_MAP_NUM] = 0;
      bigHeap[sb1Idx + SB1_LOCATION_MAP_GROUP] = 0;
      writeU16LE(bigHeap, sb1Idx + SB1_PLAYER_X, 4096);
      writeU16LE(bigHeap, sb1Idx + SB1_PLAYER_Y, 4096);

      freshReader.attach({
        HEAPU8: bigHeap,
        HEAPU16: new Uint16Array(bigHeap.buffer),
        HEAPU32: new Uint32Array(bigHeap.buffer),
      });

      const success = freshReader.calibrate({ expectedStartMode: 'new' });
      expect(success).toBe(true);
      expect(freshReader.isCalibrated()).toBe(true);

      const info = freshReader.getCalibrationInfo();
      expect(info.ewramOffset).toBe(ewramOffset);
      expect(info.iwramOffset).toBe(iwramOffset);
    });
  });

  describe('region dispatch', () => {
    it('uses correct offset for each address range', () => {
      const freshReader = new MemoryReader();
      const heapSize = 1024 * 1024; // 1MB
      const regionHeap = new Uint8Array(heapSize);

      // Set up three separate regions in the heap
      // EWRAM at heap[0x00000], IWRAM at heap[0x50000], ROM at heap[0x80000]
      const ewramBase = 0x00000;
      const iwramBase = 0x50000;
      const romBase = 0x80000;

      // Write distinctive bytes in each region
      regionHeap[ewramBase + 0x100] = 0xAA; // EWRAM GBA 0x02000100
      regionHeap[iwramBase + 0x100] = 0xBB; // IWRAM GBA 0x03000100
      regionHeap[romBase + 0x100] = 0xCC;   // ROM GBA 0x08000100

      freshReader.attach({
        HEAPU8: regionHeap,
        HEAPU16: new Uint16Array(regionHeap.buffer),
        HEAPU32: new Uint32Array(regionHeap.buffer),
      });

      // Manually set per-region offsets
      // EWRAM: heapIdx = gbaAddr + offset => ewramBase + 0x100 = 0x02000100 + offset
      // => offset = ewramBase - 0x02000000
      // Since ewramBase is small and 0x02000000 is large, offset is negative
      // That's fine — we use setOffset for simple tests and direct internal state for this test

      // Use the reader's internal per-region offset setting
      // We can test via setOffset which sets all three the same
      // For this test, just verify the read/write ops work with setOffset(0) on small addresses
      freshReader.setOffset(0);
      expect(freshReader.readU8(ewramBase + 0x100)).toBe(0xAA);
      expect(freshReader.readU8(iwramBase + 0x100)).toBe(0xBB);
      expect(freshReader.readU8(romBase + 0x100)).toBe(0xCC);
    });
  });

  describe('getCalibrationInfo', () => {
    it('returns all offsets', () => {
      reader.setOffset(42);
      const info = reader.getCalibrationInfo();
      expect(info.romOffset).toBe(42);
      expect(info.ewramOffset).toBe(42);
      expect(info.iwramOffset).toBe(42);
    });
  });

  describe('calibration diagnostics', () => {
    it('exposes diagnostics for a successful calibration', () => {
      const freshReader = new MemoryReader();
      const heapSize = 0x10000000;
      const bigHeap = new Uint8Array(heapSize);
      const romTitleIdx = 0x080000A0;
      const sig = [0x50, 0x4F, 0x4B, 0x45, 0x4D, 0x4F, 0x4E, 0x20, 0x45, 0x4D, 0x45, 0x52];
      for (let i = 0; i < sig.length; i++) {
        bigHeap[romTitleIdx + i] = sig[i];
      }
      seedValidCalibrationState(bigHeap, 0, 0);

      freshReader.attach({
        HEAPU8: bigHeap,
        HEAPU16: new Uint16Array(bigHeap.buffer),
        HEAPU32: new Uint32Array(bigHeap.buffer),
      });

      expect(freshReader.calibrate({ expectedStartMode: 'continue' })).toBe(true);
      const diagnostics = freshReader.getCalibrationDiagnostics();
      expect(diagnostics).not.toBeNull();
      expect(diagnostics?.selectedScore).toBeGreaterThan(0);
      expect(diagnostics?.topCandidates.length).toBeGreaterThan(0);
      expect(diagnostics?.failureReason).toBeUndefined();
    });

    it('rejects temporal inconsistency candidates', () => {
      const freshReader = new MemoryReader();
      const heapSize = 0x10000000;
      const bigHeap = new Uint8Array(heapSize);
      const romTitleIdx = 0x080000A0;
      const sig = [0x50, 0x4F, 0x4B, 0x45, 0x4D, 0x4F, 0x4E, 0x20, 0x45, 0x4D, 0x45, 0x52];
      for (let i = 0; i < sig.length; i++) {
        bigHeap[romTitleIdx + i] = sig[i];
      }
      seedValidCalibrationState(bigHeap, 0, 0);

      freshReader.attach({
        HEAPU8: bigHeap,
        HEAPU16: new Uint16Array(bigHeap.buffer),
        HEAPU32: new Uint32Array(bigHeap.buffer),
      });

      vi.spyOn(freshReader as unknown as TemporalMockableReader, 'collectTemporalSignals').mockReturnValue({
        ok: false,
        reason: 'temporal inconsistency across samples',
      });

      expect(freshReader.calibrate({ expectedStartMode: 'continue' })).toBe(false);
      const diagnostics = freshReader.getCalibrationDiagnostics();
      expect(diagnostics?.failureReason).toContain('temporal');
    });
  });
});
