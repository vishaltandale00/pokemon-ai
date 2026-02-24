import type { LLMProvider } from '../ai/llm-provider';
import { MemoryReader } from '../memory/reader';
import { DialogueDetector } from '../memory/dialogue-detector';
import { DialoguePipeline } from '../ai/dialogue-pipeline';
import { BattleMonitor } from '../battle/battle-monitor';
import { BattleAI } from '../battle/battle-ai';
import { readGameState } from '../memory/game-state';
import type { GameState } from '../memory/game-state';
import { loadJournal, recordBattle, recordCatch, getTrainerProgression, type GameJournal } from '../ai/game-journal';
import type { BattleEvent } from '../battle/battle-monitor';
import { generateWildEncounterFlavor } from '../ai/wild-encounter';
import { generatePokedexEntry, getUniqueSpeciesCount } from '../ai/pokedex-writer';
import { getOrGeneratePersonality } from '../ai/pokemon-personality';
import {
  buildPreBattlePrompt,
  buildPostBattlePrompt,
  buildBattleReactionPrompt,
  buildBattleReactionSystemPrompt,
  getTrainerIntelligence,
} from '../ai/context-builder';
import { updateProgressionOnLoss } from '../battle/trainer-progression';
import { recordE2ETimelineEvent } from '../eval/e2e-runtime';

function hasReadablePlayerName(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return false;
  return /^[A-Za-z0-9 ]{1,10}$/.test(trimmed);
}

export interface AIEngineConfig {
  provider: LLMProvider;
  reader: MemoryReader;
  pauseEmulator: () => void;
  resumeEmulator: () => void;
}

export interface AIEngineState {
  gameState: GameState | null;
  llmStatus: 'idle' | 'generating' | 'error';
  lastPrompt: string;
  lastResponse: string;
  battleOverlayMessage: string | null;
  battleOverlayTrainer: string;
  isEnabled: boolean;
  wildEncounterFlavor: string | null;
}

/**
 * The AI Engine is the central orchestrator.
 * It runs each frame and coordinates:
 * - Dialogue detection and replacement (Points 1-3)
 * - Battle monitoring and AI move selection (Point 4)
 * - Battle overlay reactions (Point 7)
 * - Game journal updates (Points 8, 12)
 */
export class AIEngine {
  private config: AIEngineConfig;
  private dialogueDetector: DialogueDetector;
  private dialoguePipeline: DialoguePipeline;
  private battleMonitor: BattleMonitor;
  private battleAI: BattleAI;
  private journal: GameJournal;

  private _state: AIEngineState = {
    gameState: null,
    llmStatus: 'idle',
    lastPrompt: '',
    lastResponse: '',
    battleOverlayMessage: null,
    battleOverlayTrainer: '',
    isEnabled: true,
    wildEncounterFlavor: null,
  };

  private stateListeners: Set<(state: AIEngineState) => void> = new Set();
  private frameCount: number = 0;
  private pendingDialogue: boolean = false; // dialogue opened before gameState was ready
  private overlayTimer: ReturnType<typeof setTimeout> | null = null;
  private lastPartySpecies: number[] = [];
  private partySizeBeforeBattle: number = 0;

  constructor(config: AIEngineConfig) {
    this.config = config;
    this.journal = loadJournal();

    // Initialize subsystems
    this.dialogueDetector = new DialogueDetector(config.reader);

    this.dialoguePipeline = new DialoguePipeline({
      provider: config.provider,
      reader: config.reader,
      pauseEmulator: config.pauseEmulator,
      resumeEmulator: config.resumeEmulator,
      onGenerating: () => {
        this.updateState({ llmStatus: 'generating' });
      },
      onComplete: (original, generated) => {
        this.updateState({
          llmStatus: 'idle',
          lastPrompt: `Original: "${original}"`,
          lastResponse: generated,
        });
      },
      onError: (error) => {
        this.updateState({ llmStatus: 'error', lastResponse: error.message });
        console.error('[AIEngine] Dialogue error:', error);
      },
    });

    this.battleMonitor = new BattleMonitor(config.reader);

    this.battleAI = new BattleAI({
      provider: config.provider,
      onMoveChosen: (moveIdx) => {
        this.updateState({
          lastResponse: `Battle AI chose move ${moveIdx}`,
        });
      },
      onFallback: (reason) => {
        console.log('[AIEngine] Battle AI fallback:', reason);
      },
    });
  }

