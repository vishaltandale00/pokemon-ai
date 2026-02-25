import { describe, expect, it, vi } from 'vitest';
import {
  clearRomProgress,
  getRomAutoSavePath,
  getRomBaseName,
  getRomSavePath,
  loadRom,
  type EmulatorModule,
} from './mgba-init';

interface ModuleHarness {
  module: EmulatorModule;
  files: Set<string>;
  mkdirMock: ReturnType<typeof vi.fn>;
  writeFileMock: ReturnType<typeof vi.fn>;
  loadGameMock: ReturnType<typeof vi.fn>;
  fsSyncMock: ReturnType<typeof vi.fn>;
}

function createModuleHarness(initialFiles: string[] = []): ModuleHarness {
  const files = new Set(initialFiles);
  const mkdirMock = vi.fn();
  const writeFileMock = vi.fn((filePath: string, _data: Uint8Array) => {
    files.add(filePath);
  });
  const loadGameMock = vi.fn(() => true);
  const fsSyncMock = vi.fn(async () => undefined);

  const module = {
    FS: {
      analyzePath: (filePath: string) => ({ exists: files.has(filePath) }),
      unlink: (filePath: string) => {
        if (!files.has(filePath)) {
          throw new Error(`Missing: ${filePath}`);
        }
        files.delete(filePath);
      },
      readdir: (dirPath: string) => {
        if (dirPath !== '/data/states') {
          throw new Error(`Unsupported directory: ${dirPath}`);
        }
        const stateNames = Array.from(files)
          .filter((entry) => entry.startsWith('/data/states/'))
          .map((entry) => entry.slice('/data/states/'.length));
        return ['.', '..', ...stateNames];
      },
      mkdir: mkdirMock,
      writeFile: writeFileMock,
    },
    FSSync: fsSyncMock,
    loadGame: loadGameMock,
  } as unknown as EmulatorModule;

  return {
    module,
    files,
    mkdirMock,
    writeFileMock,
    loadGameMock,
    fsSyncMock,
  };
}

describe('ROM save path helpers', () => {
  it('derives ROM base names from path-like file names', () => {
    expect(getRomBaseName('Pokemon - Emerald Version (USA, Europe).gba')).toBe(
      'Pokemon - Emerald Version (USA, Europe)',
    );
    expect(getRomBaseName('C:\\roms\\Pokemon Emerald.gba')).toBe('Pokemon Emerald');
    expect(getRomBaseName('/tmp/saves/pokemon.bin')).toBe('pokemon');
  });

  it('builds per-ROM save and autosave paths', () => {
    expect(getRomSavePath('Pokemon Emerald.gba')).toBe('/data/saves/Pokemon Emerald.sav');
    expect(getRomAutoSavePath('Pokemon Emerald.gba')).toBe('/autosave/Pokemon Emerald_auto.ss');
  });
});

describe('clearRomProgress', () => {
  it('clears only active ROM save and autosave by default', async () => {
    const harness = createModuleHarness([
      '/data/saves/Pokemon Emerald.sav',
      '/autosave/Pokemon Emerald_auto.ss',
      '/data/saves/Pokemon FireRed.sav',
      '/autosave/Pokemon FireRed_auto.ss',
      '/data/states/Pokemon Emerald.slot0.ss',
    ]);

    await clearRomProgress(harness.module, 'Pokemon Emerald.gba');

    expect(harness.files.has('/data/saves/Pokemon Emerald.sav')).toBe(false);
    expect(harness.files.has('/autosave/Pokemon Emerald_auto.ss')).toBe(false);
    expect(harness.files.has('/data/saves/Pokemon FireRed.sav')).toBe(true);
    expect(harness.files.has('/autosave/Pokemon FireRed_auto.ss')).toBe(true);
    expect(harness.files.has('/data/states/Pokemon Emerald.slot0.ss')).toBe(true);
    expect(harness.fsSyncMock).toHaveBeenCalledTimes(1);
  });

  it('can additionally clear matching state files when includeStates is true', async () => {
    const harness = createModuleHarness([
      '/data/saves/Pokemon Emerald.sav',
      '/autosave/Pokemon Emerald_auto.ss',
      '/data/states/Pokemon Emerald.slot0.ss',
      '/data/states/Pokemon Emerald.slot1.ss',
      '/data/states/Pokemon FireRed.slot0.ss',
    ]);

    await clearRomProgress(harness.module, 'Pokemon Emerald.gba', { includeStates: true });

    expect(harness.files.has('/data/states/Pokemon Emerald.slot0.ss')).toBe(false);
    expect(harness.files.has('/data/states/Pokemon Emerald.slot1.ss')).toBe(false);
    expect(harness.files.has('/data/states/Pokemon FireRed.slot0.ss')).toBe(true);
  });
});

describe('loadRom', () => {
  it('resets active ROM progress when started in new mode', async () => {
    const harness = createModuleHarness([
      '/data/saves/Pokemon Emerald.sav',
      '/autosave/Pokemon Emerald_auto.ss',
    ]);
    const romFile = new File([new Uint8Array([1, 2, 3])], 'Pokemon Emerald.gba');

    await loadRom(harness.module, romFile, { mode: 'new' });

    expect(harness.files.has('/data/saves/Pokemon Emerald.sav')).toBe(false);
    expect(harness.files.has('/autosave/Pokemon Emerald_auto.ss')).toBe(false);
    expect(harness.files.has('/data/games/Pokemon Emerald.gba')).toBe(true);
    expect(harness.loadGameMock).toHaveBeenCalledWith('/data/games/Pokemon Emerald.gba');
  });

  it('preserves existing save data in continue mode', async () => {
    const harness = createModuleHarness([
      '/data/saves/Pokemon Emerald.sav',
      '/autosave/Pokemon Emerald_auto.ss',
    ]);
    const romFile = new File([new Uint8Array([4, 5, 6])], 'Pokemon Emerald.gba');

    await loadRom(harness.module, romFile, { mode: 'continue' });

    expect(harness.files.has('/data/saves/Pokemon Emerald.sav')).toBe(true);
    expect(harness.files.has('/autosave/Pokemon Emerald_auto.ss')).toBe(true);
    expect(harness.files.has('/data/games/Pokemon Emerald.gba')).toBe(true);
  });
});
