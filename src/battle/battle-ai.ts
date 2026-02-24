import type { LLMProvider } from '../ai/llm-provider';
import type { BattlePokemonSummary } from '../memory/pokemon-data';
import { buildBattleAIPrompt, buildBattleAISystemPrompt } from '../ai/context-builder';
import type { BattleContext } from '../ai/context-builder';
import type { PokemonSummary } from '../memory/pokemon-data';

export interface BattleAIConfig {
  provider: LLMProvider;
  onMoveChosen?: (moveIndex: number, reasoning?: string) => void;
  onFallback?: (reason: string) => void;
  enabled?: boolean;
}

/**
 * AI-driven battle move selection (Point 4).
 *
 * Replaces the vanilla BattleAI_ChooseMoveOrAction() logic.
 * The LLM receives the current battle state and returns a move index (0-3).
 *
 * Latency strategy:
 * - Pre-generate the move during the player's turn selection
 * - Cache the result for when the enemy turn begins
 * - If LLM times out, fall back to a simple heuristic
 */
export class BattleAI {
  private config: BattleAIConfig;
  private _enabled: boolean;
  private pendingMove: Promise<number> | null = null;
  private cachedMove: number | null = null;
  private turnHistory: string[] = [];

  constructor(config: BattleAIConfig) {
    this.config = config;
    this._enabled = config.enabled ?? true;
  }

  get enabled(): boolean {
    return this._enabled;
  }

  set enabled(value: boolean) {
    this._enabled = value;
  }

  /**
   * Pre-generate a move choice.
   * Call this during the player's turn to hide latency.
   */
  preGenerateMove(
    playerPokemon: BattlePokemonSummary,
    opponentPokemon: BattlePokemonSummary,
    playerTeam: PokemonSummary[],
    trainerClass?: string,
    trainerName?: string,
  ): void {
    if (!this._enabled) return;

    this.cachedMove = null;

    const context: BattleContext = {
      playerPokemon,
      opponentPokemon,
      trainerClass,
      trainerName,
      turnHistory: this.turnHistory,
      playerTeam,
    };

    this.pendingMove = this.generateMove(context);
    this.pendingMove.then((move) => {
      this.cachedMove = move;
    }).catch(() => {
      this.cachedMove = null;
    });
  }

  /**
   * Get the chosen move. If pre-generation completed, returns immediately.
   * Otherwise waits for the LLM, with a timeout fallback.
   */
  async getMove(
    playerPokemon: BattlePokemonSummary,
    opponentPokemon: BattlePokemonSummary,
    playerTeam: PokemonSummary[],
    trainerClass?: string,
    trainerName?: string,
  ): Promise<number> {
    if (!this._enabled) {
      return this.fallbackMove(opponentPokemon);
    }

    // If we have a cached pre-generated move, use it
    if (this.cachedMove !== null) {
      const move = this.cachedMove;
      this.cachedMove = null;
      this.pendingMove = null;
      this.config.onMoveChosen?.(move);
      return move;
    }

    // If pre-generation is in progress, wait for it
    if (this.pendingMove) {
      try {
        const move = await Promise.race([
          this.pendingMove,
          new Promise<number>((_, reject) =>
            setTimeout(() => reject(new Error('timeout')), 3000)
          ),
        ]);
        this.pendingMove = null;
        this.config.onMoveChosen?.(move);
        return move;
      } catch {
        this.pendingMove = null;
        // Fall through to generate fresh or fallback
      }
    }

    // Generate fresh
    try {
      const context: BattleContext = {
        playerPokemon,
        opponentPokemon,
        trainerClass,
        trainerName,
        turnHistory: this.turnHistory,
        playerTeam,
      };
      const move = await this.generateMove(context);
      this.config.onMoveChosen?.(move);
      return move;
    } catch {
      return this.fallbackMove(opponentPokemon);
    }
  }

  /**
   * Record a turn in the battle history.
   */
  recordTurn(description: string): void {
    this.turnHistory.push(description);
    // Keep last 10 turns
    if (this.turnHistory.length > 10) {
      this.turnHistory = this.turnHistory.slice(-10);
    }
  }

  /**
   * Reset for a new battle.
   */
  resetBattle(): void {
    this.turnHistory = [];
    this.cachedMove = null;
    this.pendingMove = null;
  }

  private async generateMove(context: BattleContext): Promise<number> {
    const prompt = buildBattleAIPrompt(context);
    const systemPrompt = buildBattleAISystemPrompt(context.trainerClass);

    const response = await this.config.provider.generate(prompt, {
      systemPrompt,
      maxTokens: 16,
      temperature: 0.3,
      timeout: 3000,
    });

    return this.parseMoveResponse(response, context.opponentPokemon);
  }

  /**
   * Parse the LLM response into a move index.
   * Expects a single digit 0-3.
   */
  private parseMoveResponse(response: string, pokemon: BattlePokemonSummary): number {
    const cleaned = response.trim();

    // Try to find a digit 0-3 in the response
    const match = cleaned.match(/[0-3]/);
    if (match) {
      const moveIdx = parseInt(match[0], 10);
      // Validate the move has PP remaining
      if (moveIdx < pokemon.moves.length && pokemon.moves[moveIdx].pp > 0) {
        return moveIdx;
      }
    }

    // Fallback
    this.config.onFallback?.('Could not parse LLM response');
    return this.fallbackMove(pokemon);
  }

  /**
   * Simple fallback: pick the first move with PP remaining.
   */
  private fallbackMove(pokemon: BattlePokemonSummary): number {
    for (let i = 0; i < pokemon.moves.length; i++) {
      if (pokemon.moves[i].pp > 0) {
        this.config.onFallback?.('Using fallback move selection');
        return i;
      }
    }
    return 0; // Struggle
  }
}
