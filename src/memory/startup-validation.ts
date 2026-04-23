import type { RomStartMode } from '../emulator/mgba-init';
import { IWRAM_SAVEBLOCK2_PTR, SB2_TRAINER_ID } from './addresses';
import { readGameState, type GameState } from './game-state';
import type { MemoryReader } from './reader';

export interface StartupCoherenceResult {
  ok: boolean;
  reason: string;
}

export interface StartupCoherenceOptions {
  durationMs?: number;
  intervalMs?: number;
  minCoherentSamples?: number;
}

export function hasReadablePlayerName(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return false;
  // Emerald trainer names are short and should not contain decode-noise bytes.
  return /^[A-Za-z0-9 ]{1,10}$/.test(trimmed);
}

export function readTrainerId(reader: MemoryReader): number {
  const sb2Ptr = reader.readPointer(IWRAM_SAVEBLOCK2_PTR);
  return reader.readU32(sb2Ptr + SB2_TRAINER_ID);
}

export function evaluateStartupState(
  state: GameState,
  mode: RomStartMode,
  trainerId: number,
): StartupCoherenceResult {
  const playerName = state.playerName.trim();
  const nameReadable = playerName.length === 0 || hasReadablePlayerName(playerName);
  if (!nameReadable) {
    return { ok: false, reason: 'garbled player name' };
  }
  if (state.partyCount < 0 || state.partyCount > 6) {
    return { ok: false, reason: `invalid party count (${state.partyCount})` };
  }

  const mapResolved = !(state.mapGroup === 0 && state.mapNumber === 0);
  const trainerIdNonZero = trainerId !== 0;

  if (mode === 'continue') {
    if (!hasReadablePlayerName(playerName)) {
      return { ok: false, reason: 'continue mode requires readable player name' };
    }
    if (!trainerIdNonZero) {
      return { ok: false, reason: 'continue mode requires nonzero trainer id' };
    }
    if (state.partyCount < 1 || state.party.length < 1) {
      return { ok: false, reason: 'continue mode requires non-empty party' };
    }
    const mon0 = state.party[0];
    const monSane =
      mon0.level >= 1 &&
      mon0.level <= 100 &&
      mon0.maxHp > 0 &&
      mon0.maxHp <= 999 &&
      mon0.hp <= mon0.maxHp;
    if (!monSane) {
      return { ok: false, reason: 'continue mode requires sane first party mon' };
    }
    if (!mapResolved && !state.isInBattle) {
      return { ok: false, reason: 'continue mode requires map or active battle context' };
    }
    if (state.isInBattle && !state.dialogueActive && !mapResolved) {
      return { ok: false, reason: 'battle flag incoherent with map/dialogue' };
    }
    return { ok: true, reason: 'coherent continue state' };
  }

  if (state.isInBattle && !state.dialogueActive && !mapResolved && state.partyCount === 0) {
    return { ok: false, reason: 'new mode battle flag incoherent with intro state' };
  }
  if (!trainerIdNonZero && !mapResolved && state.partyCount === 0 && playerName.length === 0) {
    return { ok: false, reason: 'new mode unresolved zero-state candidate' };
  }
  return { ok: true, reason: 'coherent new state' };
}

export async function sampleStartupCoherence(
  reader: MemoryReader,
  mode: RomStartMode,
  options?: StartupCoherenceOptions,
): Promise<StartupCoherenceResult> {
  const durationMs = options?.durationMs ?? 2000;
  const intervalMs = options?.intervalMs ?? 200;
  const minCoherentSamples = options?.minCoherentSamples ?? 2;

  let coherentSamples = 0;
  let lastReason = 'no samples collected';
  const startedAt = Date.now();

  while (Date.now() - startedAt < durationMs) {
    try {
      const startupState = readGameState(reader);
      const trainerId = readTrainerId(reader);
      const coherence = evaluateStartupState(startupState, mode, trainerId);
      if (coherence.ok) {
        coherentSamples += 1;
        if (coherentSamples >= minCoherentSamples) {
          return { ok: true, reason: 'coherent startup samples observed' };
        }
      } else {
        lastReason = coherence.reason;
      }
    } catch {
      lastReason = 'readGameState/readTrainerId threw during startup coherence check';
    }

    await new Promise((r) => setTimeout(r, intervalMs));
  }

  return { ok: false, reason: lastReason };
}
