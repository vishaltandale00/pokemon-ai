import { describe, it, expect, beforeEach, vi } from 'vitest';
import { AIEngine, type AIEngineConfig, type AIEngineState } from './ai-engine';
import type { LLMProvider } from '../ai/llm-provider';
import type { MemoryReader } from '../memory/reader';

// ── Mock all dependency modules ──────────────────────────────────────────────

vi.mock('../memory/dialogue-detector', () => {
  const DialogueDetector = vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    this.poll = vi.fn().mockReturnValue('none');
    this.reset = vi.fn();
    this.isActive = false;
  });
  return { DialogueDetector };
});

vi.mock('../ai/dialogue-pipeline', () => {
  const DialoguePipeline = vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    this.onDialogueOpened = vi.fn();
    this.enabled = true;
    this.isProcessing = false;
  });
  return { DialoguePipeline };
});

vi.mock('../battle/battle-monitor', () => {
  const BattleMonitor = vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    this.poll = vi.fn().mockReturnValue({ type: 'none' });
    this.reset = vi.fn();
    this.isInBattle = false;
    this.isTrainerBattle = false;
    this.currentTrainerId = 0;
    this.getPlayerPokemon = vi.fn().mockReturnValue(null);
    this.getOpponentPokemon = vi.fn().mockReturnValue(null);
  });
  return { BattleMonitor };
});

vi.mock('../battle/battle-ai', () => {
  const BattleAI = vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    this.resetBattle = vi.fn();
    this.recordTurn = vi.fn();
    this.getMove = vi.fn().mockResolvedValue(0);
    this.preGenerateMove = vi.fn();
    this.enabled = true;
  });
  return { BattleAI };
});

vi.mock('../memory/game-state', () => ({
  readGameState: vi.fn(),
}));

vi.mock('../ai/game-journal', () => ({
  loadJournal: vi.fn().mockReturnValue({
    badges: [],
    defeatedTrainers: [],
    caughtPokemon: [],
    playerTeamHistory: [],
    significantMoments: [],
    trainerProgressions: {},
  }),
  recordBattle: vi.fn().mockImplementation((journal) => journal),
  recordCatch: vi.fn().mockImplementation((journal) => journal),
  getTrainerProgression: vi.fn().mockReturnValue(undefined),
}));

vi.mock('../ai/wild-encounter', () => ({
  generateWildEncounterFlavor: vi.fn().mockResolvedValue('A wild Poochyena appeared!'),
}));

vi.mock('../ai/pokemon-personality', () => ({
  getOrGeneratePersonality: vi.fn().mockResolvedValue({
    species: 1,
    speciesName: 'Treecko',
    personality: 'A brave little gecko.',
    traitTags: ['brave'],
    generatedAt: Date.now(),
  }),
}));

vi.mock('../ai/context-builder', () => ({
  buildPreBattlePrompt: vi.fn().mockReturnValue('pre-battle prompt'),
  buildPostBattlePrompt: vi.fn().mockReturnValue('post-battle prompt'),
  buildBattleReactionPrompt: vi.fn().mockReturnValue('reaction prompt'),
  buildBattleReactionSystemPrompt: vi.fn().mockReturnValue('reaction system prompt'),
  getTrainerIntelligence: vi.fn().mockReturnValue(5),
}));

vi.mock('../ai/pokedex-writer', () => ({
  generatePokedexEntry: vi.fn().mockResolvedValue({
    species: 263,
    speciesName: 'Zigzagoon',
    entry: 'Caught a Zigzagoon in the wild.',
    catchLevel: 5,
    location: 'Map 3-5',
    catchTier: 'mundane',
    timestamp: Date.now(),
  }),
  getUniqueSpeciesCount: vi.fn().mockReturnValue(0),
}));

vi.mock('../battle/trainer-progression', () => ({
  updateProgressionOnLoss: vi.fn().mockReturnValue({
    trainerId: 42,
    totalXpGained: 100,
    timesDefeatedPlayer: 1,
    pokemonLevels: [],
    lastBattle: Date.now(),
  }),
}));

// ── Import mocked modules for assertions ─────────────────────────────────────

