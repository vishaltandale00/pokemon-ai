import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { LLMProvider } from './llm-provider';
import type { PokemonSummary } from '../memory/pokemon-data';
import {
  getOrGeneratePersonality,
  generateEnemyNickname,
  generateCatchSuggestions,
} from './pokemon-personality';

// ── Helpers ──────────────────────────────────────────────────────────────────

function makeMockProvider(response?: string): LLMProvider {
  return {
    name: 'mock',
    generate: response !== undefined
      ? vi.fn<LLMProvider['generate']>().mockResolvedValue(response)
      : vi.fn<LLMProvider['generate']>().mockRejectedValue(new Error('LLM unavailable')),
    isAvailable: vi.fn<LLMProvider['isAvailable']>().mockResolvedValue(true),
  };
}

function makePokemon(overrides?: Partial<PokemonSummary>): PokemonSummary {
  return {
    species: 6,
    speciesName: 'Charizard',
    nickname: '',
    level: 50,
    hp: 150,
    maxHp: 150,
    moves: [
      { id: 53, name: 'Flamethrower', pp: 15 },
      { id: 19, name: 'Fly', pp: 15 },
      { id: 163, name: 'Slash', pp: 20 },
      { id: 82, name: 'Dragon Rage', pp: 10 },
    ],
    nature: 'Adamant',
    isEgg: false,
    statusCondition: 0,
    ...overrides,
  };
}

// ── localStorage mock ────────────────────────────────────────────────────────

const STORAGE_KEY = 'pokemon-ai-personalities';
let storage: Record<string, string>;

beforeEach(() => {
  storage = {};
  vi.stubGlobal('localStorage', {
    getItem: vi.fn((key: string) => storage[key] ?? null),
    setItem: vi.fn((key: string, value: string) => { storage[key] = value; }),
    removeItem: vi.fn((key: string) => { delete storage[key]; }),
    clear: vi.fn(() => { storage = {}; }),
    get length() { return Object.keys(storage).length; },
    key: vi.fn((i: number) => Object.keys(storage)[i] ?? null),
  });
});

// ── getOrGeneratePersonality ─────────────────────────────────────────────────

describe('getOrGeneratePersonality', () => {
  it('returns cached personality if exists', async () => {
    const cached = {
      species: 6,
      speciesName: 'Charizard',
      personality: 'A fiery soul',
      traitTags: ['brave', 'fierce'],
      generatedAt: 1000,
    };
    storage[STORAGE_KEY] = JSON.stringify({ '6-Charizard': cached });

    const provider = makeMockProvider(); // will reject, but should never be called
    const result = await getOrGeneratePersonality(provider, makePokemon());

    expect(result).toEqual(cached);
    expect(provider.generate).not.toHaveBeenCalled();
  });

  it('calls LLM and caches result on cache miss', async () => {
    const llmResponse = JSON.stringify({
      personality: 'Loves to soar above clouds and breathe fire at sunsets.',
      traits: ['adventurous', 'fiery', 'proud'],
    });
    const provider = makeMockProvider(llmResponse);
    const pokemon = makePokemon();

    const result = await getOrGeneratePersonality(provider, pokemon);

    expect(provider.generate).toHaveBeenCalledOnce();
    expect(result.personality).toBe('Loves to soar above clouds and breathe fire at sunsets.');
    expect(result.traitTags).toEqual(['adventurous', 'fiery', 'proud']);
    expect(result.species).toBe(6);
    expect(result.speciesName).toBe('Charizard');
    expect(result.generatedAt).toBeGreaterThan(0);

    // Verify it was persisted to localStorage
    const stored = JSON.parse(storage[STORAGE_KEY]);
    expect(stored['6-Charizard']).toBeDefined();
    expect(stored['6-Charizard'].personality).toBe(result.personality);
  });

  it('falls back to nature-based personality on LLM failure', async () => {
    const provider = makeMockProvider(); // rejects
    const pokemon = makePokemon({ nature: 'Jolly' });

    const result = await getOrGeneratePersonality(provider, pokemon);

    expect(result.personality).toBe('A jolly Charizard that battles with determination.');
    expect(result.traitTags).toEqual(['jolly']);
    expect(result.species).toBe(6);

    // Fallback should still be cached
    const stored = JSON.parse(storage[STORAGE_KEY]);
    expect(stored['6-Charizard']).toBeDefined();
  });

  it('cache is keyed by species + nickname', async () => {
    const llmResponse = JSON.stringify({
      personality: 'Unique personality for Blaze.',
      traits: ['unique'],
    });
    const provider = makeMockProvider(llmResponse);

    // First call with nickname "Blaze"
    const pokemon1 = makePokemon({ nickname: 'Blaze' });
    await getOrGeneratePersonality(provider, pokemon1);

    // Second call with no nickname (defaults to speciesName)
    const pokemon2 = makePokemon({ nickname: '' });
    await getOrGeneratePersonality(provider, pokemon2);

    // Should have called generate twice — different cache keys
    expect(provider.generate).toHaveBeenCalledTimes(2);

    const stored = JSON.parse(storage[STORAGE_KEY]);
    expect(stored['6-Blaze']).toBeDefined();
    expect(stored['6-Charizard']).toBeDefined();
  });
});

