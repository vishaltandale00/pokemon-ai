import type { mGBAEmulator } from '@thenick775/mgba-wasm';

export type EmulatorModule = mGBAEmulator;
export type RomStartMode = 'continue' | 'new';
export interface LoadRomOptions {
  mode?: RomStartMode;
}

export interface ClearRomProgressOptions {
  includeStates?: boolean;
}

let moduleInstance: EmulatorModule | null = null;
let moduleInitPromise: Promise<EmulatorModule> | null = null;

function ensureCrossOriginIsolationForMgba(): void {
  if (typeof window === 'undefined') return;
  if (window.crossOriginIsolated) return;

  const host = window.location.hostname;
  const origin = window.location.origin;
  const isLocalDevHost = host === 'localhost' || host === '127.0.0.1';
  const hostHint = isLocalDevHost
    ? 'Hard refresh the page after clearing stale service workers.'
    : `Open the app on http://localhost:<port> (current origin: ${origin}).`;

  throw new Error(
    'SharedArrayBuffer is unavailable because this page is not cross-origin isolated. ' +
    `mGBA requires COOP/COEP and a secure context. ${hostHint}`,
  );
}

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

  ensureCrossOriginIsolationForMgba();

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

export function getRomBaseName(fileName: string): string {
  const trimmed = fileName.trim();
  if (!trimmed) return 'game';
  const normalized = trimmed.replace(/\\/g, '/');
  const leaf = normalized.split('/').pop() || normalized;
  const dot = leaf.lastIndexOf('.');
  if (dot <= 0) return leaf;
  return leaf.slice(0, dot);
}

export function getRomSavePath(fileName: string): string {
  return `/data/saves/${getRomBaseName(fileName)}.sav`;
}

export function getRomAutoSavePath(fileName: string): string {
  return `/autosave/${getRomBaseName(fileName)}_auto.ss`;
}

function removeFileIfPresent(module: EmulatorModule, filePath: string): void {
  try {
    if (!module.FS.analyzePath(filePath).exists) return;
    module.FS.unlink(filePath);
  } catch {
    // best-effort cleanup only
  }
}

export async function clearRomProgress(
  module: EmulatorModule,
  romFileName: string,
  options: ClearRomProgressOptions = {},
): Promise<void> {
  const includeStates = options.includeStates === true;
  const romBase = getRomBaseName(romFileName);

  removeFileIfPresent(module, getRomSavePath(romFileName));
  removeFileIfPresent(module, getRomAutoSavePath(romFileName));

  if (includeStates) {
    try {
      const entries = module.FS.readdir('/data/states');
      for (const entry of entries) {
        if (entry === '.' || entry === '..') continue;
        if (!entry.startsWith(romBase)) continue;
        removeFileIfPresent(module, `/data/states/${entry}`);
      }
    } catch {
      // best-effort cleanup only
    }
  }

  try {
    await module.FSSync();
  } catch {
    // Persistence sync can fail in browsers with disabled IDBFS.
  }
}

/**
 * Load a ROM file into the emulator.
 */
export async function loadRom(
  module: EmulatorModule,
  file: File,
  options: LoadRomOptions = {},
): Promise<boolean> {
  const mode: RomStartMode = options.mode ?? 'continue';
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

  if (mode === 'new') {
    await clearRomProgress(module, file.name, { includeStates: false });
  }

  module.FS.writeFile(romPath, data);
  console.log(`[Pokemon AI] ROM written to VFS: ${romPath} (${data.length} bytes)`);

  // Load the game — loadGame may return boolean or void depending on version
  const result = module.loadGame(romPath);
  console.log(`[Pokemon AI] loadGame result:`, result);
  try {
    const activeSavePath = (module as unknown as { saveName?: string }).saveName;
    const saveExists = activeSavePath
      ? module.FS.analyzePath(activeSavePath).exists
      : false;
    console.log('[Pokemon AI] Active save path:', activeSavePath ?? '<none>', 'exists=', saveExists);
  } catch {
    // best-effort diagnostics only
  }
  return result !== false;
}

/**
 * Reset the module reference (for testing/cleanup).
 */
export function resetEmulator(): void {
  moduleInstance = null;
  moduleInitPromise = null;
}