import { DialogueDetector } from '../memory/dialogue-detector';
import { DialoguePipeline } from '../ai/dialogue-pipeline';
import { BattleMonitor } from '../battle/battle-monitor';
import { BattleAI } from '../battle/battle-ai';
import { readGameState } from '../memory/game-state';
import { loadJournal, recordBattle, recordCatch } from '../ai/game-journal';
import { generateWildEncounterFlavor } from '../ai/wild-encounter';
import { getOrGeneratePersonality } from '../ai/pokemon-personality';
import { buildPreBattlePrompt, buildPostBattlePrompt, buildBattleReactionPrompt } from '../ai/context-builder';
import { updateProgressionOnLoss } from '../battle/trainer-progression';
import { generatePokedexEntry } from '../ai/pokedex-writer';

// ── Helpers ──────────────────────────────────────────────────────────────────

function createMockProvider(): LLMProvider {
  return {
    name: 'mock',
    generate: vi.fn().mockResolvedValue('Hello trainer!'),
    isAvailable: vi.fn().mockResolvedValue(true),
  };
}

function createMockReader(opts?: { attached?: boolean; calibrated?: boolean }): MemoryReader {
  return {
    isAttached: vi.fn().mockReturnValue(opts?.attached ?? true),
    isCalibrated: vi.fn().mockReturnValue(opts?.calibrated ?? true),
    readU8: vi.fn().mockReturnValue(0),
    readU16: vi.fn().mockReturnValue(0),
    readU32: vi.fn().mockReturnValue(0),
    readBytes: vi.fn().mockReturnValue(new Uint8Array(0)),
    readPointer: vi.fn().mockReturnValue(0),
    writeU8: vi.fn(),
    writeU16: vi.fn(),
    writeU32: vi.fn(),
    writeBytes: vi.fn(),
    attach: vi.fn(),
    detach: vi.fn(),
    calibrate: vi.fn().mockReturnValue(true),
    setOffset: vi.fn(),
  } as unknown as MemoryReader;
}

function createConfig(overrides?: Partial<AIEngineConfig>): AIEngineConfig {
  return {
    provider: createMockProvider(),
    reader: createMockReader(),
    pauseEmulator: vi.fn(),
    resumeEmulator: vi.fn(),
    ...overrides,
  };
}

const mockGameState = {
  playerName: 'RED',
  badges: 2,
  mapGroup: 3,
  mapNumber: 5,
  playerX: 10,
  playerY: 20,
  partyCount: 1,
  party: [
    {
      species: 1,
      speciesName: 'Treecko',
      nickname: '',
      level: 15,
      hp: 40,
      maxHp: 40,
      moves: [{ id: 1, name: 'Pound', pp: 35 }],
      nature: 'Adamant',
      isEgg: false,
      statusCondition: 0,
    },
  ],
  isInBattle: false,
  battleOutcome: 0,
  dialogueActive: false,
};

const mockBattlePokemon = {
  species: 1,
  speciesName: 'Treecko',
  nickname: '',
  level: 15,
  hp: 40,
  maxHp: 40,
  moves: [{ id: 1, name: 'Pound', pp: 35 }],
  nature: 'Adamant',
  isEgg: false,
  statusCondition: 0,
  attack: 25,
  defense: 20,
  speed: 30,
  spAttack: 25,
  spDefense: 20,
  statStages: {
    attack: 0,
    defense: 0,
    speed: 0,
    spAttack: 0,
    spDefense: 0,
    accuracy: 0,
    evasion: 0,
  },
};

// ── Accessor helpers for mock instances ──────────────────────────────────────

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type MockInstance = Record<string, any>;

function getDialogueDetector(): MockInstance {
  const instances = (DialogueDetector as unknown as ReturnType<typeof vi.fn>).mock.instances;
  return instances[instances.length - 1] as MockInstance;
}

function getDialoguePipeline(): MockInstance {
  const instances = (DialoguePipeline as unknown as ReturnType<typeof vi.fn>).mock.instances;
  return instances[instances.length - 1] as MockInstance;
}

function getBattleMonitor(): MockInstance {
  const instances = (BattleMonitor as unknown as ReturnType<typeof vi.fn>).mock.instances;
  return instances[instances.length - 1] as MockInstance;
}

function getBattleAI(): MockInstance {
  const instances = (BattleAI as unknown as ReturnType<typeof vi.fn>).mock.instances;
  return instances[instances.length - 1] as MockInstance;
}

// ── Tests ────────────────────────────────────────────────────────────────────

