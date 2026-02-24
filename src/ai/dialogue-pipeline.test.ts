import { describe, it, expect, beforeEach, vi } from 'vitest';
import { DialoguePipeline } from './dialogue-pipeline';
import type { DialoguePipelineConfig } from './dialogue-pipeline';
import type { LLMProvider } from './llm-provider';
import type { MemoryReader } from '../memory/reader';
import { encodeGen3Text } from '../memory/gen3-text';
import { EWRAM_STRING_VAR4, STRING_VAR4_SIZE } from '../memory/addresses';

// ── localStorage mock ────────────────────────────────────────────────────────

let store: Record<string, string> = {};

beforeEach(() => {
  store = {};
  vi.stubGlobal('localStorage', {
    getItem: vi.fn((key: string) => store[key] ?? null),
    setItem: vi.fn((key: string, value: string) => {
      store[key] = value;
    }),
    removeItem: vi.fn((key: string) => {
      delete store[key];
    }),
    clear: vi.fn(() => {
      store = {};
    }),
  });
});

// ── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Encode a string to Gen3 bytes the same way the real code does,
 * so we can set up readBytes to return realistic data.
 */
function makeOriginalBytes(text: string): Uint8Array {
  return encodeGen3Text(text, STRING_VAR4_SIZE);
}

function createMockProvider(response: string = 'AI generated text'): LLMProvider {
  return {
    name: 'mock',
    generate: vi.fn().mockResolvedValue(response),
    isAvailable: vi.fn().mockResolvedValue(true),
  };
}

function createMockReader(originalText: string = 'Hello trainer!'): MemoryReader {
  const bytes = makeOriginalBytes(originalText);
  return {
    readBytes: vi.fn().mockReturnValue(bytes),
    writeBytes: vi.fn(),
    readU8: vi.fn(),
    readU16: vi.fn(),
    readU32: vi.fn(),
    readPointer: vi.fn(),
    writeU8: vi.fn(),
    writeU16: vi.fn(),
    writeU32: vi.fn(),
    attach: vi.fn(),
    detach: vi.fn(),
    isAttached: vi.fn().mockReturnValue(true),
    isCalibrated: vi.fn().mockReturnValue(true),
    calibrate: vi.fn().mockReturnValue(true),
    setOffset: vi.fn(),
  } as unknown as MemoryReader;
}

function createConfig(overrides?: Partial<DialoguePipelineConfig>): DialoguePipelineConfig {
  return {
    provider: createMockProvider(),
    reader: createMockReader(),
    pauseEmulator: vi.fn(),
    resumeEmulator: vi.fn(),
    onGenerating: vi.fn(),
    onComplete: vi.fn(),
    onError: vi.fn(),
    ...overrides,
  };
}

const gameState = {
  playerName: 'ASH',
  badges: 2,
  mapGroup: 0,
  mapNumber: 1,
  party: [
    {
      species: 255,
      speciesName: 'Torchic',
      nickname: 'Blaze',
      level: 15,
      hp: 40,
      maxHp: 40,
      moves: [{ id: 52, name: 'Ember', pp: 25 }],
      nature: 'Adamant',
      isEgg: false,
      statusCondition: 0,
    },
  ],
};

// ── Tests ────────────────────────────────────────────────────────────────────

