// @vitest-environment node
declare const process: { env: Record<string, string | undefined> };

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { ClaudeProvider } from '../ai/llm-provider';
import {
  buildNPCDialoguePrompt,
  buildDialogueSystemPrompt,
  buildBattleAIPrompt,
  buildBattleAISystemPrompt,
} from '../ai/context-builder';
import type { DialogueContext, BattleContext } from '../ai/context-builder';
import { encodeGen3Text, decodeGen3Text } from '../memory/gen3-text';
import { getOrGeneratePersonality } from '../ai/pokemon-personality';
import { generateWildEncounterFlavor } from '../ai/wild-encounter';
import { generatePokedexEntry } from '../ai/pokedex-writer';
import type { CatchContext } from '../ai/pokedex-writer';
import { evaluateTradeOffer } from '../ai/trade-haggler';
import type { PokemonSummary, BattlePokemonSummary } from '../memory/pokemon-data';

// ── localStorage stub ────────────────────────────────────────────────────────
// Several modules (pokemon-personality, pokedex-writer, trade-haggler, game-journal)
// persist data via localStorage which doesn't exist in a Node environment.
const storage = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
  clear: () => storage.clear(),
});

// ── Claude API availability check ────────────────────────────────────────────

const API_KEY = process.env.VITE_ANTHROPIC_API_KEY ?? '';
let apiAvailable = false;

beforeAll(async () => {
  if (!API_KEY) {
    console.warn(
      '\n⚠  No VITE_ANTHROPIC_API_KEY env var — skipping integration tests.\n' +
        '   Set the env var to run these tests.\n',
    );
    return;
  }
  const provider = new ClaudeProvider({ apiKey: API_KEY });
  apiAvailable = await provider.isAvailable();
  if (!apiAvailable) {
    console.warn('\n⚠  Claude API key invalid or unreachable — skipping integration tests.\n');
  }
});

// ── Helpers ──────────────────────────────────────────────────────────────────

function makePartyMember(overrides: Partial<PokemonSummary> = {}): PokemonSummary {
  return {
    species: 6,
    speciesName: 'Torchic',
    nickname: 'Blaze',
    level: 15,
    hp: 40,
    maxHp: 40,
    moves: [
      { id: 52, name: 'Ember', pp: 25 },
      { id: 10, name: 'Scratch', pp: 35 },
      { id: 45, name: 'Growl', pp: 40 },
      { id: 116, name: 'Focus Energy', pp: 30 },
    ],
    nature: 'Adamant',
    isEgg: false,
    statusCondition: 0,
    ...overrides,
  };
}

function makeBattlePokemon(overrides: Partial<BattlePokemonSummary> = {}): BattlePokemonSummary {
  return {
    ...makePartyMember(),
    attack: 35,
    defense: 25,
    speed: 30,
    spAttack: 40,
    spDefense: 30,
    statStages: {
      attack: 0,
      defense: 0,
      speed: 0,
      spAttack: 0,
      spDefense: 0,
      accuracy: 0,
      evasion: 0,
    },
    ...overrides,
  };
}

// ── Integration tests ────────────────────────────────────────────────────────

