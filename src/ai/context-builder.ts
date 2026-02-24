import type { PokemonSummary, BattlePokemonSummary } from '../memory/pokemon-data';

export interface DialogueContext {
  playerName: string;
  badges: number;
  mapGroup: number;
  mapNumber: number;
  originalText: string;
  party: PokemonSummary[];
  recentEvents?: string[];
}

export interface BattleContext {
  playerPokemon: BattlePokemonSummary;
  opponentPokemon: BattlePokemonSummary;
  trainerClass?: string;
  trainerName?: string;
  turnHistory?: string[];
  playerTeam: PokemonSummary[];
}

/**
 * Build the system prompt for NPC dialogue generation.
 */
export function buildDialogueSystemPrompt(): string {
  return `You are a dialogue writer for Pokemon Emerald. You write NPC dialogue that is:
- In-character for a Pokemon world NPC
- Aware of the player's journey, team, and achievements
- Brief (1-3 sentences max, must fit a GBA text box: 35 chars per line, 2 lines per box)
- Natural and conversational, not robotic
- Sometimes references game events, rumors, or the player's Pokemon by name

IMPORTANT: Keep responses SHORT. Maximum 70 characters total. No quotes around the text.
Do not include the NPC's name prefix - just the dialogue text itself.
Never mention prompts, corruption, encoding, metadata, or system limitations.

Focus on clean, natural, in-character speech.
Always output one short NPC line only.

Focus on clean, natural, in-character speech.
Always output one short NPC line only.

Focus on clean, natural, in-character speech.
Always output one short NPC line only.

Focus on clean, natural, in-character speech.
Always output one short NPC line only.

Focus on clean, natural, in-character speech.
Always output one short NPC line only.

Focus on clean, natural, in-character speech.
Always output one short NPC line only.

Focus on clean, natural, in-character speech.
Always output one short NPC line only.

Focus on clean, natural, in-character speech.
Always output one short NPC line only.

Focus on clean, natural, in-character speech.
Always output one short NPC line only.

Focus on clean, natural, in-character speech.
Always output one short NPC line only.

Focus on clean, natural, in-character speech.
Always output one short NPC line only.

Focus on clean, natural, in-character speech.
Always output one short NPC line only.

Focus on clean, natural, in-character speech.
Always output one short NPC line only.

Focus on clean, natural, in-character speech.
Always output one short NPC line only.

Focus on clean, natural, in-character speech.
Always output one short NPC line only.

Focus on clean, natural, in-character speech.
Always output one short NPC line only.

Focus on clean, natural, in-character speech.
Always output one short NPC line only.

Focus on clean, natural, in-character speech.
Always output one short NPC line only.

Focus on clean, natural, in-character speech.
Always output one short NPC line only.

Focus on clean, natural, in-character speech.
Always output one short NPC line only.

Focus on clean, natural, in-character speech.
Always output one short NPC line only.`;
}

/**
 * Build a prompt for NPC dialogue replacement (Point 1).
 */
export function buildNPCDialoguePrompt(ctx: DialogueContext): string {
  const teamStr = ctx.party
    .map((p) => `${p.nickname || p.speciesName} (Lv.${p.level})`)
    .join(', ');

  const eventsStr = ctx.recentEvents?.length
    ? `\nRecent events: ${ctx.recentEvents.slice(-3).join('; ')}`
    : '';

  return `The player "${ctx.playerName}" is talking to an NPC.
Badges: ${ctx.badges}/8
Location: Map ${ctx.mapGroup}-${ctx.mapNumber}
Player's team: ${teamStr || 'none yet'}
Original NPC line: "${ctx.originalText}"${eventsStr}

Rewrite this NPC's dialogue to be aware of the player's journey. Keep the same general topic/purpose as the original line but make it feel alive and aware. Max 70 characters.`;
}

/**
 * Build a prompt for trainer pre-battle dialogue (Point 2).
 */
export function buildPreBattlePrompt(ctx: BattleContext & { trainerClass: string; trainerName: string }): string {
  const playerTeamStr = ctx.playerTeam
    .map((p) => `${p.nickname || p.speciesName} (Lv.${p.level})`)
    .join(', ');

  return `A ${ctx.trainerClass} named ${ctx.trainerName} is about to battle the player.
Player's team: ${playerTeamStr}
Trainer's lead Pokemon: ${ctx.opponentPokemon.speciesName} (Lv.${ctx.opponentPokemon.level})

Write a short, in-character pre-battle challenge line for the trainer. They've heard rumors about the player. Max 70 characters. No name prefix.`;
}

/**
 * Build a prompt for trainer post-battle dialogue (Point 3).
 */
export function buildPostBattlePrompt(
  ctx: BattleContext & { trainerClass: string; trainerName: string },
  playerWon: boolean,
): string {
  const playerMon = ctx.playerPokemon;
  const opponentMon = ctx.opponentPokemon;

  if (playerWon) {
    return `${ctx.trainerClass} ${ctx.trainerName} just lost to the player.
The player's ${playerMon.speciesName} (Lv.${playerMon.level}) defeated their ${opponentMon.speciesName}.

Write a short, gracious defeat line. Reference the specific Pokemon or battle. Max 70 characters. No name prefix.`;
  } else {
    return `${ctx.trainerClass} ${ctx.trainerName} just beat the player!
Their ${opponentMon.speciesName} (Lv.${opponentMon.level}) defeated the player's ${playerMon.speciesName}.

Write a short, victorious line. Encourage the player to come back stronger. Max 70 characters. No name prefix.`;
  }
}

