import type { LLMProvider } from './llm-provider';
import type { PokemonSummary } from '../memory/pokemon-data';
import { SPECIES_NAMES } from '../memory/pokemon-data';

const STORAGE_KEY = 'pokemon-ai-personalities';

export interface PokemonPersonality {
  species: number;
  speciesName: string;
  personality: string;  // 1-2 sentence personality description
  traitTags: string[];  // e.g. ['brave', 'impulsive', 'loyal']
  generatedAt: number;
}

export interface NicknameSet {
  species: number;
  trainerClass: string;
  nickname: string;
  reasoning: string;
}

export interface CatchSuggestion {
  species: string;
  nature: string;
  gender: string;
  suggestions: { name: string; reason: string }[];
}

// ── Personality Storage ──────────────────────────────────────────────────────

function loadPersonalities(): Record<string, PokemonPersonality> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw);
  } catch { /* corrupted */ }
  return {};
}

function savePersonalities(data: Record<string, PokemonPersonality>): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
}

/**
 * Get or generate a personality for a player's Pokemon (Point 9).
 * Cached in localStorage so each Pokemon only gets one personality.
 */
export async function getOrGeneratePersonality(
  provider: LLMProvider,
  pokemon: PokemonSummary,
  captureContext?: string,
): Promise<PokemonPersonality> {
  const key = `${pokemon.species}-${pokemon.nickname || pokemon.speciesName}`;
  const cache = loadPersonalities();

  if (cache[key]) return cache[key];

  const prompt = `Generate a brief personality for a Pokemon:
Species: ${pokemon.speciesName}
Nature: ${pokemon.nature}
Level: ${pokemon.level}
Moves: ${pokemon.moves.map(m => m.name).join(', ')}
${captureContext ? `Capture context: ${captureContext}` : ''}

Respond with exactly this JSON format:
{"personality": "1-2 sentence personality description", "traits": ["trait1", "trait2", "trait3"]}`;

  try {
    const response = await provider.generate(prompt, {
      systemPrompt: 'You generate Pokemon personalities. Respond with valid JSON only. No markdown, no code blocks.',
      maxTokens: 128,
      temperature: 0.9,
      timeout: 5000,
    });

    const parsed = JSON.parse(response.replace(/```json\n?|```\n?/g, '').trim());
    const personality: PokemonPersonality = {
      species: pokemon.species,
      speciesName: pokemon.speciesName,
      personality: parsed.personality || `A ${pokemon.nature.toLowerCase()} ${pokemon.speciesName}.`,
      traitTags: parsed.traits || [pokemon.nature.toLowerCase()],
      generatedAt: Date.now(),
    };

    cache[key] = personality;
    savePersonalities(cache);
    return personality;
  } catch {
    // Fallback: derive from nature
    const fallback: PokemonPersonality = {
      species: pokemon.species,
      speciesName: pokemon.speciesName,
      personality: `A ${pokemon.nature.toLowerCase()} ${pokemon.speciesName} that battles with determination.`,
      traitTags: [pokemon.nature.toLowerCase()],
      generatedAt: Date.now(),
    };
    cache[key] = fallback;
    savePersonalities(cache);
    return fallback;
  }
}

/**
 * Generate a nickname for an enemy trainer's Pokemon (Point 5).
 */
export async function generateEnemyNickname(
  provider: LLMProvider,
  species: number,
  trainerClass: string,
  trainerName: string,
  moves: string[],
): Promise<NicknameSet> {
  const speciesName = SPECIES_NAMES[species] || 'Pokemon';

  const prompt = `A ${trainerClass} named ${trainerName} has a ${speciesName} that knows: ${moves.join(', ')}.
What nickname would this trainer give their ${speciesName}?

Respond with JSON: {"nickname": "Max10Chars", "reason": "brief reason"}`;

  try {
    const response = await provider.generate(prompt, {
      systemPrompt: 'Generate Pokemon nicknames. Max 10 characters. Respond with JSON only.',
      maxTokens: 64,
      temperature: 0.9,
      timeout: 3000,
    });

    const parsed = JSON.parse(response.replace(/```json\n?|```\n?/g, '').trim());
    const nickname = (parsed.nickname || speciesName).slice(0, 10);

    return {
      species,
      trainerClass,
      nickname,
      reasoning: parsed.reason || '',
    };
  } catch {
    // Fallback: use species name
    return {
      species,
      trainerClass,
      nickname: speciesName.slice(0, 10),
      reasoning: 'fallback',
    };
  }
}

/**
 * Generate catch nickname suggestions (Point 10).
 */
export async function generateCatchSuggestions(
  provider: LLMProvider,
  species: number,
  nature: string,
  gender: 'male' | 'female' | 'unknown',
  battleContext?: string,
): Promise<CatchSuggestion> {
  const speciesName = SPECIES_NAMES[species] || 'Pokemon';

  const prompt = `The player just caught a ${gender} ${speciesName} with a ${nature} nature.
${battleContext ? `Battle context: ${battleContext}` : ''}

Suggest 3 nicknames (max 10 characters each) with brief reasons.
Respond with JSON: {"suggestions": [{"name": "...", "reason": "..."}]}`;

  try {
    const response = await provider.generate(prompt, {
      systemPrompt: 'Generate creative Pokemon nickname suggestions. Respond with JSON only.',
      maxTokens: 128,
      temperature: 1.0,
      timeout: 5000,
    });

    const parsed = JSON.parse(response.replace(/```json\n?|```\n?/g, '').trim());
    return {
      species: speciesName,
      nature,
      gender,
      suggestions: (parsed.suggestions || []).map((s: { name: string; reason: string }) => ({
        name: (s.name || 'Buddy').slice(0, 10),
        reason: s.reason || '',
      })),
    };
  } catch {
    return {
      species: speciesName,
      nature,
      gender,
      suggestions: [
        { name: speciesName.slice(0, 10), reason: 'Classic choice' },
        { name: nature.slice(0, 10), reason: 'Named after its nature' },
        { name: 'Buddy', reason: 'A friendly name' },
      ],
    };
  }
}