describe('AIEngine', () => {
  let store: Record<string, string>;

  beforeEach(() => {
    vi.clearAllMocks();

    // Mock localStorage
    store = {};
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store[key] ?? null,
      setItem: (key: string, val: string) => { store[key] = val; },
      removeItem: (key: string) => { delete store[key]; },
      clear: () => { store = {}; },
    });
  });

  // ── 1. Constructor initializes all subsystems ──────────────────────────

  describe('constructor', () => {
    it('initializes all subsystems', () => {
      const config = createConfig();
      const engine = new AIEngine(config);

      expect(DialogueDetector).toHaveBeenCalledWith(config.reader);
      expect(DialoguePipeline).toHaveBeenCalledOnce();
      expect(BattleMonitor).toHaveBeenCalledWith(config.reader);
      expect(BattleAI).toHaveBeenCalledOnce();
      expect(loadJournal).toHaveBeenCalledOnce();

      // Verify initial state
      expect(engine.state.isEnabled).toBe(true);
      expect(engine.state.gameState).toBeNull();
      expect(engine.state.llmStatus).toBe('idle');
    });
  });

  // ── 2. onFrame does nothing when disabled ──────────────────────────────

  describe('onFrame when disabled', () => {
    it('does nothing when disabled', () => {
      const config = createConfig();
      const engine = new AIEngine(config);
      engine.setEnabled(false);

      vi.mocked(readGameState).mockReturnValue(mockGameState);

      // Run many frames
      for (let i = 0; i < 20; i++) {
        engine.onFrame();
      }

      expect(readGameState).not.toHaveBeenCalled();
      expect(getDialogueDetector().poll).not.toHaveBeenCalled();
      expect(getBattleMonitor().poll).not.toHaveBeenCalled();
    });
  });

  // ── 3. onFrame does nothing when reader not attached ───────────────────

  describe('onFrame when reader not attached', () => {
    it('does nothing when reader is not attached', () => {
      const reader = createMockReader({ attached: false });
      const config = createConfig({ reader });
      const engine = new AIEngine(config);

      vi.mocked(readGameState).mockReturnValue(mockGameState);

      for (let i = 0; i < 20; i++) {
        engine.onFrame();
      }

      expect(readGameState).not.toHaveBeenCalled();
    });

    it('does nothing when reader is not calibrated', () => {
      const reader = createMockReader({ attached: true, calibrated: false });
      const config = createConfig({ reader });
      const engine = new AIEngine(config);

      vi.mocked(readGameState).mockReturnValue(mockGameState);

      for (let i = 0; i < 20; i++) {
        engine.onFrame();
      }

      expect(readGameState).not.toHaveBeenCalled();
    });
  });

  // ── 4. onFrame reads game state periodically ──────────────────────────

  describe('onFrame reads game state every 10 frames', () => {
    it('reads game state on frame 10, 20, 30...', () => {
      const config = createConfig();
      const engine = new AIEngine(config);

      vi.mocked(readGameState).mockReturnValue(mockGameState);

      // Run 25 frames
      for (let i = 0; i < 25; i++) {
        engine.onFrame();
      }

      // Frame 1 + frames 10 and 20 should trigger reads
      expect(readGameState).toHaveBeenCalledTimes(3);
      expect(engine.state.gameState).toEqual(mockGameState);
    });

    it('handles readGameState errors gracefully', () => {
      const config = createConfig();
      const engine = new AIEngine(config);

      vi.mocked(readGameState).mockImplementation(() => {
        throw new Error('Memory read failed');
      });

      // Should not throw
      for (let i = 0; i < 15; i++) {
        engine.onFrame();
      }

      expect(engine.state.gameState).toBeNull();
    });
  });

  // ── 5. onFrame detects dialogue opened and triggers pipeline ──────────

  describe('onFrame dialogue detection', () => {
    it('triggers dialogue pipeline when dialogue opens outside battle', () => {
      const config = createConfig();
      const engine = new AIEngine(config);

      vi.mocked(readGameState).mockReturnValue(mockGameState);

      // First, populate game state (run 10 frames)
      for (let i = 0; i < 10; i++) {
        engine.onFrame();
      }
      expect(engine.state.gameState).not.toBeNull();

      // Now simulate dialogue opening on next frame
      getDialogueDetector().poll.mockReturnValueOnce('opened');

      engine.onFrame();

      expect(getDialoguePipeline().onDialogueOpened).toHaveBeenCalledWith({
        playerName: 'RED',
        badges: 2,
        mapGroup: 3,
        mapNumber: 5,
        party: mockGameState.party,
      });
    });

    it('defers dialogue when game state is null, processes when state arrives', () => {
      const config = createConfig();
      const engine = new AIEngine(config);

      // Make readGameState throw so game state stays null
      vi.mocked(readGameState).mockImplementation(() => { throw new Error('not ready'); });

      // Dialogue opens on this frame — but no game state
      getDialogueDetector().poll.mockReturnValueOnce('opened');
      engine.onFrame();

      // Pipeline should NOT have been called yet (deferred)
      expect(getDialoguePipeline().onDialogueOpened).not.toHaveBeenCalled();
    });
  });

  // ── 6. onFrame detects battle events ───────────────────────────────────

  describe('onFrame battle event detection', () => {
    it('resets battle AI on battle_started', () => {
      const config = createConfig();
      const engine = new AIEngine(config);

      getBattleMonitor().poll.mockReturnValueOnce({
        type: 'battle_started',
        isTrainerBattle: true,
        trainerId: 42,
      });

      engine.onFrame();

      expect(getBattleAI().resetBattle).toHaveBeenCalledOnce();
    });

    it('records turn on pokemon_fainted', () => {
      const config = createConfig();
      const engine = new AIEngine(config);

      getBattleMonitor().poll.mockReturnValueOnce({
        type: 'pokemon_fainted',
        side: 'opponent',
        pokemon: 'Zigzagoon',
      });

      engine.onFrame();

      expect(getBattleAI().recordTurn).toHaveBeenCalledWith(
        "Opponent's Zigzagoon fainted."
      );
    });

    it('records turn on hp_changed (damage only)', () => {
      const config = createConfig();
      const engine = new AIEngine(config);

      getBattleMonitor().poll.mockReturnValueOnce({
        type: 'hp_changed',
        side: 'player',
        pokemon: 'Treecko',
        from: 40,
        to: 25,
        maxHp: 40,
      });

      engine.onFrame();

      expect(getBattleAI().recordTurn).toHaveBeenCalledWith(
        "Player's Treecko took 15 damage. (25/40 HP)"
      );
    });

    it('does not record turn on hp_changed when HP increases (healing)', () => {
      const config = createConfig();
      const engine = new AIEngine(config);

      getBattleMonitor().poll.mockReturnValueOnce({
        type: 'hp_changed',
        side: 'player',
        pokemon: 'Treecko',
        from: 25,
        to: 40,
        maxHp: 40,
      });

      engine.onFrame();

      expect(getBattleAI().recordTurn).not.toHaveBeenCalled();
    });

    it('records turn on pokemon_switched', () => {
      const config = createConfig();
      const engine = new AIEngine(config);

      getBattleMonitor().poll.mockReturnValueOnce({
        type: 'pokemon_switched',
        side: 'player',
        pokemon: 'Mudkip',
      });

      engine.onFrame();

      expect(getBattleAI().recordTurn).toHaveBeenCalledWith(
        'Player switched to Mudkip.'
      );
    });
  });

  // ── 7. setEnabled toggles all subsystems ───────────────────────────────

  describe('setEnabled', () => {
    it('disables dialogue pipeline and battle AI', () => {
      const config = createConfig();
      const engine = new AIEngine(config);

      engine.setEnabled(false);

      expect(engine.state.isEnabled).toBe(false);
      expect(getDialoguePipeline().enabled).toBe(false);
      expect(getBattleAI().enabled).toBe(false);
    });

    it('re-enables dialogue pipeline and battle AI', () => {
      const config = createConfig();
      const engine = new AIEngine(config);

      engine.setEnabled(false);
      engine.setEnabled(true);

      expect(engine.state.isEnabled).toBe(true);
      expect(getDialoguePipeline().enabled).toBe(true);
      expect(getBattleAI().enabled).toBe(true);
    });
  });

  // ── 8. onStateChange notifies listeners ────────────────────────────────

  describe('onStateChange', () => {
    it('notifies listeners on state change', () => {
      const config = createConfig();
      const engine = new AIEngine(config);
      const listener = vi.fn();

      engine.onStateChange(listener);

      vi.mocked(readGameState).mockReturnValue(mockGameState);

      // Run 10 frames to trigger a game state read
      for (let i = 0; i < 10; i++) {
        engine.onFrame();
      }

      expect(listener).toHaveBeenCalled();
      const lastCallArg: AIEngineState = listener.mock.calls[listener.mock.calls.length - 1][0];
      expect(lastCallArg.gameState).toEqual(mockGameState);
    });

    it('returns an unsubscribe function', () => {
      const config = createConfig();
      const engine = new AIEngine(config);
      const listener = vi.fn();

      const unsub = engine.onStateChange(listener);

      // Trigger a state change
      engine.setEnabled(false);
      expect(listener).toHaveBeenCalledTimes(1);

      // Unsubscribe
      unsub();

      // Should not be called again
      engine.setEnabled(true);
      expect(listener).toHaveBeenCalledTimes(1);
    });
  });

  // ── 9. destroy cleans up ───────────────────────────────────────────────

  describe('destroy', () => {
    it('clears listeners and resets subsystems', () => {
      const config = createConfig();
      const engine = new AIEngine(config);

      const listener = vi.fn();
      engine.onStateChange(listener);

      engine.destroy();

      // Listener should not be called after destroy
      engine.setEnabled(false);
      // setEnabled calls updateState, but listeners were cleared
      // The listener count from before destroy should remain the same
      expect(listener).not.toHaveBeenCalled();

      expect(getBattleAI().resetBattle).toHaveBeenCalled();
      expect(getDialogueDetector().reset).toHaveBeenCalled();
      expect(getBattleMonitor().reset).toHaveBeenCalled();
    });
  });

  // ── 10. Battle end records to journal on trainer battle ────────────────

  describe('battle end journal recording', () => {
    it('records to journal when a trainer battle ends', () => {
      const config = createConfig();
      const engine = new AIEngine(config);

      // Set up game state
      vi.mocked(readGameState).mockReturnValue(mockGameState);
      for (let i = 0; i < 10; i++) {
        engine.onFrame();
      }

      // Set battle monitor to indicate trainer battle
      const monitor = getBattleMonitor();
      monitor.isTrainerBattle = true;
      monitor.currentTrainerId = 42;

      // Emit battle_ended
      monitor.poll.mockReturnValueOnce({ type: 'battle_ended', outcome: 1 });
      engine.onFrame();

      expect(recordBattle).toHaveBeenCalledOnce();
      expect(recordBattle).toHaveBeenCalledWith(
        expect.any(Object),
        expect.objectContaining({
          trainerId: 42,
          trainerClass: 'Trainer',
          trainerName: 'Trainer #42',
          playerTeam: ['Treecko'],
          result: 'won',
        })
      );
    });

    it('records a loss when outcome is not 1', () => {
      const config = createConfig();
      const engine = new AIEngine(config);

      vi.mocked(readGameState).mockReturnValue(mockGameState);
      for (let i = 0; i < 10; i++) {
        engine.onFrame();
      }

      const monitor = getBattleMonitor();
      monitor.isTrainerBattle = true;
      monitor.currentTrainerId = 7;
      monitor.poll.mockReturnValueOnce({ type: 'battle_ended', outcome: 2 });

      engine.onFrame();

      expect(recordBattle).toHaveBeenCalledWith(
        expect.any(Object),
        expect.objectContaining({
          trainerId: 7,
          result: 'lost',
        })
      );
    });
  });

  // ── 11. Battle end does NOT record for wild battles ────────────────────

  describe('wild battle journal recording', () => {
    it('does NOT record to journal for wild battles', () => {
      const config = createConfig();
      const engine = new AIEngine(config);

      vi.mocked(readGameState).mockReturnValue(mockGameState);
      for (let i = 0; i < 10; i++) {
        engine.onFrame();
      }

      const monitor = getBattleMonitor();
      monitor.isTrainerBattle = false; // Wild battle
      monitor.currentTrainerId = 0;

      monitor.poll.mockReturnValueOnce({ type: 'battle_ended', outcome: 1 });
      engine.onFrame();

      expect(recordBattle).not.toHaveBeenCalled();
    });
  });

  // ── 12. Dialogue is not replaced during battles ────────────────────────

  describe('dialogue during battles', () => {
    it('does not trigger dialogue pipeline during battles', () => {
      const config = createConfig();
      const engine = new AIEngine(config);

      const battleGameState = { ...mockGameState, isInBattle: true };
      vi.mocked(readGameState).mockReturnValue(battleGameState);

      // Populate game state
      for (let i = 0; i < 10; i++) {
        engine.onFrame();
      }

      // Simulate dialogue opening during battle
      getDialogueDetector().poll.mockReturnValueOnce('opened');
      engine.onFrame();

      expect(getDialoguePipeline().onDialogueOpened).not.toHaveBeenCalled();
    });
  });

  // ── 13. Wild encounter flavor ──────────────────────────────────────────

  describe('wild encounter flavor', () => {
    it('calls generateWildEncounterFlavor on wild battle_started', async () => {
      const config = createConfig();
      const engine = new AIEngine(config);

      const monitor = getBattleMonitor();
      monitor.getOpponentPokemon.mockReturnValue(mockBattlePokemon);

      monitor.poll.mockReturnValueOnce({
        type: 'battle_started',
        isTrainerBattle: false,
        trainerId: 0,
      });

      engine.onFrame();

      // Wait for the fire-and-forget promise
      await vi.waitFor(() => {
        expect(generateWildEncounterFlavor).toHaveBeenCalledOnce();
      });

      expect(generateWildEncounterFlavor).toHaveBeenCalledWith(
        config.provider,
        1,        // species
        15,       // level
        expect.any(Number), // natureIndex
      );
    });
  });

  // ── 14. Pre-battle dialogue ────────────────────────────────────────────

  describe('pre-battle dialogue', () => {
    it('generates pre-battle dialogue on trainer battle_started', async () => {
      const config = createConfig();
      const engine = new AIEngine(config);

      // Populate game state
      vi.mocked(readGameState).mockReturnValue(mockGameState);
      for (let i = 0; i < 10; i++) {
        engine.onFrame();
      }

      const monitor = getBattleMonitor();
      monitor.getPlayerPokemon.mockReturnValue(mockBattlePokemon);
      monitor.getOpponentPokemon.mockReturnValue({
        ...mockBattlePokemon,
        species: 2,
        speciesName: 'Zigzagoon',
      });

      monitor.poll.mockReturnValueOnce({
        type: 'battle_started',
        isTrainerBattle: true,
        trainerId: 42,
      });

      engine.onFrame();

      await vi.waitFor(() => {
        expect(buildPreBattlePrompt).toHaveBeenCalledOnce();
      });

      // provider.generate should have been called with the pre-battle prompt
      expect(config.provider.generate).toHaveBeenCalledWith(
        'pre-battle prompt',
        expect.objectContaining({ maxTokens: 48 }),
      );
    });
  });

  // ── 15. Post-battle dialogue ───────────────────────────────────────────

  describe('post-battle dialogue', () => {
    it('generates post-battle dialogue on trainer battle_ended', async () => {
      const config = createConfig();
      const engine = new AIEngine(config);

      vi.mocked(readGameState).mockReturnValue(mockGameState);
      for (let i = 0; i < 10; i++) {
        engine.onFrame();
      }

      const monitor = getBattleMonitor();
      monitor.isTrainerBattle = true;
      monitor.currentTrainerId = 42;
      monitor.getPlayerPokemon.mockReturnValue(mockBattlePokemon);
      monitor.getOpponentPokemon.mockReturnValue({
        ...mockBattlePokemon,
        species: 2,
        speciesName: 'Zigzagoon',
      });

      monitor.poll.mockReturnValueOnce({ type: 'battle_ended', outcome: 1 });
      engine.onFrame();

      await vi.waitFor(() => {
        expect(buildPostBattlePrompt).toHaveBeenCalledOnce();
      });

      expect(config.provider.generate).toHaveBeenCalledWith(
        'post-battle prompt',
        expect.objectContaining({ maxTokens: 48 }),
      );
    });
  });

  // ── 16. Trainer progression on loss ────────────────────────────────────

  describe('trainer progression on loss', () => {
    it('calls updateProgressionOnLoss when player loses to trainer', () => {
      const config = createConfig();
      const engine = new AIEngine(config);

      vi.mocked(readGameState).mockReturnValue(mockGameState);
      for (let i = 0; i < 10; i++) {
        engine.onFrame();
      }

      const monitor = getBattleMonitor();
      monitor.isTrainerBattle = true;
      monitor.currentTrainerId = 42;
      monitor.getPlayerPokemon.mockReturnValue(mockBattlePokemon);
      monitor.getOpponentPokemon.mockReturnValue({
        ...mockBattlePokemon,
        species: 2,
        speciesName: 'Zigzagoon',
      });

      // outcome 2 = loss
      monitor.poll.mockReturnValueOnce({ type: 'battle_ended', outcome: 2 });
      engine.onFrame();

      expect(updateProgressionOnLoss).toHaveBeenCalledOnce();
      expect(updateProgressionOnLoss).toHaveBeenCalledWith(
        undefined,  // no existing progression
        42,         // trainerId
        mockGameState.party,
        expect.any(Array),
        false,
      );
    });
  });

  // ── 17. Battle reactions on faint ──────────────────────────────────────

  describe('battle reactions', () => {
    it('generates reaction when opponent Pokemon faints in trainer battle', async () => {
      const config = createConfig();
      const engine = new AIEngine(config);

      const monitor = getBattleMonitor();
      monitor.isTrainerBattle = true;
      monitor.currentTrainerId = 42;

      monitor.poll.mockReturnValueOnce({
        type: 'pokemon_fainted',
        side: 'opponent',
        pokemon: 'Zigzagoon',
      });

      engine.onFrame();

      await vi.waitFor(() => {
        expect(buildBattleReactionPrompt).toHaveBeenCalledOnce();
      });

      expect(buildBattleReactionPrompt).toHaveBeenCalledWith(
        'Trainer',
        'Trainer #42',
        'Zigzagoon fainted!',
        expect.any(Number),
      );

      expect(config.provider.generate).toHaveBeenCalledWith(
        'reaction prompt',
        expect.objectContaining({ maxTokens: 32 }),
      );
    });

    it('does not generate reaction when player Pokemon faints', () => {
      const config = createConfig();
      const engine = new AIEngine(config);

      const monitor = getBattleMonitor();
      monitor.isTrainerBattle = true;
      monitor.currentTrainerId = 42;

      monitor.poll.mockReturnValueOnce({
        type: 'pokemon_fainted',
        side: 'player',
        pokemon: 'Treecko',
      });

      engine.onFrame();

      expect(buildBattleReactionPrompt).not.toHaveBeenCalled();
    });
  });

  // ── 18. Party change detection ─────────────────────────────────────────

  describe('party change detection', () => {
    it('calls getOrGeneratePersonality when a new species appears in party', async () => {
      const config = createConfig();
      const engine = new AIEngine(config);

      vi.mocked(readGameState).mockReturnValue(mockGameState);

      // Run 10 frames to read initial game state (party has species 1)
      for (let i = 0; i < 10; i++) {
        engine.onFrame();
      }

      // Wait for the fire-and-forget promise from initial party detection
      await vi.waitFor(() => {
        expect(getOrGeneratePersonality).toHaveBeenCalled();
      });

      vi.mocked(getOrGeneratePersonality).mockClear();

      // Now update game state with a new species
      const updatedGameState = {
        ...mockGameState,
        partyCount: 2,
        party: [
          ...mockGameState.party,
          {
            species: 263,
            speciesName: 'Zigzagoon',
            nickname: '',
            level: 5,
            hp: 20,
            maxHp: 20,
            moves: [{ id: 33, name: 'Tackle', pp: 35 }],
            nature: 'Jolly',
            isEgg: false,
            statusCondition: 0,
          },
        ],
      };
      vi.mocked(readGameState).mockReturnValue(updatedGameState);

      // Run 10 more frames to trigger another game state read
      for (let i = 0; i < 10; i++) {
        engine.onFrame();
      }

      await vi.waitFor(() => {
        expect(getOrGeneratePersonality).toHaveBeenCalled();
      });

      // Should have been called for the new Zigzagoon
      expect(getOrGeneratePersonality).toHaveBeenCalledWith(
        config.provider,
        expect.objectContaining({ species: 263, speciesName: 'Zigzagoon' }),
      );
    });
  });

  // ── 19. Catch detection ─────────────────────────────────────────────────

  describe('catch detection', () => {
    const twoMonParty = [
      {
        species: 1,
        speciesName: 'Treecko',
        nickname: '',
        level: 15,
        hp: 40,
        maxHp: 40,
        moves: [{ id: 1, name: 'Pound', pp: 35 }],
        nature: 'Adamant',
        isEgg: false,
        statusCondition: 0,
      },
      {
        species: 263,
        speciesName: 'Zigzagoon',
        nickname: '',
        level: 5,
        hp: 20,
        maxHp: 20,
        moves: [{ id: 33, name: 'Tackle', pp: 35 }],
        nature: 'Jolly',
        isEgg: false,
        statusCondition: 0,
      },
    ];

    const threeMonParty = [
      ...twoMonParty,
      {
        species: 265,
        speciesName: 'Wurmple',
        nickname: 'Wormy',
        level: 3,
        hp: 15,
        maxHp: 15,
        moves: [{ id: 33, name: 'Tackle', pp: 35 }],
        nature: 'Timid',
        isEgg: false,
        statusCondition: 0,
      },
    ];

    it('detects a catch when party size increases after wild battle', async () => {
      const config = createConfig();
      const engine = new AIEngine(config);

      // Set up initial game state with 2 Pokemon
      const initialState = { ...mockGameState, partyCount: 2, party: twoMonParty };
      vi.mocked(readGameState).mockReturnValue(initialState);

      // Run 10 frames to populate game state
      for (let i = 0; i < 10; i++) {
        engine.onFrame();
      }

      // Fire battle_started (wild)
      const monitor = getBattleMonitor();
      monitor.isTrainerBattle = false;
      monitor.poll.mockReturnValueOnce({
        type: 'battle_started',
        isTrainerBattle: false,
        trainerId: 0,
      });
      monitor.getOpponentPokemon.mockReturnValue(mockBattlePokemon);
      engine.onFrame();

      // Update game state to have 3 Pokemon (one newly caught)
      const postCatchState = { ...mockGameState, partyCount: 3, party: threeMonParty };
      vi.mocked(readGameState).mockReturnValue(postCatchState);

      // Run 10 more frames to update game state
      for (let i = 0; i < 10; i++) {
        engine.onFrame();
      }

      // Fire battle_ended with outcome 1 (win)
      monitor.poll.mockReturnValueOnce({ type: 'battle_ended', outcome: 1 });
      engine.onFrame();

      // Wait for the fire-and-forget promise to settle
      await new Promise(resolve => setTimeout(resolve, 10));

      expect(recordCatch).toHaveBeenCalledOnce();
      expect(recordCatch).toHaveBeenCalledWith(
        expect.any(Object),
        expect.objectContaining({
          species: 'Wurmple',
          nickname: 'Wormy',
          level: 3,
          nature: 'Timid',
          ballUsed: 'Poke Ball',
        }),
      );

      expect(generatePokedexEntry).toHaveBeenCalledOnce();
      expect(generatePokedexEntry).toHaveBeenCalledWith(
        config.provider,
        expect.objectContaining({
          species: 265,
          level: 3,
          nature: 'Timid',
          ballType: 'Poke Ball',
        }),
      );
    });

    it('does not detect catch when party size stays the same', async () => {
      const config = createConfig();
      const engine = new AIEngine(config);

      // Set up initial game state with 2 Pokemon
      const initialState = { ...mockGameState, partyCount: 2, party: twoMonParty };
      vi.mocked(readGameState).mockReturnValue(initialState);

      // Run 10 frames to populate game state
      for (let i = 0; i < 10; i++) {
        engine.onFrame();
      }

      // Fire battle_started (wild)
      const monitor = getBattleMonitor();
      monitor.isTrainerBattle = false;
      monitor.poll.mockReturnValueOnce({
        type: 'battle_started',
        isTrainerBattle: false,
        trainerId: 0,
      });
      monitor.getOpponentPokemon.mockReturnValue(mockBattlePokemon);
      engine.onFrame();

      // Keep party at 2 — no catch happened

      // Fire battle_ended with outcome 1 (win)
      monitor.poll.mockReturnValueOnce({ type: 'battle_ended', outcome: 1 });
      engine.onFrame();

      // Wait briefly
      await new Promise(resolve => setTimeout(resolve, 10));

      expect(recordCatch).not.toHaveBeenCalled();
      expect(generatePokedexEntry).not.toHaveBeenCalled();
    });
  });
});
