import type { LLMProvider } from './llm-provider';
import { SPECIES_NAMES } from '../memory/pokemon-data';

const POKEDEX_STORAGE_KEY = 'pokemon-ai-pokedex';

export interface PokedexEntry {
  species: number;
  speciesName: string;
  entry: string;  // 2-3 sentence personalized entry
  catchLevel: number;
  location: string;
  catchTier: 'mundane' | 'challenging' | 'epic';
  timestamp: number;
}

export interface CatchContext {
  species: number;
  level: number;
  nature: string;
  gender: string;
  location: string;
  turnsInBattle: number;
  ballsThrown: number;
  ballType: string;
  movesUsed: string[];
  playerTeamSpecies: string[];
  badges: number;
  wasFirstCatch: boolean;
}

function loadPokedex(): PokedexEntry[] {
  try {
    const raw = localStorage.getItem(POKEDEX_STORAGE_KEY);
    if (raw) return JSON.parse(raw);
  } catch { /* corrupted */ }
  return [];
}

function savePokedex(entries: PokedexEntry[]): void {
  localStorage.setItem(POKEDEX_STORAGE_KEY, JSON.stringify(entries));
}

/**
 * Determine the catch tier based on battle circumstances.
 */
export function determineCatchTier(ctx: CatchContext): 'mundane' | 'challenging' | 'epic' {
  if (ctx.turnsInBattle >= 8 || ctx.ballsThrown >= 5) return 'epic';
  if (ctx.turnsInBattle >= 4 || ctx.ballsThrown >= 3) return 'challenging';
  return 'mundane';
}

/**
 * Generate a personalized Pokedex entry (Point 17).
 */
export async function generatePokedexEntry(
  provider: LLMProvider,
  ctx: CatchContext,
): Promise<PokedexEntry> {
  const speciesName = SPECIES_NAMES[ctx.species] || `Pokemon #${ctx.species}`;
  const tier = determineCatchTier(ctx);

  const toneGuide = {
    mundane: 'Brief, matter-of-fact. Like a quick field note.',
    challenging: 'Dramatic, action-focused. Reference specific battle moments.',
    epic: 'Epic tone. This was a hard-won victory. Make it memorable.',
  }[tier];

  const prompt = `Write a personalized Pokedex entry for a ${speciesName} the player just caught.

Details:
- Caught at Lv.${ctx.level} with a ${ctx.nature} nature (${ctx.gender})
- Location: ${ctx.location}
- Battle lasted ${ctx.turnsInBattle} turns, ${ctx.ballsThrown} balls thrown (${ctx.ballType})
- Moves used against it: ${ctx.movesUsed.join(', ') || 'none'}
- Player's team: ${ctx.playerTeamSpecies.join(', ')}
- Badges: ${ctx.badges}/8
${ctx.wasFirstCatch ? '- This is the player\'s FIRST catch!' : ''}

Tone: ${toneGuide}
Write 2-3 sentences, like a personal journal entry. Reference HOW it was caught specifically.
No quotes. No prefix.`;

  try {
    const response = await provider.generate(prompt, {
      systemPrompt: 'Write personal, narrative Pokedex entries. Like a trainer\'s journal. 2-3 sentences max.',
      maxTokens: 128,
      temperature: 0.9,
      timeout: 5000,
    });

    const entry: PokedexEntry = {
      species: ctx.species,
      speciesName,
      entry: response.trim().replace(/^["']|["']$/g, ''),
      catchLevel: ctx.level,
      location: ctx.location,
      catchTier: tier,
      timestamp: Date.now(),
    };

    // Save to pokedex
    const pokedex = loadPokedex();
    pokedex.push(entry);
    savePokedex(pokedex);

    return entry;
  } catch {
    const fallback: PokedexEntry = {
      species: ctx.species,
      speciesName,
      entry: `Caught a Lv.${ctx.level} ${speciesName} in ${ctx.location}. A ${ctx.nature.toLowerCase()} addition to the team.`,
      catchLevel: ctx.level,
      location: ctx.location,
      catchTier: tier,
      timestamp: Date.now(),
    };
    const pokedex = loadPokedex();
    pokedex.push(fallback);
    savePokedex(pokedex);
    return fallback;
  }
}

/**
 * Get all Pokedex entries for a species.
 */
export function getEntriesForSpecies(species: number): PokedexEntry[] {
  return loadPokedex().filter(e => e.species === species);
}

/**
 * Get total unique species caught.
 */
export function getUniqueSpeciesCount(): number {
  const entries = loadPokedex();
  return new Set(entries.map(e => e.species)).size;
}