/**
 * Build a prompt for mid-battle trainer reactions (taunts, reactions to faints, big damage, etc.).
 */
export function buildBattleReactionPrompt(
  trainerClass: string,
  trainerName: string,
  eventDescription: string,
  trainerIntelligence: number,
): string {
  const personalityHint = trainerIntelligence >= 7
    ? 'React strategically and analytically — comment on tactics, type matchups, or what this means for the battle.'
    : trainerIntelligence >= 4
      ? 'React with a mix of emotion and battle awareness.'
      : 'React emotionally and simply — shock, anger, excitement, disbelief.';

  return `You are ${trainerClass} ${trainerName} in a Pokemon battle.
Intelligence: ${trainerIntelligence}/10.

What just happened: ${eventDescription}

${personalityHint}

Write a 1-line in-character reaction. Max 50 characters. No quotes, no name prefix.`;
}

/**
 * Build system prompt for battle reactions.
 */
export function buildBattleReactionSystemPrompt(): string {
  return `You write brief mid-battle trainer reactions for Pokemon Emerald.
Keep reactions to 1 line, max 50 characters. No quotes.
Match the trainer's personality and intelligence level.
Higher intelligence trainers are strategic/analytical. Lower ones are emotional/simple.`;
}

/**
 * Build a prompt for battle AI move selection (Point 4).
 */
export function buildBattleAIPrompt(ctx: BattleContext): string {
  const opp = ctx.opponentPokemon;
  const player = ctx.playerPokemon;

  const movesStr = opp.moves
    .map((m, i) => `${i}: ${m.name} (${m.pp} PP)`)
    .join('\n');

  const stagesStr = Object.entries(opp.statStages)
    .filter(([, v]) => v !== 0)
    .map(([k, v]) => `${k} ${v > 0 ? '+' : ''}${v}`)
    .join(', ');

  const playerStagesStr = Object.entries(player.statStages)
    .filter(([, v]) => v !== 0)
    .map(([k, v]) => `${k} ${v > 0 ? '+' : ''}${v}`)
    .join(', ');

  const trainerInfo = ctx.trainerClass
    ? `You are controlled by a ${ctx.trainerClass}${ctx.trainerName ? ` named ${ctx.trainerName}` : ''}.`
    : 'You are a wild Pokemon.';

  const historyStr = ctx.turnHistory?.length
    ? `\nBattle history:\n${ctx.turnHistory.slice(-5).join('\n')}`
    : '';

  return `You are a ${opp.speciesName} (Lv.${opp.level}) in a Pokemon battle.
${trainerInfo}

Your HP: ${opp.hp}/${opp.maxHp}
Your moves:
${movesStr}
${stagesStr ? `Your stat changes: ${stagesStr}` : ''}

Opponent: ${player.speciesName} (Lv.${player.level})
Opponent HP: ${player.hp}/${player.maxHp}
${playerStagesStr ? `Opponent stat changes: ${playerStagesStr}` : ''}
${historyStr}

Choose the best move. Reply with ONLY the move number (0, 1, 2, or 3). Nothing else.`;
}

/**
 * Build system prompt for battle AI.
 */
export function buildBattleAISystemPrompt(trainerClass?: string): string {
  const intelligence = getTrainerIntelligence(trainerClass);

  return `You are a Pokemon battle AI. Choose moves strategically.
Intelligence level: ${intelligence}/10.
${intelligence <= 3 ? 'You sometimes make suboptimal choices. Pick randomly occasionally.' : ''}
${intelligence >= 7 ? 'You play optimally. Consider type advantages, stat changes, and prediction.' : ''}
${intelligence >= 9 ? 'You predict switches and set up. You play to win at all costs.' : ''}
Respond with ONLY a single digit (0, 1, 2, or 3) representing the move index.`;
}

/**
 * Map trainer class to an intelligence rating (1-10).
 */
export function getTrainerIntelligence(trainerClass?: string): number {
  if (!trainerClass) return 5;
  const classLower = trainerClass.toLowerCase();

  const intelligenceMap: Record<string, number> = {
    'youngster': 2,
    'lass': 2,
    'bug catcher': 2,
    'fisherman': 3,
    'hiker': 4,
    'beauty': 4,
    'swimmer': 4,
    'gentleman': 5,
    'lady': 5,
    'psychic': 6,
    'guitarist': 4,
    'kindler': 3,
    'bird keeper': 4,
    'ninja boy': 5,
    'battle girl': 5,
    'expert': 7,
    'hex maniac': 5,
    'black belt': 6,
    'ace trainer': 8,
    'cooltrainer': 8,
    'dragon tamer': 7,
    'pokemon ranger': 7,
    'elite four': 9,
    'champion': 10,
    'gym leader': 8,
    'rival': 7,
  };

  return intelligenceMap[classLower] ?? 5;
}
