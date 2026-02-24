import type { LLMProvider } from '../ai/llm-provider';
import type { PokemonSummary } from '../memory/pokemon-data';
import type { TrainerProgression } from '../ai/game-journal';

// Simplified XP thresholds per level for Medium Fast growth rate
// Real formula: n^3 (Medium Fast)
function xpForLevel(level: number, _growthRate: string = 'medium_fast'): number {
  // Simplified: use n^3 as the base
  return Math.floor(Math.pow(level, 3));
}

/**
 * Calculate XP gained by opponent Pokemon when they defeat the player.
 * Uses simplified Gen3 formula: (baseXP * defeatedLevel) / 5
 */
export function calculateXpGain(
  defeatedPokemonLevel: number,
  baseXpYield: number = 60,  // average base XP yield
  survivingEnemyCount: number = 1,
): number {
  return Math.floor((baseXpYield * defeatedPokemonLevel) / (5 * survivingEnemyCount));
}

/**
 * Determine if a Pokemon should level up based on accumulated XP.
 * Returns new level (may be same as current if not enough XP).
 */
export function calculateNewLevel(
  currentLevel: number,
  baseLevel: number,
  totalXp: number,
  maxLevelCap: number = 5,  // max levels above base
): number {
  const cappedLevel = baseLevel + maxLevelCap;
  let level = currentLevel;

  while (level < cappedLevel && level < 100) {
    const xpNeeded = xpForLevel(level + 1) - xpForLevel(level);
    if (totalXp >= xpNeeded) {
      level++;
    } else {
      break;
    }
  }

  return Math.min(level, cappedLevel);
}

/**
 * Update trainer progression after player loss.
 * Returns updated progression with new XP and potentially new levels.
 */
export function updateProgressionOnLoss(
  progression: TrainerProgression | undefined,
  trainerId: number,
  playerTeam: PokemonSummary[],
  trainerTeam: { species: number; level: number }[],
  isGymLeader: boolean = false,
): TrainerProgression {
  // Calculate XP from player's team
  const highestPlayerLevel = Math.max(...playerTeam.map(p => p.level), 1);
  let xpGain = calculateXpGain(highestPlayerLevel, 60, trainerTeam.length);

  // Gym leaders get halved XP
  if (isGymLeader) {
    xpGain = Math.floor(xpGain / 2);
  }

  const existing = progression || {
    trainerId,
    totalXpGained: 0,
    timesDefeatedPlayer: 0,
    pokemonLevels: trainerTeam.map(p => ({
      species: p.species,
      baseLevel: p.level,
      currentLevel: p.level,
    })),
    lastBattle: 0,
  };

  const totalXp = existing.totalXpGained + xpGain;
  const maxCap = isGymLeader ? 3 : 5;

  // Update each Pokemon's level based on accumulated XP
  const updatedLevels = existing.pokemonLevels.map(p => ({
    ...p,
    currentLevel: calculateNewLevel(p.currentLevel, p.baseLevel, totalXp, maxCap),
  }));

  return {
    trainerId,
    totalXpGained: totalXp,
    timesDefeatedPlayer: existing.timesDefeatedPlayer + 1,
    pokemonLevels: updatedLevels,
    lastBattle: Date.now(),
  };
}

/**
 * Generate a dynamic trainer team using LLM (Point 6).
 * The AI creates a team that partially counters the player's team.
 */
export async function generateDynamicTeam(
  provider: LLMProvider,
  playerTeam: PokemonSummary[],
  trainerClass: string,
  badges: number,
  vanillaTeamLevel: number,
  teamSize: number = 2,
): Promise<{ species: string; level: number; moves: string[] }[]> {
  const playerTeamStr = playerTeam
    .map(p => `${p.speciesName} (Lv.${p.level}, ${p.moves.map(m => m.name).join('/')})`)
    .join('; ');

  let counteringLevel: string;
  if (badges < 3) {
    counteringLevel = 'Do NOT counter the player\'s types. Just pick thematic Pokemon for the trainer class.';
  } else if (badges < 6) {
    counteringLevel = 'One Pokemon should have a type advantage against the player\'s lead Pokemon.';
  } else {
    counteringLevel = 'Build a team that specifically counters the player\'s team types and strategies.';
  }

  const prompt = `Generate a trainer team for a ${trainerClass}.
Player's team: ${playerTeamStr}
Badges: ${badges}/8
Base level: ${vanillaTeamLevel} (±3)
Team size: ${teamSize}

${counteringLevel}

Respond with JSON array: [{"species": "...", "level": N, "moves": ["...", "...", "...", "..."]}]
Only use Gen 1-3 Pokemon and moves. Levels must be within ±3 of ${vanillaTeamLevel}.`;

  try {
    const response = await provider.generate(prompt, {
      systemPrompt: 'You generate Pokemon trainer teams. Respond with a valid JSON array only. No markdown.',
      maxTokens: 256,
      temperature: 0.7,
      timeout: 5000,
    });

    const parsed = JSON.parse(response.replace(/```json\n?|```\n?/g, '').trim());

    if (!Array.isArray(parsed)) return getDefaultTeam(trainerClass, vanillaTeamLevel, teamSize);

    // Validate and clamp levels
    return parsed.slice(0, teamSize).map((p: { species: string; level: number; moves: string[] }) => ({
      species: p.species || 'Zigzagoon',
      level: Math.max(vanillaTeamLevel - 3, Math.min(vanillaTeamLevel + 3, p.level || vanillaTeamLevel)),
      moves: (p.moves || []).slice(0, 4),
    }));
  } catch {
    return getDefaultTeam(trainerClass, vanillaTeamLevel, teamSize);
  }
}

/**
 * Fallback default teams when LLM fails.
 */
export function getDefaultTeam(
  trainerClass: string,
  level: number,
  size: number,
): { species: string; level: number; moves: string[] }[] {
  const classTeams: Record<string, string[]> = {
    'Bug Catcher': ['Wurmple', 'Beautifly', 'Dustox', 'Nincada'],
    'Youngster': ['Zigzagoon', 'Poochyena', 'Taillow'],
    'Lass': ['Marill', 'Shroomish', 'Skitty'],
    'Hiker': ['Geodude', 'Nosepass', 'Machop'],
    'Fisherman': ['Magikarp', 'Tentacool', 'Barboach'],
    'Ace Trainer': ['Swellow', 'Breloom', 'Manectric', 'Aggron'],
  };

  const pool = classTeams[trainerClass] || ['Zigzagoon', 'Poochyena', 'Taillow'];
  return pool.slice(0, size).map(species => ({
    species,
    level,
    moves: [],
  }));
}

/**
 * Apply trainer progression to modify an enemy party.
 * Returns the level adjustments to apply.
 */
export function applyProgression(
  progression: TrainerProgression | undefined,
): { levelBoosts: Map<number, number> } {
  const levelBoosts = new Map<number, number>();

  if (!progression) return { levelBoosts };

  for (const p of progression.pokemonLevels) {
    const boost = p.currentLevel - p.baseLevel;
    if (boost > 0) {
      levelBoosts.set(p.species, boost);
    }
  }

  return { levelBoosts };
}
