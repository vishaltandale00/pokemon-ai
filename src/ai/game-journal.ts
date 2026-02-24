/**
 * Persistent game journal stored in localStorage.
 * Tracks battles, catches, team history, and significant moments.
 * Supports trainer progression tracking (Point 15 - opponent XP gain on player loss).
 */

export interface TrainerBattleRecord {
  trainerId: number;
  trainerClass: string;
  trainerName: string;
  trainerTeam: string[];  // species names
  playerTeam: string[];   // species names
  result: 'won' | 'lost';
  keyMoment?: string;     // e.g. "Torchic swept with Ember"
  timestamp: number;
}

export interface TrainerProgression {
  trainerId: number;
  totalXpGained: number;  // accumulated XP from victories over player
  timesDefeatedPlayer: number;
  pokemonLevels: { species: number; baseLevel: number; currentLevel: number }[];
  lastBattle: number;     // timestamp
}

export interface CatchRecord {
  species: string;
  nickname: string;
  location: string;
  level: number;
  nature: string;
  ballUsed?: string;
  timestamp: number;
}

export interface GameJournal {
  badges: string[];
  defeatedTrainers: TrainerBattleRecord[];
  caughtPokemon: CatchRecord[];
  playerTeamHistory: { species: string; level: number; timestamp: number }[];
  significantMoments: string[];
  trainerProgressions: Record<number, TrainerProgression>; // keyed by trainerId
}

const STORAGE_KEY = 'pokemon-ai-journal';

/**
 * Load the game journal from localStorage.
 */
export function loadJournal(): GameJournal {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw);
  } catch {
    // corrupted data, start fresh
  }
  return createEmptyJournal();
}

/**
 * Save the game journal to localStorage.
 */
export function saveJournal(journal: GameJournal): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(journal));
}

/**
 * Create an empty journal.
 */
export function createEmptyJournal(): GameJournal {
  return {
    badges: [],
    defeatedTrainers: [],
    caughtPokemon: [],
    playerTeamHistory: [],
    significantMoments: [],
    trainerProgressions: {},
  };
}

/**
 * Record a trainer battle result.
 */
export function recordBattle(
  journal: GameJournal,
  record: TrainerBattleRecord,
): GameJournal {
  const updated = { ...journal };
  updated.defeatedTrainers = [...journal.defeatedTrainers, record];

  // Add significant moment
  const moment = record.result === 'won'
    ? `Defeated ${record.trainerClass} ${record.trainerName} with ${record.playerTeam.join(', ')}`
    : `Lost to ${record.trainerClass} ${record.trainerName}'s ${record.trainerTeam.join(', ')}`;
  updated.significantMoments = [...journal.significantMoments, moment];

  // If player lost, update trainer progression (Point 15)
  if (record.result === 'lost') {
    updated.trainerProgressions = {
      ...journal.trainerProgressions,
      [record.trainerId]: updateTrainerProgression(
        journal.trainerProgressions[record.trainerId],
        record,
      ),
    };
  }

  saveJournal(updated);
  return updated;
}

/**
 * Update trainer progression when player loses (Point 15).
 */
function updateTrainerProgression(
  existing: TrainerProgression | undefined,
  battle: TrainerBattleRecord,
): TrainerProgression {
  if (!existing) {
    return {
      trainerId: battle.trainerId,
      totalXpGained: 0,  // will be calculated by the battle system
      timesDefeatedPlayer: 1,
      pokemonLevels: [],  // populated when we have full data
      lastBattle: Date.now(),
    };
  }
  return {
    ...existing,
    timesDefeatedPlayer: existing.timesDefeatedPlayer + 1,
    lastBattle: Date.now(),
  };
}

/**
 * Record a Pokemon catch.
 */
export function recordCatch(
  journal: GameJournal,
  record: CatchRecord,
): GameJournal {
  const updated = {
    ...journal,
    caughtPokemon: [...journal.caughtPokemon, record],
    significantMoments: [
      ...journal.significantMoments,
      `Caught ${record.nickname || record.species} at Lv.${record.level} in ${record.location}`,
    ],
  };
  saveJournal(updated);
  return updated;
}

/**
 * Get recent events for context injection (last N moments).
 */
export function getRecentEvents(journal: GameJournal, count: number = 5): string[] {
  return journal.significantMoments.slice(-count);
}

/**
 * Get trainer's progression (for Point 15 - opponent XP gain).
 */
export function getTrainerProgression(
  journal: GameJournal,
  trainerId: number,
): TrainerProgression | undefined {
  return journal.trainerProgressions[trainerId];
}
