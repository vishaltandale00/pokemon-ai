import { MemoryReader } from './reader';
import {
  EWRAM_FIELD_MESSAGE_BOX_MODE,
  FIELD_MESSAGE_BOX_HIDDEN,
} from './addresses';

export type DialogueEvent = 'opened' | 'closed' | 'none';

/**
 * Detects dialogue box state transitions by polling sFieldMessageBoxMode.
 * Call poll() each frame to detect when dialogue opens or closes.
 */
export class DialogueDetector {
  private previousMode: number = FIELD_MESSAGE_BOX_HIDDEN;
  private reader: MemoryReader;
  private _isActive: boolean = false;

  constructor(reader: MemoryReader) {
    this.reader = reader;
  }

  /**
   * Poll the dialogue state. Call once per frame.
   * Returns 'opened' on rising edge (HIDDEN -> active),
   * 'closed' on falling edge (active -> HIDDEN),
   * 'none' if no change.
   */
  poll(): DialogueEvent {
    if (!this.reader.isAttached() || !this.reader.isCalibrated()) {
      return 'none';
    }

    const currentMode = this.reader.readU8(EWRAM_FIELD_MESSAGE_BOX_MODE);
    const prevMode = this.previousMode;
    this.previousMode = currentMode;

    // Rising edge: HIDDEN -> anything active
    if (prevMode === FIELD_MESSAGE_BOX_HIDDEN && currentMode !== FIELD_MESSAGE_BOX_HIDDEN) {
      this._isActive = true;
      return 'opened';
    }

    // Falling edge: active -> HIDDEN
    if (prevMode !== FIELD_MESSAGE_BOX_HIDDEN && currentMode === FIELD_MESSAGE_BOX_HIDDEN) {
      this._isActive = false;
      return 'closed';
    }

    return 'none';
  }

  /**
   * Whether a dialogue box is currently active.
   */
  get isActive(): boolean {
    return this._isActive;
  }

  /**
   * Reset the detector state (e.g., after battle transition).
   */
  reset(): void {
    this.previousMode = FIELD_MESSAGE_BOX_HIDDEN;
    this._isActive = false;
  }
}