// ── generateEnemyNickname ────────────────────────────────────────────────────

describe('generateEnemyNickname', () => {
  it('returns parsed nickname from LLM', async () => {
    const llmResponse = JSON.stringify({ nickname: 'Scorcher', reason: 'It burns everything' });
    const provider = makeMockProvider(llmResponse);

    const result = await generateEnemyNickname(
      provider, 6, 'Ace Trainer', 'Red', ['Flamethrower', 'Fly'],
    );

    expect(result.nickname).toBe('Scorcher');
    expect(result.reasoning).toBe('It burns everything');
    expect(result.species).toBe(6);
    expect(result.trainerClass).toBe('Ace Trainer');
  });

  it('falls back to species name on LLM error', async () => {
    const provider = makeMockProvider(); // rejects

    const result = await generateEnemyNickname(
      provider, 6, 'Youngster', 'Joey', ['Tackle'],
    );

    expect(result.nickname).toBe('Charizard');
    expect(result.reasoning).toBe('fallback');
  });

  it('truncates nickname to 10 characters', async () => {
    const llmResponse = JSON.stringify({ nickname: 'SuperMegaFlameBreather', reason: 'too long' });
    const provider = makeMockProvider(llmResponse);

    const result = await generateEnemyNickname(
      provider, 6, 'Ace Trainer', 'Red', ['Flamethrower'],
    );

    expect(result.nickname.length).toBeLessThanOrEqual(10);
    expect(result.nickname).toBe('SuperMegaF');
  });
});

// ── generateCatchSuggestions ─────────────────────────────────────────────────

describe('generateCatchSuggestions', () => {
  it('returns suggestions from LLM', async () => {
    const llmResponse = JSON.stringify({
      suggestions: [
        { name: 'Blaze', reason: 'Fiery spirit' },
        { name: 'Rex', reason: 'King of fire' },
        { name: 'Smaug', reason: 'Famous dragon' },
      ],
    });
    const provider = makeMockProvider(llmResponse);

    const result = await generateCatchSuggestions(provider, 6, 'Adamant', 'male');

    expect(result.suggestions).toHaveLength(3);
    expect(result.suggestions[0]).toEqual({ name: 'Blaze', reason: 'Fiery spirit' });
    expect(result.suggestions[1]).toEqual({ name: 'Rex', reason: 'King of fire' });
    expect(result.suggestions[2]).toEqual({ name: 'Smaug', reason: 'Famous dragon' });
    expect(result.species).toBe('Charizard');
    expect(result.nature).toBe('Adamant');
    expect(result.gender).toBe('male');
  });

  it('falls back with 3 default suggestions on LLM error', async () => {
    const provider = makeMockProvider(); // rejects

    const result = await generateCatchSuggestions(provider, 6, 'Brave', 'female');

    expect(result.suggestions).toHaveLength(3);
    expect(result.suggestions[0]).toEqual({ name: 'Charizard', reason: 'Classic choice' });
    expect(result.suggestions[1]).toEqual({ name: 'Brave', reason: 'Named after its nature' });
    expect(result.suggestions[2]).toEqual({ name: 'Buddy', reason: 'A friendly name' });
    expect(result.species).toBe('Charizard');
    expect(result.gender).toBe('female');
  });
});