describe('Pokemon AI — Claude integration', () => {
  let provider: ClaudeProvider;

  beforeAll(() => {
    if (!API_KEY) return;
    provider = new ClaudeProvider({ apiKey: API_KEY });
  });

  // ── 1. Full NPC dialogue flow ──────────────────────────────────────────

  describe('NPC dialogue flow', () => {
    it('generates dialogue, encodes to Gen3, and decodes back', async () => {
        if (!apiAvailable) {
          console.log('Claude API not available - skipping');
          return;
        }
        // Build dialogue context
        const ctx: DialogueContext = {
          playerName: 'ASH',
          badges: 3,
          mapGroup: 1,
          mapNumber: 5,
          originalText: 'I love Pokemon!',
          party: [
            makePartyMember(),
            makePartyMember({
              species: 25,
              speciesName: 'Ralts',
              nickname: 'Luna',
              level: 12,
              nature: 'Timid',
            }),
          ],
          recentEvents: ['Defeated Brawly at Dewford Gym', 'Caught a Ralts on Route 102'],
        };

        const prompt = buildNPCDialoguePrompt(ctx);
        const systemPrompt = buildDialogueSystemPrompt();

        expect(prompt).toContain('ASH');
        expect(prompt).toContain('Blaze');

        // Call real LLM
        // Qwen3 4B uses internal thinking tokens that can take 30-90s for complex prompts
        const response = await provider.generate(prompt, {
          systemPrompt,
          maxTokens: 128,
          temperature: 0.8,
          timeout: 15_000,
        });

        expect(response).toBeTruthy();
        expect(typeof response).toBe('string');
        expect(response.trim().length).toBeGreaterThan(0);

        // Encode to Gen3 text bytes
        const encoded = encodeGen3Text(response.trim(), 200);
        expect(encoded).toBeInstanceOf(Uint8Array);
        expect(encoded.length).toBeGreaterThan(0);

        // Decode back and verify round-trip preserves meaning
        const decoded = decodeGen3Text(encoded);
        expect(decoded.length).toBeGreaterThan(0);
        // Gen3 encoding is lossy for non-ASCII, but basic latin should survive
        // We just verify that we get a non-empty string back
        expect(typeof decoded).toBe('string');
      },
      130_000,
    );
  });

  // ── 2. Battle AI flow ─────────────────────────────────────────────────

  describe('Battle AI flow', () => {
    it('returns a valid move index (0-3)', async () => {
        if (!apiAvailable) {
          console.log('Claude API not available - skipping');
          return;
        }
        const playerPokemon = makeBattlePokemon({
          species: 25,
          speciesName: 'Ralts',
          nickname: 'Luna',
          level: 14,
          hp: 30,
          maxHp: 35,
        });

        const opponentPokemon = makeBattlePokemon({
          species: 41,
          speciesName: 'Poochyena',
          nickname: '',
          level: 13,
          hp: 32,
          maxHp: 32,
          moves: [
            { id: 33, name: 'Tackle', pp: 35 },
            { id: 44, name: 'Bite', pp: 25 },
            { id: 46, name: 'Roar', pp: 20 },
            { id: 28, name: 'Sand Attack', pp: 15 },
          ],
        });

        const ctx: BattleContext = {
          playerPokemon,
          opponentPokemon,
          trainerClass: 'Youngster',
          trainerName: 'Joey',
          turnHistory: ['Turn 1: Poochyena used Tackle. Ralts used Confusion.'],
          playerTeam: [makePartyMember()],
        };

        const prompt = buildBattleAIPrompt(ctx);
        const systemPrompt = buildBattleAISystemPrompt('Youngster');

        // Qwen3 4B uses internal thinking tokens that can take 30-90s for complex prompts
        const response = await provider.generate(prompt, {
          systemPrompt,
          maxTokens: 16,
          temperature: 0.3,
          timeout: 15_000,
        });

        // The response should contain a digit 0-3
        const match = response.trim().match(/[0-3]/);
        expect(match).not.toBeNull();

        const moveIdx = parseInt(match![0], 10);
        expect(moveIdx).toBeGreaterThanOrEqual(0);
        expect(moveIdx).toBeLessThanOrEqual(3);
      },
      130_000,
    );
  });

  // ── 3. Pokemon personality generation ─────────────────────────────────

  describe('Pokemon personality generation', () => {
    it('generates a personality with traits', async () => {
        if (!apiAvailable) {
          console.log('Claude API not available - skipping');
          return;
        }
        // Clear cached personalities so we force a fresh generation
        storage.clear();

        const pokemon = makePartyMember({
          species: 255,
          speciesName: 'Torchic',
          nickname: 'Blaze',
          level: 10,
          nature: 'Brave',
          moves: [
            { id: 52, name: 'Ember', pp: 25 },
            { id: 10, name: 'Scratch', pp: 35 },
          ],
        });

        const personality = await getOrGeneratePersonality(
          provider,
          pokemon,
          'Received as starter from Professor Birch',
        );

        expect(personality).toBeDefined();
        expect(personality.speciesName).toBe('Torchic');
        expect(personality.species).toBe(255);
        expect(typeof personality.personality).toBe('string');
        expect(personality.personality.length).toBeGreaterThan(0);
        expect(Array.isArray(personality.traitTags)).toBe(true);
        expect(personality.traitTags.length).toBeGreaterThan(0);
        expect(personality.generatedAt).toBeGreaterThan(0);
      },
      30_000,
    );
  });

  // ── 4. Wild encounter flavor ──────────────────────────────────────────

  describe('Wild encounter flavor', () => {
    it('returns a short flavor string under 80 chars', async () => {
        if (!apiAvailable) {
          console.log('Claude API not available - skipping');
          return;
        }
        const flavor = await generateWildEncounterFlavor(
          provider,
          // species: Zigzagoon (263 in National Dex, maps to index in SPECIES_NAMES)
          277,
          5, // level
          2, // natureIndex = Brave
        );

        expect(flavor).toBeTruthy();
        expect(typeof flavor).toBe('string');
        expect(flavor.trim().length).toBeGreaterThan(0);
        // The function truncates to max 70 chars + "...", so under 80 is safe
        expect(flavor.length).toBeLessThanOrEqual(80);
      },
      30_000,
    );
  });

  // ── 5. Pokedex entry generation ───────────────────────────────────────

  describe('Pokedex entry generation', () => {
    it('generates a non-empty pokedex entry', async () => {
        if (!apiAvailable) {
          console.log('Claude API not available - skipping');
          return;
        }
        storage.clear();

        const catchCtx: CatchContext = {
          species: 280, // Ralts in SPECIES_NAMES
          level: 6,
          nature: 'Timid',
          gender: 'female',
          location: 'Route 102',
          turnsInBattle: 3,
          ballsThrown: 2,
          ballType: 'Poke Ball',
          movesUsed: ['Tackle', 'Growl'],
          playerTeamSpecies: ['Torchic', 'Zigzagoon'],
          badges: 1,
          wasFirstCatch: false,
        };

        const entry = await generatePokedexEntry(provider, catchCtx);

        expect(entry).toBeDefined();
        expect(typeof entry.entry).toBe('string');
        expect(entry.entry.trim().length).toBeGreaterThan(0);
        expect(entry.species).toBe(280);
        expect(entry.catchLevel).toBe(6);
        expect(entry.location).toBe('Route 102');
        expect(['mundane', 'challenging', 'epic']).toContain(entry.catchTier);
        expect(entry.timestamp).toBeGreaterThan(0);
      },
      30_000,
    );
  });

  // ── 6. Trade evaluation ───────────────────────────────────────────────

  describe('Trade evaluation', () => {
    it('returns a valid trade decision', async () => {
        if (!apiAvailable) {
          console.log('Claude API not available - skipping');
          return;
        }
        storage.clear();

        const offeredPokemon = makePartyMember({
          species: 280,
          speciesName: 'Ralts',
          nickname: 'Luna',
          level: 14,
          nature: 'Modest',
          moves: [
            { id: 93, name: 'Confusion', pp: 25 },
            { id: 45, name: 'Growl', pp: 40 },
            { id: 100, name: 'Teleport', pp: 20 },
            { id: 204, name: 'Double Team', pp: 15 },
          ],
        });

        const result = await evaluateTradeOffer(
          provider,
          'npc-trader-01',
          offeredPokemon,
          'Ralts', // requested species
          15,      // NPC's pokemon level
        );

        expect(result).toBeDefined();
        expect(['accept', 'reject', 'counter']).toContain(result.decision);
        expect(typeof result.dialogue).toBe('string');
        expect(result.dialogue.length).toBeGreaterThan(0);
        expect(result.dialogue.length).toBeLessThanOrEqual(70);
      },
      30_000,
    );
  });
});
