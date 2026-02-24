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

/**
 * Register frame callbacks for the AI engine.
 * videoFrameEndedCallback fires after each frame is rendered.
 */
export function registerFrameCallback(
  module: EmulatorModule,
  onFrameEnd: () => void,
): void {
  module.addCoreCallbacks({
    videoFrameEndedCallback: onFrameEnd,
  });
}
