// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BattleAI } from './battle-ai';
import type { LLMProvider } from '../ai/llm-provider';
import type { BattlePokemonSummary, PokemonSummary } from '../memory/pokemon-data';

// ── Helpers ──────────────────────────────────────────────────────────────────

function createMockProvider(response: string = '2'): LLMProvider {
  return {
    name: 'mock',
    generate: vi.fn().mockResolvedValue(response),
    isAvailable: vi.fn().mockResolvedValue(true),
  };
}

function makeBattlePokemon(overrides: Partial<BattlePokemonSummary> = {}): BattlePokemonSummary {
  return {
    species: 6,
    speciesName: 'Charizard',
    nickname: 'CHARIZARD',
    level: 50,
    hp: 150,
    maxHp: 150,
    moves: [
      { id: 53, name: 'Flamethrower', pp: 15 },
      { id: 58, name: 'Ice Beam', pp: 10 },
      { id: 89, name: 'Earthquake', pp: 10 },
      { id: 94, name: 'Psychic', pp: 10 },
    ],
    nature: 'Modest',
    isEgg: false,
    statusCondition: 0,
    attack: 130,
    defense: 110,
    speed: 150,
    spAttack: 180,
    spDefense: 130,
    statStages: { attack: 0, defense: 0, speed: 0, spAttack: 0, spDefense: 0, accuracy: 0, evasion: 0 },
    ...overrides,
  };
}

function makePartySummary(overrides: Partial<PokemonSummary> = {}): PokemonSummary {
  return {
    species: 6,
    speciesName: 'Charizard',
    nickname: 'CHARIZARD',
    level: 50,
    hp: 150,
    maxHp: 150,
    moves: [
      { id: 53, name: 'Flamethrower', pp: 15 },
    ],
    nature: 'Modest',
    isEgg: false,
    statusCondition: 0,
    ...overrides,
  };
}

// ── Tests ────────────────────────────────────────────────────────────────────

