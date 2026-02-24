import type { LLMProvider } from './llm-provider';
import { SPECIES_NAMES, NATURE_NAMES } from '../memory/pokemon-data';

/**
 * Generate a one-liner personality text for a wild Pokemon encounter (Point 11).
 * Shown before the battle intro: "A wild Poochyena appeared... it looks territorial."
 */
export async function generateWildEncounterFlavor(
  provider: LLMProvider,
  species: number,
  level: number,
  natureIndex: number,
): Promise<string> {
  const speciesName = SPECIES_NAMES[species] || 'Pokemon';
  const nature = NATURE_NAMES[natureIndex] || 'Unknown';

  const prompt = `Write a brief one-liner describing how a wild ${speciesName} (Lv.${level}, ${nature} nature) appears to the player.
Examples:
- "A Poochyena leapt from the tall grass — it looks territorial and defensive."
- "A wild Ralts appeared... it seems drawn to your presence, not fleeing."
- "The Zigzagoon skitters across the path, curious but ready to bolt."

Write one line only. Max 60 characters. Reference the Pokemon's nature in how it acts.`;

  try {
    const response = await provider.generate(prompt, {
      systemPrompt: 'Write brief wild Pokemon encounter descriptions. One line. Max 60 chars. No quotes.',
      maxTokens: 48,
      temperature: 0.9,
      timeout: 3000,
    });

    let text = response.trim().replace(/^["']|["']$/g, '');
    if (text.length > 70) text = text.slice(0, 67) + '...';
    return text;
  } catch {
    // Nature-based fallback
    const flavors: Record<string, string> = {
      'Brave': `The wild ${speciesName} stands its ground fearlessly.`,
      'Timid': `A wild ${speciesName} peeks out nervously...`,
      'Jolly': `A wild ${speciesName} bounces into view!`,
      'Adamant': `The wild ${speciesName} glares at you defiantly.`,
      'Modest': `A wild ${speciesName} watches you quietly.`,
      'Bold': `A wild ${speciesName} blocks your path!`,
      'Calm': `A wild ${speciesName} regards you calmly.`,
    };
    return flavors[nature] || `A wild ${speciesName} appeared!`;
  }
}
