import { describe, it, expect, beforeEach, vi } from 'vitest';
import { DialogueDetector } from './dialogue-detector';
import type { MemoryReader } from './reader';
import {
  FIELD_MESSAGE_BOX_HIDDEN,
  FIELD_MESSAGE_BOX_NORMAL,
  FIELD_MESSAGE_BOX_AUTO_SCROLL,
} from './addresses';

// ── Mock MemoryReader ─────────────────────────────────────────────────────────

function createMockReader(overrides?: Partial<MemoryReader>) {
  return {
    isAttached: vi.fn(() => true),
    isCalibrated: vi.fn(() => true),
    readU8: vi.fn(() => FIELD_MESSAGE_BOX_HIDDEN),
    ...overrides,
  } as unknown as MemoryReader;
}

describe('DialogueDetector', () => {
  let reader: ReturnType<typeof createMockReader>;
  let detector: DialogueDetector;

  beforeEach(() => {
    reader = createMockReader();
    detector = new DialogueDetector(reader);
  });

  // ── Returns 'none' when not attached ──────────────────────────────────

  describe('when not attached', () => {
    it('returns "none" when reader is not attached', () => {
      (reader.isAttached as ReturnType<typeof vi.fn>).mockReturnValue(false);
      expect(detector.poll()).toBe('none');
    });

    it('returns "none" when reader is not calibrated', () => {
      (reader.isCalibrated as ReturnType<typeof vi.fn>).mockReturnValue(false);
      expect(detector.poll()).toBe('none');
    });
  });

  // ── Returns 'opened' on HIDDEN -> NORMAL transition ───────────────────

  describe('rising edge detection', () => {
    it('returns "opened" on HIDDEN -> NORMAL transition', () => {
      // First poll: HIDDEN (initial state is HIDDEN, read returns HIDDEN) -> no change
      (reader.readU8 as ReturnType<typeof vi.fn>).mockReturnValue(FIELD_MESSAGE_BOX_HIDDEN);
      expect(detector.poll()).toBe('none');

      // Second poll: HIDDEN -> NORMAL
      (reader.readU8 as ReturnType<typeof vi.fn>).mockReturnValue(FIELD_MESSAGE_BOX_NORMAL);
      expect(detector.poll()).toBe('opened');
    });

    it('returns "opened" on HIDDEN -> AUTO_SCROLL transition', () => {
      (reader.readU8 as ReturnType<typeof vi.fn>).mockReturnValue(FIELD_MESSAGE_BOX_AUTO_SCROLL);
      expect(detector.poll()).toBe('opened');
    });
  });

  // ── Returns 'closed' on NORMAL -> HIDDEN transition ───────────────────

  describe('falling edge detection', () => {
    it('returns "closed" on NORMAL -> HIDDEN transition', () => {
      // Open the dialogue first
      (reader.readU8 as ReturnType<typeof vi.fn>).mockReturnValue(FIELD_MESSAGE_BOX_NORMAL);
      detector.poll(); // opened

      // Now close it
      (reader.readU8 as ReturnType<typeof vi.fn>).mockReturnValue(FIELD_MESSAGE_BOX_HIDDEN);
      expect(detector.poll()).toBe('closed');
    });
  });

  // ── Returns 'none' when state doesn't change ─────────────────────────

  describe('no change', () => {
    it('returns "none" when state stays HIDDEN', () => {
      (reader.readU8 as ReturnType<typeof vi.fn>).mockReturnValue(FIELD_MESSAGE_BOX_HIDDEN);
      expect(detector.poll()).toBe('none');
      expect(detector.poll()).toBe('none');
    });

    it('returns "none" when state stays NORMAL', () => {
      // Open first
      (reader.readU8 as ReturnType<typeof vi.fn>).mockReturnValue(FIELD_MESSAGE_BOX_NORMAL);
      detector.poll(); // opened

      // Stay normal
      expect(detector.poll()).toBe('none');
      expect(detector.poll()).toBe('none');
    });
  });

  // ── isActive tracks state correctly ───────────────────────────────────

  describe('isActive', () => {
    it('starts as false', () => {
      expect(detector.isActive).toBe(false);
    });

    it('becomes true after dialogue opens', () => {
      (reader.readU8 as ReturnType<typeof vi.fn>).mockReturnValue(FIELD_MESSAGE_BOX_NORMAL);
      detector.poll();
      expect(detector.isActive).toBe(true);
    });

    it('becomes false after dialogue closes', () => {
      // Open
      (reader.readU8 as ReturnType<typeof vi.fn>).mockReturnValue(FIELD_MESSAGE_BOX_NORMAL);
      detector.poll();
      expect(detector.isActive).toBe(true);

      // Close
      (reader.readU8 as ReturnType<typeof vi.fn>).mockReturnValue(FIELD_MESSAGE_BOX_HIDDEN);
      detector.poll();
      expect(detector.isActive).toBe(false);
    });

    it('stays false when not attached', () => {
      (reader.isAttached as ReturnType<typeof vi.fn>).mockReturnValue(false);
      detector.poll();
      expect(detector.isActive).toBe(false);
    });
  });

  // ── reset() clears state ──────────────────────────────────────────────

  describe('reset()', () => {
    it('clears isActive', () => {
      (reader.readU8 as ReturnType<typeof vi.fn>).mockReturnValue(FIELD_MESSAGE_BOX_NORMAL);
      detector.poll();
      expect(detector.isActive).toBe(true);

      detector.reset();
      expect(detector.isActive).toBe(false);
    });

    it('resets previousMode so next non-HIDDEN triggers opened', () => {
      // Open and close a dialogue
      (reader.readU8 as ReturnType<typeof vi.fn>).mockReturnValue(FIELD_MESSAGE_BOX_NORMAL);
      detector.poll(); // opened

      (reader.readU8 as ReturnType<typeof vi.fn>).mockReturnValue(FIELD_MESSAGE_BOX_HIDDEN);
      detector.poll(); // closed

      // Reset
      detector.reset();

      // Opening again should return 'opened'
      (reader.readU8 as ReturnType<typeof vi.fn>).mockReturnValue(FIELD_MESSAGE_BOX_NORMAL);
      expect(detector.poll()).toBe('opened');
    });
  });
});
