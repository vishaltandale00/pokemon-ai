import { MemoryReader } from '../memory/reader';
import { readBattlePokemon } from '../memory/game-state';
import type { BattlePokemonSummary } from '../memory/pokemon-data';
import * as ADDR from '../memory/addresses';

export type BattleEvent =
  | { type: 'battle_started'; isTrainerBattle: boolean; trainerId: number }
  | { type: 'battle_ended'; outcome: number }
  | { type: 'pokemon_fainted'; side: 'player' | 'opponent'; pokemon: string }
  | { type: 'pokemon_switched'; side: 'player' | 'opponent'; pokemon: string }
  | { type: 'hp_changed'; side: 'player' | 'opponent'; pokemon: string; from: number; to: number; maxHp: number }
  | { type: 'stat_changed'; side: 'player' | 'opponent'; pokemon: string; stat: string; stages: number }
  | { type: 'none' };

export class BattleMonitor {
  private reader: MemoryReader;
  private wasInBattle: boolean = false;
  private prevPlayerHp: number = 0;
  private prevOpponentHp: number = 0;
  private prevPlayerSpecies: number = 0;
  private prevOpponentSpecies: number = 0;
  private prevOutcome: number = 0;
  private _isInBattle: boolean = false;
  private _currentTrainerId: number = 0;
  private _isTrainerBattle: boolean = false;

  constructor(reader: MemoryReader) {
    this.reader = reader;
  }

  get isInBattle(): boolean {
    return this._isInBattle;
  }

  get currentTrainerId(): number {
    return this._currentTrainerId;
  }

  get isTrainerBattle(): boolean {
    return this._isTrainerBattle;
  }

  /**
   * Poll battle state. Call once per frame.
   * Returns the most significant event that occurred.
   */
  poll(): BattleEvent {
    if (!this.reader.isAttached() || !this.reader.isCalibrated()) {
      return { type: 'none' };
    }

    const battleFlags = this.reader.readU32(ADDR.EWRAM_BATTLE_TYPE_FLAGS);
    const inBattle = battleFlags !== 0;
    const outcome = this.reader.readU8(ADDR.EWRAM_BATTLE_OUTCOME);

    // Battle start detection
    if (inBattle && !this.wasInBattle) {
      this._isInBattle = true;
      this.wasInBattle = true;

      const isTrainer = (battleFlags & 0x08) !== 0; // BATTLE_TYPE_TRAINER flag
      this._isTrainerBattle = isTrainer;
      this._currentTrainerId = isTrainer
        ? this.reader.readU16(ADDR.EWRAM_TRAINER_BATTLE_OPP_A)
        : 0;

      // Initialize HP tracking
      const playerMon = readBattlePokemon(this.reader, 0);
      const opponentMon = readBattlePokemon(this.reader, 1);
      this.prevPlayerHp = playerMon?.hp ?? 0;
      this.prevOpponentHp = opponentMon?.hp ?? 0;
      this.prevPlayerSpecies = playerMon?.species ?? 0;
      this.prevOpponentSpecies = opponentMon?.species ?? 0;
      this.prevOutcome = 0;

      return {
        type: 'battle_started',
        isTrainerBattle: isTrainer,
        trainerId: this._currentTrainerId,
      };
    }

    // Battle end detection
    if (!inBattle && this.wasInBattle) {
      this.wasInBattle = false;
      this._isInBattle = false;
      const finalOutcome = this.prevOutcome || outcome;
      return { type: 'battle_ended', outcome: finalOutcome };
    }

    // Mid-battle monitoring
    if (inBattle) {
      // Check battle outcome change
      if (outcome !== this.prevOutcome && outcome !== 0) {
        this.prevOutcome = outcome;
        // Don't emit yet - wait for battle_ended
      }

      const playerMon = readBattlePokemon(this.reader, 0);
      const opponentMon = readBattlePokemon(this.reader, 1);

      // Pokemon switch detection
      if (playerMon && playerMon.species !== this.prevPlayerSpecies && this.prevPlayerSpecies !== 0) {
        this.prevPlayerSpecies = playerMon.species;
        this.prevPlayerHp = playerMon.hp;
        return { type: 'pokemon_switched', side: 'player', pokemon: playerMon.speciesName };
      }
      if (opponentMon && opponentMon.species !== this.prevOpponentSpecies && this.prevOpponentSpecies !== 0) {
        this.prevOpponentSpecies = opponentMon.species;
        this.prevOpponentHp = opponentMon.hp;
        return { type: 'pokemon_switched', side: 'opponent', pokemon: opponentMon.speciesName };
      }

      // Faint detection
      if (playerMon && playerMon.hp === 0 && this.prevPlayerHp > 0) {
        this.prevPlayerHp = 0;
        return { type: 'pokemon_fainted', side: 'player', pokemon: playerMon.speciesName };
      }
      if (opponentMon && opponentMon.hp === 0 && this.prevOpponentHp > 0) {
        this.prevOpponentHp = 0;
        return { type: 'pokemon_fainted', side: 'opponent', pokemon: opponentMon.speciesName };
      }

      // HP change detection
      if (playerMon && playerMon.hp !== this.prevPlayerHp) {
        const from = this.prevPlayerHp;
        this.prevPlayerHp = playerMon.hp;
        return { type: 'hp_changed', side: 'player', pokemon: playerMon.speciesName, from, to: playerMon.hp, maxHp: playerMon.maxHp };
      }
      if (opponentMon && opponentMon.hp !== this.prevOpponentHp) {
        const from = this.prevOpponentHp;
        this.prevOpponentHp = opponentMon.hp;
        return { type: 'hp_changed', side: 'opponent', pokemon: opponentMon.speciesName, from, to: opponentMon.hp, maxHp: opponentMon.maxHp };
      }
    }

    return { type: 'none' };
  }

  /**
   * Get current battler data.
   */
  getPlayerPokemon(): BattlePokemonSummary | null {
    if (!this._isInBattle) return null;
    return readBattlePokemon(this.reader, 0);
  }

  getOpponentPokemon(): BattlePokemonSummary | null {
    if (!this._isInBattle) return null;
    return readBattlePokemon(this.reader, 1);
  }

  /**
   * Reset state.
   */
  reset(): void {
    this.wasInBattle = false;
    this._isInBattle = false;
    this._currentTrainerId = 0;
    this._isTrainerBattle = false;
    this.prevPlayerHp = 0;
    this.prevOpponentHp = 0;
    this.prevPlayerSpecies = 0;
    this.prevOpponentSpecies = 0;
    this.prevOutcome = 0;
  }
}