describe('DialoguePipeline', () => {
  it('reads original text, calls LLM, writes encoded response', async () => {
    const config = createConfig();
    const pipeline = new DialoguePipeline(config);

    await pipeline.onDialogueOpened(gameState);

    // Should have read original bytes
    expect(config.reader.readBytes).toHaveBeenCalledWith(
      EWRAM_STRING_VAR4,
      STRING_VAR4_SIZE,
    );

    // Should have called LLM
    expect(config.provider.generate).toHaveBeenCalledTimes(1);
    const [prompt, options] = (config.provider.generate as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(typeof prompt).toBe('string');
    expect(options).toMatchObject({
      maxTokens: 128,
      temperature: 0.8,
      timeout: 120_000,
    });

    // Should have written encoded bytes back
    expect(config.reader.writeBytes).toHaveBeenCalledWith(
      EWRAM_STRING_VAR4,
      expect.any(Uint8Array),
    );
  });

  it('pauses before LLM call and resumes after', async () => {
    const callOrder: string[] = [];
    const provider = createMockProvider();
    (provider.generate as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      callOrder.push('generate');
      return 'response';
    });

    const config = createConfig({
      provider,
      pauseEmulator: vi.fn(() => callOrder.push('pause')),
      resumeEmulator: vi.fn(() => callOrder.push('resume')),
    });

    const pipeline = new DialoguePipeline(config);
    await pipeline.onDialogueOpened(gameState);

    expect(callOrder).toEqual(['pause', 'generate', 'resume']);
  });

  it('falls back to original when LLM fails', async () => {
    const provider = createMockProvider();
    (provider.generate as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('LLM timeout'),
    );

    const config = createConfig({ provider });
    const pipeline = new DialoguePipeline(config);

    await pipeline.onDialogueOpened(gameState);

    // Should NOT have written anything back (fell back to original)
    expect(config.reader.writeBytes).not.toHaveBeenCalled();
    // Should still resume the emulator
    expect(config.resumeEmulator).toHaveBeenCalled();
  });

  it('uses a clean fallback source line when decoded buffer is garbled', async () => {
    // Includes terminator + printable-range bytes, but decodes to unreadable noise.
    const garbled = new Uint8Array([0xae, 0x00, 0x08, 0xe4, 0x00, 0x03, 0x00, 0xb5, 0x06, 0xff]);
    const reader = createMockReader();
    (reader.readBytes as ReturnType<typeof vi.fn>).mockReturnValue(garbled);

    const provider = createMockProvider('New dialogue');
    const config = createConfig({ reader, provider });
    const pipeline = new DialoguePipeline(config);

    await pipeline.onDialogueOpened(gameState);

    expect(provider.generate).toHaveBeenCalledTimes(1);
    const [prompt] = (provider.generate as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(prompt).toContain('Original NPC line: "The NPC says a short line to the player."');
  });

  it('skips very short original text', async () => {
    const reader = createMockReader('Hi'); // 2 chars, below threshold of 3
    const config = createConfig({ reader });
    const pipeline = new DialoguePipeline(config);

    await pipeline.onDialogueOpened(gameState);

    // Pause is called BEFORE text read, so it IS called even for short text
    expect(config.pauseEmulator).toHaveBeenCalled();
    // But LLM should not be called
    expect(config.provider.generate).not.toHaveBeenCalled();
    // Emulator should be resumed after detecting short text
    expect(config.resumeEmulator).toHaveBeenCalled();
  });

  it('does nothing when disabled', async () => {
    const config = createConfig({ enabled: false });
    const pipeline = new DialoguePipeline(config);

    await pipeline.onDialogueOpened(gameState);

    expect(config.reader.readBytes).not.toHaveBeenCalled();
    expect(config.provider.generate).not.toHaveBeenCalled();
  });

  it('does nothing when already processing', async () => {
    let resolveGenerate!: (value: string) => void;
    const provider = createMockProvider();
    (provider.generate as ReturnType<typeof vi.fn>).mockImplementation(
      () => new Promise<string>((resolve) => { resolveGenerate = resolve; }),
    );

    const config = createConfig({ provider });
    const pipeline = new DialoguePipeline(config);

    // Start first call (will hang on generate after pause + 16ms delay)
    const first = pipeline.onDialogueOpened(gameState);

    // Wait for generate to be called (after pause + 16ms delay + text read)
    await vi.waitFor(() => {
      expect(provider.generate).toHaveBeenCalledTimes(1);
    });

    // Second call should be rejected because we're still processing
    await pipeline.onDialogueOpened(gameState);

    // Only one generate call should have been made
    expect(provider.generate).toHaveBeenCalledTimes(1);

    // Resolve first call to clean up
    resolveGenerate('done');
    await first;
  });

  it('isProcessing flag is set during processing and cleared after', async () => {
    let resolveGenerate!: (value: string) => void;
    const provider = createMockProvider();
    (provider.generate as ReturnType<typeof vi.fn>).mockImplementation(
      () => new Promise<string>((resolve) => { resolveGenerate = resolve; }),
    );

    const config = createConfig({ provider });
    const pipeline = new DialoguePipeline(config);

    expect(pipeline.isProcessing).toBe(false);

    const promise = pipeline.onDialogueOpened(gameState);

    // isProcessing is set synchronously before the first await
    expect(pipeline.isProcessing).toBe(true);

    // Wait for generate to actually be called (after pause + 16ms delay + text read)
    await vi.waitFor(() => {
      expect(provider.generate).toHaveBeenCalledTimes(1);
    });

    resolveGenerate('done');
    await promise;

    expect(pipeline.isProcessing).toBe(false);
  });

  it('onComplete callback is called with original and generated text', async () => {
    const generatedText = 'Hey there champ!';
    const config = createConfig({
      provider: createMockProvider(generatedText),
    });
    const pipeline = new DialoguePipeline(config);

    await pipeline.onDialogueOpened(gameState);

    expect(config.onComplete).toHaveBeenCalledTimes(1);
    const [original, generated] = (config.onComplete as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(typeof original).toBe('string');
    expect(original.length).toBeGreaterThan(0);
    expect(generated).toBe(generatedText);
  });

  it('onError callback is called on unexpected errors', async () => {
    const reader = createMockReader();
    // Make readBytes work normally but writeBytes throw
    (reader.writeBytes as ReturnType<typeof vi.fn>).mockImplementation(() => {
      throw new Error('Memory write failed');
    });

    const config = createConfig({ reader });
    const pipeline = new DialoguePipeline(config);

    await pipeline.onDialogueOpened(gameState);

    expect(config.onError).toHaveBeenCalledTimes(1);
    const [error] = (config.onError as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe('Memory write failed');
  });

  it('emulator is always resumed even on errors', async () => {
    const reader = createMockReader();
    (reader.writeBytes as ReturnType<typeof vi.fn>).mockImplementation(() => {
      throw new Error('Write boom');
    });

    const config = createConfig({ reader });
    const pipeline = new DialoguePipeline(config);

    await pipeline.onDialogueOpened(gameState);

    // resumeEmulator should be called in the catch block
    expect(config.resumeEmulator).toHaveBeenCalled();
  });
});
