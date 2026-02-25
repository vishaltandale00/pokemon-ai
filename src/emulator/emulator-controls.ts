import type { EmulatorModule } from './mgba-init';

export function pauseEmulator(module: EmulatorModule): void {
  module.pauseGame();
}

export function resumeEmulator(module: EmulatorModule): void {
  module.resumeGame();
}

export function setSpeed(module: EmulatorModule, multiplier: number): void {
  module.setFastForwardMultiplier(multiplier);
}

export function saveState(module: EmulatorModule, slot: number): boolean {
  return module.saveState(slot);
}

export function loadState(module: EmulatorModule, slot: number): boolean {
  return module.loadState(slot);
}

export function pressButton(module: EmulatorModule, button: string): void {
  module.buttonPress(button);
}

export function releaseButton(module: EmulatorModule, button: string): void {
  module.buttonUnpress(button);
}

type CoreCallbackModule = EmulatorModule & {
  addFunction?: (fn: (...args: unknown[]) => unknown, sig: string) => number;
  removeFunction?: (ptr: number) => void;
  _addCoreCallbacks?: (
    alarmPtr: number,
    crashedPtr: number,
    keysReadPtr: number,
    saveDataUpdatedPtr: number,
    frameEndedPtr: number,
    frameStartedPtr: number,
    autoSaveCapturedPtr: number,
    autoSaveLoadedPtr: number,
  ) => void;
  __pokemonAiFrameEndedPtr?: number;
};

/**
 * Register frame callbacks for the AI engine.
 * videoFrameEndedCallback fires after each frame is rendered.
 */
export function registerFrameCallback(
  module: EmulatorModule,
  onFrameEnd: () => void,
): void {
  const raw = module as CoreCallbackModule;
  if (typeof raw.addFunction === 'function' && typeof raw._addCoreCallbacks === 'function') {
    if (typeof raw.__pokemonAiFrameEndedPtr === 'number' && typeof raw.removeFunction === 'function') {
      try {
        raw.removeFunction(raw.__pokemonAiFrameEndedPtr);
      } catch {
        // Ignore stale pointer cleanup failures.
      }
    }

    // mGBA core callback ABI is void(void) for frame-end callbacks.
    // Using the raw export avoids wrapper signature issues in some builds.
    const ptr = raw.addFunction(onFrameEnd, 'v');
    raw.__pokemonAiFrameEndedPtr = ptr;
    raw._addCoreCallbacks(0, 0, 0, 0, ptr, 0, 0, 0);
    return;
  }

  module.addCoreCallbacks({
    videoFrameEndedCallback: onFrameEnd,
  });
}
