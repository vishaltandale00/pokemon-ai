import type { mGBAEmulator } from '@thenick775/mgba-wasm';

export type EmulatorModule = mGBAEmulator;

let moduleInstance: EmulatorModule | null = null;

/**
 * Initialize the mGBA WASM emulator.
 * Must be called once with a canvas element.
 * Returns the module instance for memory access and control.
 */
export async function initEmulator(canvas: HTMLCanvasElement): Promise<EmulatorModule> {
  if (moduleInstance) return moduleInstance;
  
  // Dynamic import to handle WASM loading
  const mGBA = (await import('@thenick775/mgba-wasm')).default;
  
  const module = await mGBA({ canvas });
  await module.FSInit();
  
  moduleInstance = module;
  return module;
}

/**
 * Get the current emulator module instance.
 * Returns null if not initialized.
 */
export function getEmulator(): EmulatorModule | null {
  return moduleInstance;
}

/**
 * Load a ROM file into the emulator.
 */
export async function loadRom(module: EmulatorModule, file: File): Promise<boolean> {
  const romPath = `/rom/${file.name}`;
  
  // Upload the ROM file to the virtual filesystem
  const buffer = await file.arrayBuffer();
  const data = new Uint8Array(buffer);

  // Ensure the /rom directory exists in the virtual FS
  try {
    module.FS.mkdir('/rom');
  } catch {
    // Directory may already exist — that's fine
  }
  
  module.FS.writeFile(romPath, data);
  console.log(`[Pokemon AI] ROM written to VFS: ${romPath} (${data.length} bytes)`);
  
  // Load the game — loadGame may return boolean or void depending on version
  const result = module.loadGame(romPath);
  console.log(`[Pokemon AI] loadGame result:`, result);
  return result !== false;
}

/**
 * Reset the module reference (for testing/cleanup).
 */
export function resetEmulator(): void {
  moduleInstance = null;
}