describe('BattleAI', () => {
  let provider: LLMProvider;
  let ai: BattleAI;
  let playerMon: BattlePokemonSummary;
  let opponentMon: BattlePokemonSummary;
  let playerTeam: PokemonSummary[];

  beforeEach(() => {
    vi.clearAllMocks();
    provider = createMockProvider('2');
    ai = new BattleAI({ provider });
    playerMon = makeBattlePokemon({ species: 25, speciesName: 'Pikachu', hp: 55, maxHp: 55 });
    opponentMon = makeBattlePokemon({ species: 6, speciesName: 'Charizard', hp: 150, maxHp: 150 });
    playerTeam = [makePartySummary({ species: 25, speciesName: 'Pikachu' })];
  });

  // 1. getMove returns LLM-chosen move index
  it('getMove returns LLM-chosen move index', async () => {
    const move = await ai.getMove(playerMon, opponentMon, playerTeam);
    expect(move).toBe(2);
    expect(provider.generate).toHaveBeenCalledOnce();
  });

  // 2. getMove falls back to first valid move on LLM failure
  it('getMove falls back on LLM failure', async () => {
    vi.mocked(provider.generate).mockRejectedValue(new Error('network error'));
    const onFallback = vi.fn();
    ai = new BattleAI({ provider, onFallback });

    const move = await ai.getMove(playerMon, opponentMon, playerTeam);
    // Should return first move with PP > 0
    expect(move).toBe(0);
    expect(onFallback).toHaveBeenCalled();
  });

  // 3. preGenerateMove caches result for getMove
  it('preGenerateMove caches result for getMove', async () => {
    ai.preGenerateMove(playerMon, opponentMon, playerTeam);

    // Wait for the async generation to complete
    await vi.waitFor(() => {
      // The generate function should have been called
      expect(provider.generate).toHaveBeenCalledOnce();
    });

    // Allow microtask for .then() to execute
    await new Promise((r) => setTimeout(r, 10));

    const move = await ai.getMove(playerMon, opponentMon, playerTeam);
    expect(move).toBe(2);
    // Should NOT have called generate again (used cache)
    expect(provider.generate).toHaveBeenCalledOnce();
  });

  // 4. parseMoveResponse extracts digit from response
  it('extracts digit from verbose LLM response', async () => {
    vi.mocked(provider.generate).mockResolvedValue('I think move 1 is best');
    const move = await ai.getMove(playerMon, opponentMon, playerTeam);
    expect(move).toBe(1);
  });

  // 5. parseMoveResponse falls back when no valid digit
  it('falls back when response has no valid digit', async () => {
    vi.mocked(provider.generate).mockResolvedValue('I cannot decide');
    const onFallback = vi.fn();
    ai = new BattleAI({ provider, onFallback });

    const move = await ai.getMove(playerMon, opponentMon, playerTeam);
    expect(move).toBe(0); // first move with PP
    expect(onFallback).toHaveBeenCalled();
  });

  // 6. parseMoveResponse skips moves with 0 PP
  it('skips moves with 0 PP', async () => {
    // Move 1 has 0 PP, LLM picks 1
    opponentMon.moves[1].pp = 0;
    vi.mocked(provider.generate).mockResolvedValue('1');
    const onFallback = vi.fn();
    ai = new BattleAI({ provider, onFallback });

    const move = await ai.getMove(playerMon, opponentMon, playerTeam);
    // Move 1 has 0 PP, so fallback picks first with PP (move 0)
    expect(move).toBe(0);
    expect(onFallback).toHaveBeenCalled();
  });

  // 7. recordTurn tracks battle history
  it('recordTurn tracks battle history', async () => {
    ai.recordTurn('Turn 1: Charizard used Flamethrower');
    ai.recordTurn('Turn 2: Pikachu used Thunderbolt');

    // The turn history is passed to the LLM via context
    await ai.getMove(playerMon, opponentMon, playerTeam);

    const callArgs = vi.mocked(provider.generate).mock.calls[0][0];
    expect(callArgs).toContain('Turn 1');
    expect(callArgs).toContain('Turn 2');
  });

  // 8. recordTurn limits to last 10 turns
  it('recordTurn limits to last 10 turns', async () => {
    for (let i = 1; i <= 15; i++) {
      ai.recordTurn(`Turn ${i}: action`);
    }

    await ai.getMove(playerMon, opponentMon, playerTeam);

    const callArgs = vi.mocked(provider.generate).mock.calls[0][0];
    // Turns 1-5 should have been trimmed by recordTurn (keeps last 10)
    expect(callArgs).not.toContain('Turn 1:');
    expect(callArgs).not.toContain('Turn 5:');
    // buildBattleAIPrompt slices the last 5 from the 10 kept,
    // so turns 11-15 should appear in the prompt
    expect(callArgs).toContain('Turn 11');
    expect(callArgs).toContain('Turn 15');
    // Turn 6 was kept by recordTurn but sliced out by buildBattleAIPrompt
    expect(callArgs).not.toContain('Turn 6:');
  });

  // 9. resetBattle clears history and cache
  it('resetBattle clears history and cache', async () => {
    ai.recordTurn('Turn 1: something happened');
    ai.preGenerateMove(playerMon, opponentMon, playerTeam);

    // Wait for pre-generation
    await new Promise((r) => setTimeout(r, 10));

    ai.resetBattle();

    // After reset, generate should be called fresh (no cache)
    vi.mocked(provider.generate).mockClear();
    await ai.getMove(playerMon, opponentMon, playerTeam);

    expect(provider.generate).toHaveBeenCalledOnce();
    // History should be empty - prompt should not contain Turn 1
    const callArgs = vi.mocked(provider.generate).mock.calls[0][0];
    expect(callArgs).not.toContain('Turn 1');
  });

  // 10. disabled AI always returns fallback
  it('disabled AI always returns fallback', async () => {
    const onFallback = vi.fn();
    ai = new BattleAI({ provider, enabled: false, onFallback });

    const move = await ai.getMove(playerMon, opponentMon, playerTeam);
    // Should return first move with PP
    expect(move).toBe(0);
    expect(provider.generate).not.toHaveBeenCalled();
    expect(onFallback).toHaveBeenCalled();
  });

  it('preGenerateMove does nothing when disabled', () => {
    ai = new BattleAI({ provider, enabled: false });
    ai.preGenerateMove(playerMon, opponentMon, playerTeam);
    expect(provider.generate).not.toHaveBeenCalled();
  });

  // 11. onMoveChosen callback fires
  it('onMoveChosen callback fires on successful move', async () => {
    const onMoveChosen = vi.fn();
    ai = new BattleAI({ provider, onMoveChosen });

    await ai.getMove(playerMon, opponentMon, playerTeam);
    expect(onMoveChosen).toHaveBeenCalledWith(2);
  });

  it('onMoveChosen fires when using cached move', async () => {
    const onMoveChosen = vi.fn();
    ai = new BattleAI({ provider, onMoveChosen });

    ai.preGenerateMove(playerMon, opponentMon, playerTeam);
    await new Promise((r) => setTimeout(r, 10));

    await ai.getMove(playerMon, opponentMon, playerTeam);
    expect(onMoveChosen).toHaveBeenCalledWith(2);
  });

  // 12. onFallback callback fires
  it('onFallback fires on LLM failure', async () => {
    vi.mocked(provider.generate).mockRejectedValue(new Error('fail'));
    const onFallback = vi.fn();
    ai = new BattleAI({ provider, onFallback });

    await ai.getMove(playerMon, opponentMon, playerTeam);
    expect(onFallback).toHaveBeenCalledWith('Using fallback move selection');
  });

  it('onFallback fires when response is unparseable', async () => {
    vi.mocked(provider.generate).mockResolvedValue('no digits here');
    const onFallback = vi.fn();
    ai = new BattleAI({ provider, onFallback });

    await ai.getMove(playerMon, opponentMon, playerTeam);
    expect(onFallback).toHaveBeenCalledWith('Could not parse LLM response');
  });

  // enabled getter/setter
  it('enabled getter reflects constructor config', () => {
    const enabledAi = new BattleAI({ provider, enabled: true });
    expect(enabledAi.enabled).toBe(true);

    const disabledAi = new BattleAI({ provider, enabled: false });
    expect(disabledAi.enabled).toBe(false);
  });

  it('enabled setter changes behavior', async () => {
    ai.enabled = false;
    const move = await ai.getMove(playerMon, opponentMon, playerTeam);
    expect(provider.generate).not.toHaveBeenCalled();
    expect(move).toBe(0);

    ai.enabled = true;
    await ai.getMove(playerMon, opponentMon, playerTeam);
    expect(provider.generate).toHaveBeenCalledOnce();
  });

  // Fallback returns 0 (Struggle) when all moves have 0 PP
  it('fallback returns 0 when all moves have 0 PP', async () => {
    vi.mocked(provider.generate).mockRejectedValue(new Error('fail'));
    opponentMon.moves.forEach((m) => { m.pp = 0; });

    const move = await ai.getMove(playerMon, opponentMon, playerTeam);
    expect(move).toBe(0); // Struggle
  });
});