  /**
   * Subscribe to state changes.
   */
  onStateChange(listener: (state: AIEngineState) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  /**
   * Get current state.
   */
  get state(): AIEngineState {
    return this._state;
  }

  /**
   * Enable/disable the AI engine.
   */
  setEnabled(enabled: boolean): void {
    this._state.isEnabled = enabled;
    this.dialoguePipeline.enabled = enabled;
    this.battleAI.enabled = enabled;
    this.updateState({ isEnabled: enabled });
    recordE2ETimelineEvent('engine_enabled_changed', { enabled });
  }

  /**
   * Called every frame by the emulator's videoFrameEndedCallback.
   * This is the main game loop for the AI system.
   */
  onFrame(): void {
    if (!this._state.isEnabled) return;
    if (!this.config.reader.isAttached() || !this.config.reader.isCalibrated()) return;

    this.frameCount++;

    // Read game state FIRST — dialogue/battle handlers depend on fresh state.
    // Read every 10 frames (~6 times per second at 60fps), but always on frame 1.
    if (this.frameCount <= 1 || this.frameCount % 10 === 0) {
      try {
        const gameState = readGameState(this.config.reader);
        this.updateState({ gameState });
        this.checkPartyChanges(gameState);
      } catch (e) {
        // Memory read failed - game might be in transition
        if (this.frameCount % 60 === 0) {
          console.warn('[AIEngine] readGameState failed:', e instanceof Error ? e.message : e);
          recordE2ETimelineEvent('read_game_state_failed', {
            message: e instanceof Error ? e.message : String(e),
          });
        }
      }
    }

    // Poll dialogue detector every frame
    const dialogueEvent = this.dialogueDetector.poll();
    if (dialogueEvent === 'opened') {
      recordE2ETimelineEvent('detector_dialogue_opened');
      if (this._state.gameState) {
        console.log('[AIEngine] Dialogue opened, processing immediately');
        this.pendingDialogue = false;
        recordE2ETimelineEvent('dialogue_processing_immediate');
        this.handleDialogueOpened();
      } else {
        // Game state not ready yet — remember we need to process this dialogue
        console.log('[AIEngine] Dialogue opened but gameState not ready, deferring...');
        this.pendingDialogue = true;
        recordE2ETimelineEvent('dialogue_processing_deferred');
      }
    }

    // If we have a pending dialogue and gameState just became available, process it now
    if (this.pendingDialogue && this._state.gameState && this.dialogueDetector.isActive) {
      console.log('[AIEngine] Processing deferred dialogue now');
      this.pendingDialogue = false;
      recordE2ETimelineEvent('dialogue_processing_resumed');
      this.handleDialogueOpened();
    }

    // Poll battle monitor every frame
    const battleEvent = this.battleMonitor.poll();
    if (battleEvent.type !== 'none') {
      recordE2ETimelineEvent('battle_event', { type: battleEvent.type });
      this.handleBattleEvent(battleEvent);
    }
  }

  /**
   * Handle dialogue opened event.
   */
  private handleDialogueOpened(): void {
    console.log('[AIEngine] handleDialogueOpened called, isInBattle:', this._state.gameState?.isInBattle);
    const gs = this._state.gameState;
    if (!gs) return;

    // Guard against incoherent reads from bad mapping/transient memory states.
    if (!this.isGameStateCoherent(gs)) {
      console.warn('[AIEngine] Skipping dialogue: game state is incoherent', {
        playerName: gs.playerName,
        mapGroup: gs.mapGroup,
        mapNumber: gs.mapNumber,
        partyCount: gs.partyCount,
      });
      recordE2ETimelineEvent('dialogue_skipped_incoherent_state');
      return;
    }

    // Don't replace dialogue during battles (handled separately)
    if (gs.isInBattle) {
      recordE2ETimelineEvent('dialogue_skipped_in_battle');
      return;
    }

    recordE2ETimelineEvent('dialogue_pipeline_invoked', {
      mapGroup: gs.mapGroup,
      mapNumber: gs.mapNumber,
      badges: gs.badges,
    });
    this.dialoguePipeline.onDialogueOpened({
      playerName: gs.playerName,
      badges: gs.badges,
      mapGroup: gs.mapGroup,
      mapNumber: gs.mapNumber,
      party: gs.party,
    });
  }

  private isGameStateCoherent(gs: GameState): boolean {
    if (!hasReadablePlayerName(gs.playerName)) return false;
    if (gs.mapGroup === 0 && gs.mapNumber === 0) return false;
    if (gs.partyCount < 1) return false;
    if (gs.partyCount > 6) return false;
    return true;
  }

  /**
   * Show an overlay message that auto-clears after a timeout.
   */
  private showOverlay(message: string, durationMs: number): void {
    if (this.overlayTimer) {
      clearTimeout(this.overlayTimer);
    }
    this.updateState({ battleOverlayMessage: message });
    this.overlayTimer = setTimeout(() => {
      this.updateState({ battleOverlayMessage: null });
      this.overlayTimer = null;
    }, durationMs);
  }

  /**
   * Handle battle events.
   */
  private handleBattleEvent(event: BattleEvent): void {
    switch (event.type) {
      case 'battle_started':
        this.battleAI.resetBattle();
        console.log('[AIEngine] Battle started:', event.isTrainerBattle ? `Trainer #${event.trainerId}` : 'Wild');

        if (!event.isTrainerBattle) {
          // Store party size before wild battle for catch detection
          this.partySizeBeforeBattle = this._state.gameState?.party.length ?? 0;

          // Wild encounter: generate flavor text
          const oppMon = this.battleMonitor.getOpponentPokemon();
          if (oppMon) {
            generateWildEncounterFlavor(
              this.config.provider,
              oppMon.species,
              oppMon.level,
              oppMon.nature ? (['Hardy','Lonely','Brave','Adamant','Naughty','Bold','Docile','Relaxed','Impish','Lax','Timid','Hasty','Serious','Jolly','Naive','Modest','Mild','Quiet','Bashful','Rash','Calm','Gentle','Sassy','Careful','Quirky'].indexOf(oppMon.nature)) : 0,
            ).then((flavor) => {
              this.updateState({ battleOverlayMessage: flavor, wildEncounterFlavor: flavor });
            }).catch(() => { /* fire-and-forget */ });
          }
        } else {
          // Trainer battle: generate pre-battle dialogue
          const playerMon = this.battleMonitor.getPlayerPokemon();
          const oppMon = this.battleMonitor.getOpponentPokemon();
          const gs = this._state.gameState;
          if (playerMon && oppMon && gs) {
            const trainerClass = 'Trainer';
            const trainerName = `Trainer #${event.trainerId}`;
            const prompt = buildPreBattlePrompt({
              playerPokemon: playerMon,
              opponentPokemon: oppMon,
              trainerClass,
              trainerName,
              playerTeam: gs.party,
            });
            this.config.provider.generate(prompt, {
              systemPrompt: 'Write brief Pokemon trainer dialogue. Max 70 chars. No quotes.',
              maxTokens: 48,
              temperature: 0.8,
              timeout: 3000,
            }).then((response) => {
              this.showOverlay(response.trim(), 5000);
            }).catch(() => { /* fire-and-forget */ });
          }
        }
        break;

      case 'battle_ended': {
        const gs = this._state.gameState;
        if (gs && this.battleMonitor.isTrainerBattle) {
          const won = event.outcome === 1; // B_OUTCOME_WON
          const trainerId = this.battleMonitor.currentTrainerId;
          const trainerClass = 'Trainer';
          const trainerName = `Trainer #${trainerId}`;

          // Populate trainer team from battle monitor
          const oppMon = this.battleMonitor.getOpponentPokemon();
          const trainerTeam = oppMon ? [oppMon.speciesName] : [];

          this.journal = recordBattle(this.journal, {
            trainerId,
            trainerClass,
            trainerName,
            trainerTeam,
            playerTeam: gs.party.map(p => p.speciesName),
            result: won ? 'won' : 'lost',
            timestamp: Date.now(),
          });

          // Generate post-battle dialogue
          const playerMon = this.battleMonitor.getPlayerPokemon();
          if (playerMon && oppMon) {
            const postPrompt = buildPostBattlePrompt({
              playerPokemon: playerMon,
              opponentPokemon: oppMon,
              trainerClass,
              trainerName,
              playerTeam: gs.party,
            }, won);
            this.config.provider.generate(postPrompt, {
              systemPrompt: 'Write brief Pokemon trainer dialogue. Max 70 chars. No quotes.',
              maxTokens: 48,
              temperature: 0.8,
              timeout: 3000,
            }).then((response) => {
              this.showOverlay(response.trim(), 5000);
            }).catch(() => { /* fire-and-forget */ });
          }

          // If player lost, update trainer progression
          if (!won) {
            const existingProg = getTrainerProgression(this.journal, trainerId);
            const oppTeam = oppMon ? [{ species: oppMon.species, level: oppMon.level }] : [];
            const updatedProg = updateProgressionOnLoss(
              existingProg,
              trainerId,
              gs.party,
              oppTeam,
              false, // TODO: detect gym leader
            );
            this.journal = {
              ...this.journal,
              trainerProgressions: {
                ...this.journal.trainerProgressions,
                [trainerId]: updatedProg,
              },
            };
          }
        }
        // Catch detection: if wild battle ended and party grew, a Pokemon was caught
        if (!this.battleMonitor.isTrainerBattle && gs) {
          const currentPartySize = gs.party.length;
          if (currentPartySize > this.partySizeBeforeBattle) {
            const caughtPokemon = gs.party[gs.party.length - 1];
            this.handleCatch(caughtPokemon, gs).catch(() => { /* fire-and-forget */ });
          }
        }

        this.updateState({ battleOverlayMessage: null, wildEncounterFlavor: null });
        break;
      }

      case 'pokemon_fainted':
        this.battleAI.recordTurn(
          `${event.side === 'player' ? 'Player' : 'Opponent'}'s ${event.pokemon} fainted.`
        );

        // Generate reaction when opponent's Pokemon faints in trainer battle
        if (event.side === 'opponent' && this.battleMonitor.isTrainerBattle) {
          const trainerId = this.battleMonitor.currentTrainerId;
          const trainerClass = 'Trainer';
          const trainerName = `Trainer #${trainerId}`;
          const intelligence = getTrainerIntelligence(trainerClass);
          const reactionPrompt = buildBattleReactionPrompt(
            trainerClass,
            trainerName,
            `${event.pokemon} fainted!`,
            intelligence,
          );
          this.config.provider.generate(reactionPrompt, {
            systemPrompt: buildBattleReactionSystemPrompt(),
            maxTokens: 32,
            temperature: 0.9,
            timeout: 3000,
          }).then((response) => {
            this.showOverlay(response.trim(), 3000);
          }).catch(() => { /* fire-and-forget */ });
        }
        break;

      case 'hp_changed':
        if (event.from > event.to) {
          const damage = event.from - event.to;
          this.battleAI.recordTurn(
            `${event.side === 'player' ? 'Player' : 'Opponent'}'s ${event.pokemon} took ${damage} damage. (${event.to}/${event.maxHp} HP)`
          );

          // If opponent takes > 50% of max HP in one hit, generate reaction
          if (event.side === 'opponent' && this.battleMonitor.isTrainerBattle && damage > event.maxHp * 0.5) {
            const trainerId = this.battleMonitor.currentTrainerId;
            const trainerClass = 'Trainer';
            const trainerName = `Trainer #${trainerId}`;
            const intelligence = getTrainerIntelligence(trainerClass);
            const reactionPrompt = buildBattleReactionPrompt(
              trainerClass,
              trainerName,
              `${event.pokemon} took a massive hit! (${damage}/${event.maxHp} HP lost)`,
              intelligence,
            );
            this.config.provider.generate(reactionPrompt, {
              systemPrompt: buildBattleReactionSystemPrompt(),
              maxTokens: 32,
              temperature: 0.9,
              timeout: 3000,
            }).then((response) => {
              this.showOverlay(response.trim(), 3000);
            }).catch(() => { /* fire-and-forget */ });
          }
        }
        break;

      case 'pokemon_switched':
        this.battleAI.recordTurn(
          `${event.side === 'player' ? 'Player' : 'Opponent'} switched to ${event.pokemon}.`
        );
        break;
    }
  }

  /**
   * Handle a newly caught Pokemon: record in journal and generate pokedex entry.
   */
  private async handleCatch(pokemon: GameState['party'][number], gameState: GameState): Promise<void> {
    console.log(`[AIEngine] Catch detected: ${pokemon.nickname || pokemon.speciesName} (Lv.${pokemon.level})`);

    const location = `Map ${gameState.mapGroup}-${gameState.mapNumber}`;

    this.journal = recordCatch(this.journal, {
      species: pokemon.speciesName,
      nickname: pokemon.nickname,
      location,
      level: pokemon.level,
      nature: pokemon.nature,
      ballUsed: 'Poke Ball',
      timestamp: Date.now(),
    });

    generatePokedexEntry(this.config.provider, {
      species: pokemon.species,
      level: pokemon.level,
      nature: pokemon.nature,
      gender: 'Unknown',
      location,
      turnsInBattle: 0,
      ballsThrown: 1,
      ballType: 'Poke Ball',
      movesUsed: [],
      playerTeamSpecies: gameState.party.map(p => p.speciesName),
      badges: gameState.badges,
      wasFirstCatch: getUniqueSpeciesCount() === 0,
    }).catch(() => { /* fire-and-forget */ });

    this.showOverlay(`Caught ${pokemon.nickname || pokemon.speciesName}!`, 5000);
  }

  /**
   * Check if new Pokemon species appeared in the party and generate personalities.
   */
  private checkPartyChanges(gameState: GameState): void {
    const currentSpecies = gameState.party.map(p => p.species);

    for (const pokemon of gameState.party) {
      if (!this.lastPartySpecies.includes(pokemon.species)) {
        // New species detected — generate personality (fire-and-forget)
        getOrGeneratePersonality(this.config.provider, pokemon)
          .catch(() => { /* fire-and-forget */ });
      }
    }

    this.lastPartySpecies = currentSpecies;
  }

  private updateState(partial: Partial<AIEngineState>): void {
    this._state = { ...this._state, ...partial };
    for (const listener of this.stateListeners) {
      listener(this._state);
    }
  }

  /**
   * Clean up.
   */
  destroy(): void {
    this.stateListeners.clear();
    this.battleAI.resetBattle();
    this.dialogueDetector.reset();
    this.battleMonitor.reset();
  }
}
