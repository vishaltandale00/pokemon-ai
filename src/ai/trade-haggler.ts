import type { LLMProvider } from './llm-provider';
import type { PokemonSummary } from '../memory/pokemon-data';

const TRADE_NPC_STORAGE_KEY = 'pokemon-ai-trade-npcs';

export type TradeDecision = 'accept' | 'reject' | 'counter';

export interface TradeResult {
  decision: TradeDecision;
  dialogue: string;
  counterSuggestion?: string;
}

export interface TradeNPCPersonality {
  npcId: string;
  personality: string;  // e.g. 'collector', 'casual', 'stubborn'
  preferences: string;
  generatedAt: number;
}

function loadTradeNPCs(): Record<string, TradeNPCPersonality> {
  try {
    const raw = localStorage.getItem(TRADE_NPC_STORAGE_KEY);
    if (raw) return JSON.parse(raw);
  } catch { /* corrupted */ }
  return {};
}

function saveTradeNPCs(data: Record<string, TradeNPCPersonality>): void {
  localStorage.setItem(TRADE_NPC_STORAGE_KEY, JSON.stringify(data));
}

/**
 * Evaluate a trade offer from the player (Point 16).
 * The NPC considers the offered Pokemon's level, nature, moves, nickname
 * and decides to accept, reject, or counter.
 */
export async function evaluateTradeOffer(
  provider: LLMProvider,
  npcId: string,
  offeredPokemon: PokemonSummary,
  requestedSpecies: string,
  npcPokemonLevel: number,
): Promise<TradeResult> {
  // Get or generate NPC personality
  const npcs = loadTradeNPCs();
  if (!npcs[npcId]) {
    npcs[npcId] = {
      npcId,
      personality: ['collector', 'casual', 'stubborn'][Math.floor(Math.random() * 3)],
      preferences: 'standard',
      generatedAt: Date.now(),
    };
    saveTradeNPCs(npcs);
  }
  const npc = npcs[npcId];

  const prompt = `You are an NPC trader in a Pokemon game. Your personality: ${npc.personality}.
You want a ${requestedSpecies}. Your Pokemon is Lv.${npcPokemonLevel}.

The player offers: ${offeredPokemon.speciesName} (Lv.${offeredPokemon.level}, ${offeredPokemon.nature} nature)
Moves: ${offeredPokemon.moves.map(m => m.name).join(', ')}
${offeredPokemon.nickname ? `Nicknamed: "${offeredPokemon.nickname}"` : 'No nickname'}

Decide: accept, reject, or counter (ask for something specific).
Respond with JSON: {"decision": "accept|reject|counter", "dialogue": "what you say (max 70 chars)", "counterSuggestion": "optional"}`;

  try {
    const response = await provider.generate(prompt, {
      systemPrompt: 'You are a Pokemon NPC trader. Respond with JSON only. Be in character.',
      maxTokens: 128,
      temperature: 0.8,
      timeout: 5000,
    });

    const parsed = JSON.parse(response.replace(/```json\n?|```\n?/g, '').trim());
    const decision = ['accept', 'reject', 'counter'].includes(parsed.decision)
      ? parsed.decision as TradeDecision
      : 'accept';  // default to accept for the exact requested species

    return {
      decision,
      dialogue: (parsed.dialogue || 'Deal!').slice(0, 70),
      counterSuggestion: parsed.counterSuggestion,
    };
  } catch {
    // Fallback: accept if species matches
    return {
      decision: 'accept',
      dialogue: `Your ${offeredPokemon.speciesName} looks good. Deal!`,
    };
  }
}
