import type { mGBAEmulator } from '@thenick775/mgba-wasm';

export type EmulatorModule = mGBAEmulator;

let moduleInstance: EmulatorModule | null = null;
let moduleInitPromise: Promise<EmulatorModule> | null = null;

function ensureRuntimeDirs(module: EmulatorModule): void {
  // Minimal in-memory fallback when IDBFS sync is unavailable/corrupt.
  const dirs = [
    '/data',
    '/autosave',
    '/data/saves',
    '/data/states',
    '/data/games',
    '/data/cheats',
    '/data/screenshots',
    '/data/patches',
    '/rom',
  ];
  for (const dir of dirs) {
    try {
      module.FS.mkdir(dir);
    } catch {
      // Directory likely exists.
    }
  }
}

function shouldAttemptIdbRecovery(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /IndexedDB|IDBFS|Error syncing app data|reading 'mode'|storeLocalEntry/i.test(message);
}

async function deleteDatabaseSafe(name: string): Promise<void> {
  if (typeof indexedDB === 'undefined') return;

  await new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolve();
    };

    try {
      const req = indexedDB.deleteDatabase(name);
      req.onsuccess = () => done();
      req.onerror = () => done();
      req.onblocked = () => done();
    } catch {
      done();
    }
  });
}

async function clearMgbaIndexedDb(): Promise<void> {
  await Promise.all([
    deleteDatabaseSafe('/data'),
    deleteDatabaseSafe('/autosave'),
  ]);
}

/**
 * Initialize the mGBA WASM emulator.
 * Must be called once with a canvas element.
 * Returns the module instance for memory access and control.
 */
export async function initEmulator(canvas: HTMLCanvasElement): Promise<EmulatorModule> {
  if (moduleInstance) return moduleInstance;
  if (moduleInitPromise) return moduleInitPromise;

  moduleInitPromise = (async () => {
    // Dynamic import to handle WASM loading
    const mGBA = (await import('@thenick775/mgba-wasm')).default;

    const createModule = async (): Promise<EmulatorModule> => {
      return mGBA({ canvas });
    };

    let module = await createModule();
    try {
      await module.FSInit();
    } catch (firstErr) {
      if (!shouldAttemptIdbRecovery(firstErr)) {
        throw firstErr;
      }

      console.warn(
        '[Pokemon AI] FSInit failed; clearing mGBA IndexedDB and retrying once:',
        firstErr,
      );
      await clearMgbaIndexedDb();

      module = await createModule();
      try {
        await module.FSInit();
      } catch (secondErr) {
        // Keep emulator usable even if persistence is broken.
        console.warn(
          '[Pokemon AI] FSInit retry failed; using in-memory filesystem fallback:',
          secondErr,
        );
        ensureRuntimeDirs(module);
      }
    }

    moduleInstance = module;
    return module;
  })();

  try {
    return await moduleInitPromise;
  } catch (err) {
    moduleInitPromise = null;
    throw err;
  }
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
  const romPath = `/data/games/${file.name}`;

  // Upload the ROM file to the virtual filesystem
  const buffer = await file.arrayBuffer();
  const data = new Uint8Array(buffer);

  // Ensure the /data/games directory exists in the virtual FS
  try {
    module.FS.mkdir('/data');
  } catch {
    // Directory may already exist — that's fine
  }
  try {
    module.FS.mkdir('/data/games');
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
  moduleInitPromise = null;
}
