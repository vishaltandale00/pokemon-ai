# Pokemon AI — Integration Plan

## Vision

Pokemon Emerald already has a complete, polished game. The goal is not to replace it —
it's to make it feel like the world has woken up.

Every trainer has heard about you. Rival's team counters yours because word travels.
The Fisherman's Magikarp has a name. Enemy Pokemon pick moves like they've studied you.
NPCs remember what happened last time you passed through. The game reacts.

This is achieved through **17 injection points** across the overworld, battle system,
and world state — each one independently shippable, each one compounding on the others.

---

## The 17 Integration Points

### AREA 1 — OVERWORLD DIALOGUE

---

#### POINT 1 — NPC Dialogue Replacement
**What it changes:** Every NPC in the game speaks with awareness of who you are.

Instead of:
> *"I like shorts! They're comfy and easy to wear!"*

They say:
> *"I heard a trainer from Littleroot came through here yesterday with a Combusken.
> You look like you've been on the road a while. Strong team?"*

**The feeling:** The world isn't reading from a script anymore. It knows you.

**Technical hook:**
- Poll `sFieldMessageBoxMode` each frame via `videoFrameEndedCallback`
- Rising edge HIDDEN → NORMAL = dialogue just opened
- Read `gStringVar4` (vanilla text, Gen3 encoded) for original line
- Read `gSaveBlock1Ptr` → map, position, flags; `gSaveBlock2Ptr` → name, badges
- Call LLM (Qwen3 local / Claude cloud), encode response → Gen3 bytes, write back to `gStringVar4`
- Pause emulator during API call; resume after write

**Context injected to Claude per call:**
```
NPC type, original vanilla line, player name, badge count, current map,
player team (species + levels), recent events log (from localStorage)
```

---

#### POINT 2 — Trainer Pre-Battle Challenge Line
**What it changes:** The moment a trainer spots you and the battle music starts.

Instead of:
> *"Bug Catcher Bob: I challenge you to a battle!"*

They say:
> *"Bug Catcher Bob: Wait — are you the one who swept the gym in Rustboro?
> My Caterpie has been training for this. Let's go!"*

**The feeling:** Trainers aren't automated. They've been waiting for you specifically.

**Technical hook:**
- Hook `BattleIntroPrintTrainerWantsToBattle()` in `battle_main.c`
- At this point: `gTrainerBattleOpponent_A` holds trainer index
- Read trainer class, name, party species from `gTrainers[gTrainerBattleOpponent_A]`
- Read player team from `gPlayerParty`
- Write to `gDisplayedStringBattle[300]` before the game renders it

---

#### POINT 3 — Trainer Post-Battle (Win and Lose Lines)
**What it changes:** What they say after you defeat them — or after they beat you.

**Win (you beat them):**
> *"Bug Catcher Bob: That Combusken is incredible. I've never seen fire move that fast.
> I'll train harder. You'll see me again."*

**Lose (they beat you):**
> *"Bug Catcher Bob: I told you. My Caterpie has been training all week.
> Come back when you're ready."*

**The feeling:** Defeat and victory both carry weight because the reaction is specific.

**Technical hook:**
- Detect `gBattleOutcome` (B_OUTCOME_WON / B_OUTCOME_LOST) at battle end
- Hook `HandleEndTurn_BattleWon()` / `HandleEndTurn_BattleLost()` in `battle_main.c`
- Same text buffer injection as Point 2: write to `gDisplayedStringBattle` or
  `sTrainerADefeatSpeech` / `sTrainerVictorySpeech` pointer in EWRAM

---

### AREA 2 — BATTLE SYSTEM

---

#### POINT 4 — Enemy Move Selection (Battle AI Replacement)
**What it changes:** How the opponent decides what to do every turn.

Vanilla Emerald AI:
- Runs a scoring script
- Weakly checks type effectiveness
- Has a ~30% random chance to deviate
- Never adapts to what you've shown it

Claude AI:
- Sees your current Pokemon, your HP, your known moves, the battle history
- Adjusts for trainer "intelligence level" (Bug Catcher is naive, Ace Trainer is sharp)
- Adapts mid-battle: if you've used Calm Mind twice, they switch or attack
- Makes mistakes appropriate to trainer class

**The feeling:** You can't autopilot through trainer battles anymore. The AI reads you.

**Technical hook:**
From pokeemerald decompilation:

```
OpponentHandleChooseMove() in battle_controller_opponent.c:1566
  → calls BattleAI_SetupAIData(ALL_MOVES_MASK)       ← AI scoring initialized
  → calls BattleAI_ChooseMoveOrAction()               ← REPLACE THIS
  → returns chosenMoveId (0-3) to battle engine
```

**Implementation:**
- Replace `BattleAI_ChooseMoveOrAction()` with a JS hook via WASM memory
- At this point, pause the emulator
- Read `gBattleMons[opponent]`: species, moves[4], PP[4], HP, stats, stat stages
- Read `gBattleMons[player]`: same
- Read battle history from a JS-maintained log
- Call Claude: "You are this Pokemon in this battle. Choose move 0-3 with reasoning."
- Claude returns move index (0-3)
- Write choice to `AI_THINKING_STRUCT->score[]`: set chosen move = 255, others = 0
- Resume emulator

**Latency handling:**
- Pre-generate the move choice during the player's turn selection
- By the time the enemy turn begins, the response is ready
- If timeout: fall back to vanilla AI scoring

---

#### POINT 5 — Enemy Pokemon Nicknames
**What it changes:** Every trainer Pokemon has a name their trainer gave them.

Instead of:
> *"Foe RATTATA used Quick Attack!"*

It says:
> *"Foe Zippy used Quick Attack!"*

And Zippy has a personality. The Bug Catcher talks about Zippy specifically.
The Ace Trainer's Alakazam is named "Oracle" and plays like it thinks it's invincible.
The Youngster's Rattata is "Lucky" — and it always goes for Quick Attack.

**The feeling:** You're not fighting species. You're fighting individuals.

**Technical hook:**
- At battle start, after `CreateNPCTrainerParty()` populates `gEnemyParty[]`
- `gBattleMons[battler].nickname` is a 10-byte Gen3-encoded string (confirmed in struct)
- Claude generates a name for each Pokemon based on: trainer class, species, moves,
  trainer's "personality" already established in pre-battle dialogue
- Encode name → Gen3 bytes, write to `gBattleMons[battler].nickname` in WASM heap
- Timing: before first sendout text renders ("Trainer sent out ___!")

**Name generation context:**
```
Trainer class, trainer name, Pokemon species, Pokemon moves,
trainer's established personality, player's team context
```

---

#### POINT 6 — Dynamic Trainer Team Composition
**What it changes:** Trainer teams are no longer fixed in ROM.

**How it works:**
When you approach a trainer that hasn't been defeated yet, before the battle loads:
- Read your team: species, types, levels, notable moves
- Claude generates a "reasonable counter-party" for this trainer class and badge tier
- Modify `gEnemyParty[]` before the battle starts

**Rules:**
- Early routes (pre-badge 3): no countering, just thematic randomness
- Mid game (badges 3-5): trainers have heard rumors, one Pokemon counters your type
- Late game (badges 6+): Ace Trainers and Rival have prepared specifically for you
- Gym Leaders always have a coherent team; we amplify but don't break their type theme

**The feeling:** You can't plan for every trainer anymore.
Your mono-Fire run hits a wall of Water types on Route 118 because word got out.

**Technical hook:**
- Detect trainer approach: `gScriptContext` + NPC event flags indicate which trainer
- At `CreateNPCTrainerParty()` call in `battle_main.c:1960`, intercept
- Call Claude (async, while trainer walk animation plays — gives ~2 seconds)
- Write modified party: species, level, moves to `gEnemyParty[0-5]`
  - Each Pokemon is 256 bytes (`struct Pokemon`)
  - `MON_DATA_SPECIES`, `MON_DATA_LEVEL`, `MON_DATA_MOVE1-4` fields

**Safety constraints:**
- Level cap: ±3 of vanilla level for that trainer (never unbalancing)
- Type pool: drawn from Pokemon learnable at that level range
- Movesets: only canonical moves for that species at that level

---

#### POINT 7 — In-Battle Trainer Reactions (UI Overlay)
**What it changes:** Trainers comment on key battle moments.

Gen 3 has no mid-battle trainer dialogue (that's Gen 5). We add it as a non-blocking
UI overlay — a small speech bubble above the game canvas that fades after 3 seconds.

**Trigger moments:**
- Your Pokemon uses a super-effective move
- Their Pokemon lands a critical hit
- A Pokemon faints (either side)
- A move misses
- You switch Pokemon
- A stat is sharply raised/lowered

Example overlay text:
> *"Brawly: That Psychic just... I didn't expect that."*

> *"Roxanne: [Geodude's name] is holding on! Ancient Power now!"*

**The feeling:** The battle has commentary. You feel witnessed.

**Technical hook:**
- This lives entirely in JS/React — no game memory writes needed
- Poll `gBattleMons[].hp` each frame; detect drops
- Check `gBattleMons[].statStages[]` for changes
- Detect faint: HP = 0 and `gBattlerFainted` changes
- Trigger Claude (with current battle state) for a 1-line reaction
- Render as React overlay on top of the game canvas
- No emulator pause needed — this is display-only

---

#### POINT 8 — Post-Battle Memory Log
**What it changes:** The game remembers battles and references them later.

After each trainer battle completes:
- Log: trainer ID, their team, your team, moves used, result, key moments
- Stored in `localStorage` under a structured game journal
- Injected into future NPC/trainer prompts: "I heard you beat [trainer] with [move]"

**This makes Points 1, 2, 3, 7 vastly more powerful.**
The pre-battle challenge in Point 2 can now say:
> *"I saw what you did to Brawly's Machop. That Torchic hits hard."*

---

### AREA 3 — POKEMON INDIVIDUALITY

---

#### POINT 9 — Player Pokemon Personalities
**What it changes:** Your Pokemon have established characters, not just stats.

At the start of a new game (or first time each Pokemon joins):
- Claude generates a "personality profile" for your Pokemon based on:
  species lore, nature, the circumstances of capture (if wild), level when caught
- Stored in localStorage
- Injected into battle AI context: *"The player's Torchic is 'impulsive and brave —
  always attacks before thinking.'"*
- Referenced in trainer dialogue: *"That Kirlia... it moved like it was dancing, not fighting."*

**The feeling:** Your team is yours. Not just stats on a cart.

---

#### POINT 10 — Pokemon Catch Nickname Suggestion
**What it changes:** When you catch a Pokemon, the game suggests a name.

After `gBattleOutcome == B_OUTCOME_CAUGHT`:
- Read caught Pokemon: species, nature, gender, the battle that just happened
- Claude suggests 3 names with rationale
- Shown in a custom overlay before the vanilla "Give a nickname?" screen

Example:
> *You caught a female Ralts (Gentle nature, caught with a Great Ball)*
> *Suggested names: "Lumina", "Veil", "Whimsy"*
> *Or skip to name it yourself.*

---

#### POINT 11 — Wild Pokemon Encounter Flavor
**What it changes:** Wild encounters have personality.

Before a wild battle starts, a brief Gen3-style text appears in the dialogue box:
> *"A Poochyena leapt from the tall grass — it looks territorial and defensive."*

vs.

> *"A wild Ralts appeared... it seems drawn to your presence, not fleeing."*

**Technical hook:**
- Detect wild battle start: `gBattleTypeFlags` has no `BATTLE_TYPE_TRAINER`
- Hook `BattleIntroPrintOpponentSendsOut()` timing
- Read wild Pokemon species, level, nature, HP
- Write one-liner personality text to dialogue buffer before the battle intro plays

---

### AREA 4 — THE LIVING WORLD

---

#### POINT 12 — World Memory & Rumor Propagation
**What it changes:** The world has a persistent memory of your journey.

A `GameJournal` stored in localStorage tracks:
```typescript
interface GameJournal {
  badges: string[];
  defeatedTrainers: { id: number; team: string[]; key_moment: string }[];
  caughtPokemon: { species: string; nickname: string; location: string }[];
  playerTeamHistory: { species: string; level: number; timestamp: number }[];
  significantMoments: string[];  // "Swept Brawly with Torchic at level 18"
}
```

Injected as context into every Claude call. The world reacts to your history.

---

#### POINT 13 — Rival Team Adaptation
**What it changes:** Rival (Brendan/May) tracks your team through the whole game.

In vanilla, rival's team is hardcoded and they always have the starter that beats yours.

With AI:
- Rival has seen your team grow. Their team develops in partial response.
- If you run mono-type, they pick up coverage for it by mid-game
- Post-battle defeat lines reference what happened: *"Your Blaziken is faster than I expected.
  I need to teach [rival's ace] Agility."*
- Pre-final rival battle: a proper monologue that traces your rivalry's arc

**Technical hook:** Same as Point 6 (Dynamic Teams), but applied specifically to rival
encounter flags and tracking rival's own team progression across all encounters.

---

#### POINT 14 — Gym Leader Pre-Battle Monologue
**What it changes:** Gym Leaders speak to YOU, not to a generic challenger.

In vanilla, Roxanne says:
> *"I am Roxanne. I became a Gym Leader so that I may apply what I learned at the
> Pokemon Academy in my battles. I need to see your Pokemon's strength."*

With AI, she says:
> *"You've come a long way from Littleroot. I've watched trainers like you come through —
> confident, one strong Pokemon carrying the rest. I wonder: is Torchic ready for this,
> or are you leaning on it too hard? Let's find out."*

**The feeling:** The climactic battles feel earned. She's been watching.

**Technical hook:**
- Gym leaders trigger through the same NPC script system as Points 1-3
- Special-cased: read the specific gym leader ID, inject full game-state context
- Badge progression + player's specific team composition + rumor log

---

### AREA 5 — CONSEQUENCE SYSTEM

---

#### POINT 15 — Opponent Experience Gain on Player Loss
**What it changes:** When you lose a battle, the opponent's Pokemon gain experience and get stronger.

In vanilla, losing a battle has no lasting consequence — you black out, lose some money,
wake up at a Pokemon Center, and the trainer is exactly the same when you return.

With this system:
- Every time you lose to a trainer, their Pokemon earn XP from the victory
- XP is calculated using the actual Gen3 experience formula (base XP yield of your
  Pokemon, scaled by level, divided across the opponent's surviving party)
- Their Pokemon only level up when their accumulated XP crosses the species' growth
  rate threshold (e.g., Medium Fast needs 1000 XP for Lv.10→11, not just "one loss")
- If accumulated XP puts them past their evolution level, they evolve between encounters
- They learn moves naturally at whatever level they reach — no artificial injection
- The trainer's AI confidence increases (fed into Point 4's battle AI context)

**Example progression:**
> *First attempt: Bug Catcher Bob has a Lv.10 Caterpie (500/1000 XP to next level)*
> *You lose with a Lv.14 Torchic. Caterpie gains ~350 XP → now at 850/1000.*
> *Second attempt: same Lv.10 Caterpie. You lose again. +350 XP → crosses threshold.*
> *Third attempt: Bug Catcher Bob has a Lv.11 Caterpie. Two more losses and it evolves.*
> *Fifth attempt: Bug Catcher Bob has a Lv.12 Metapod. It learned Harden.*

**The feeling:** Losing has weight. The world doesn't wait for you to get stronger —
it gets stronger too. But it's not punitive per loss — it takes multiple losses for
a real power shift. Preparation matters. Strategy matters.

**Rules:**
- XP formula: `baseXP * defeatedLevel / 5 * (1 / survivingEnemyCount)` (standard Gen3)
- Growth rates: each species uses its canonical growth rate curve (Erratic, Fast, Medium
  Fast, Medium Slow, Slow, Fluctuating) — same as the real game
- Level cap: vanilla level + 5 (XP stops accumulating beyond this)
- Evolution: only if accumulated XP naturally puts them at/past their evo level
- New moves: only canonical level-up moves for that species at the reached level
- Gym Leaders: XP gain is halved (they're already strong; prevents Roxanne at Lv.20)
- Persists in localStorage across sessions — no resetting by save/reload

**Technical hook:**
- On `gBattleOutcome == B_OUTCOME_LOST` (player lost):
  - Read opponent trainer ID from `gTrainerBattleOpponent_A`
  - Read opponent party from `gEnemyParty[]`: species, levels, moves, XP
  - Calculate XP gain based on player's team levels
  - Store updated trainer state in `localStorage` under `trainerProgression[trainerId]`
- On next battle with same trainer (at `CreateNPCTrainerParty()` time):
  - Check `trainerProgression[trainerId]` in localStorage
  - If progression exists: modify `gEnemyParty[]` with updated levels, species (if evolved), moves
  - Feed progression count into Point 4 AI prompt: "This trainer has beaten the player N times.
    They are confident and aggressive."

**Interaction with other points:**
- Point 3 (Post-Battle Lines): loss dialogue references their growth —
  *"Bug Catcher Bob: Caterpie evolved after our last fight. You made us stronger."*
- Point 4 (Battle AI): trainer confidence scales with win count against player
- Point 6 (Dynamic Teams): progression is applied ON TOP of dynamic team generation
- Point 8 (Memory Log): losses are logged as significant moments in the game journal
- Point 12 (Rumor Propagation): NPCs reference your repeated losses —
  *"I heard someone keeps losing to the Bug Catcher on Route 104. That you?"*

---

### AREA 6 — PLAYER INTERACTIONS

---

#### POINT 16 — In-Game Trades with Haggling
**What it changes:** NPC trades are no longer fixed "give X, receive Y" transactions.
They become conversations.

In vanilla, the trade NPC in Rustboro says:
> *"I'll trade you my Makuhita for a Slakoth!"*

You either have a Slakoth or you don't. No nuance, no personality, no negotiation.

With SLM:
> *"I've been looking for a Slakoth for weeks. Let me see yours... Lv.8? Hmm.
> I was hoping for something a bit stronger. My Makuhita is Lv.12 and knows
> Vital Throw. Tell you what — if your Slakoth knows Yawn, we have a deal.
> Otherwise... maybe come back when it's a bit more seasoned."*

**How haggling works:**
- The NPC evaluates your offered Pokemon: level, nature, known moves, nickname
- They respond with personality — some are eager, some are picky, some are desperate
- Trade conditions can shift based on what you offer:
  - Offer a higher-level Pokemon → they sweeten the deal (their Pokemon holds an item)
  - Offer a Pokemon with a rare move → they get excited, accept immediately
  - Offer something underleveled → they haggle, suggest you come back later
  - Offer a nicknamed Pokemon → they comment on the name ("You named it 'Lazy'? Fitting.")
- The trade itself still uses the vanilla trade system — we just gate it with dialogue

**The feeling:** Trades feel like bartering with a real person. You might bring 3 different
Pokemon before one impresses them. Or your first offer blows them away.

**Technical hook:**
- Detect in-game trade NPC interaction via `gSpecialVar_0x8004` (trade ID) and
  the NPC script event system
- Before the vanilla trade confirmation screen:
  - Read offered Pokemon from `gPlayerParty[selectedSlot]`: species, level, moves, nature, nickname
  - Read the NPC's trade offer from `sIngameTrades[]` struct in ROM
  - Call SLM with: trade NPC personality, what they want, what you're offering, game context
  - SLM returns: dialogue + accept/reject/counter decision
- If accepted: proceed to vanilla trade animation
- If rejected: write rejection dialogue to text buffer, trade doesn't execute
- If counter: SLM suggests what would make the deal work, dialogue continues

**Trade NPC personalities (generated once, stored in localStorage):**
- The girl in Rustboro: collector type, wants specific natures
- The guy in Fortree: casual, trades for fun, easy to please
- The old man in Pacifidlog: stubborn veteran, only accepts impressive Pokemon

**Rules:**
- Every vanilla in-game trade still exists — we never remove options
- The SLM can make a trade easier or harder, but never impossible
- Level requirement shift: ±3 of vanilla (a Lv.5 Slakoth might work, a Lv.2 won't)
- If the player offers the exact vanilla trade (right species, any level), it always succeeds
  after dialogue — we don't break the game for players who follow guides

---

#### POINT 17 — Personalized Pokedex Entries
**What it changes:** Pokedex entries are written about YOUR encounter, not generic lore.

In vanilla, catching a Shroomish shows:
> *"Shroomish live in damp soil in the dark depths of forests. They are often
> found keeping still under fallen leaves."*

The same text every time, for every player, forever.

With SLM, the entry is generated from the actual catch context:
> *"Caught at Lv.5 in Petalburg Woods during your first route exploration.
> This Shroomish seemed more curious than scared — it walked right into
> your path. Effect Spore nearly put Torchic to sleep before you caught it."*

**What feeds into the entry:**
- Species (for base lore the SLM can reference)
- Level when caught
- Location (map name)
- How the battle went (turns taken, moves used, HP remaining)
- What ball was used
- Player's team at the time
- Time of day / badge count (narrative context)
- Nature and gender of the caught Pokemon

**Entry tiers (based on catch circumstances):**
- **Mundane catch** (1-2 turns, full HP, Pokeball): brief, matter-of-fact entry
- **Hard-fought catch** (5+ turns, multiple balls, status moves): dramatic narrative
- **Legendary/rare catch**: epic tone, references the journey to get there
- **First catch of the game**: special milestone language

**Example entries:**
> *Ralts (Lv.4, Route 102):*
> *"A rare find this early. Appeared only after you'd walked the route three times.
> Your Treecko weakened it gently with Pound — this one trusts you already."*

> *Wailord (Lv.40, Route 129):*
> *"After 12 Ultra Balls and a Thunderbolt from Manectric that nearly ended it,
> this massive Pokemon finally yielded. Your hands were probably shaking."*

**The feeling:** Your Pokedex tells YOUR story, not a textbook. Every entry is a memory
of the actual moment you caught that Pokemon. Looking through it later feels like
reading a journal.

**Technical hook:**
- Trigger on `gBattleOutcome == B_OUTCOME_CAUGHT`
- At this point, read:
  - Caught Pokemon: species, level, nature, gender from `gBattleMons[]`
  - Battle log: turns, moves used, balls thrown (from JS-maintained battle history)
  - Current map from `gSaveBlock1Ptr`
  - Player team from `gPlayerParty`
  - Badge count from `gSaveBlock2Ptr`
- Call SLM to generate a 2-3 sentence personalized entry
- Store in localStorage keyed by national dex number + catch timestamp
- Display as a React overlay after the catch sequence completes
- The vanilla Pokedex entry still exists in-game (ROM data is untouched) —
  the personalized entry appears as an additional panel or tooltip in the overlay UI

**Pokedex as narrative device:**
- Feeds into Point 12 (World Memory): NPCs can reference your Pokedex entries
  *"I heard you caught a Ralts on Route 102 — was it really that hard to find?"*
- Multiple catches of the same species stack — each entry is unique
- Players can browse their personalized Pokedex as a game journal

---

## Architecture Overview

```
                    mGBA WASM (running Emerald ROM)
                            │
              ┌─────────────┼─────────────┐
              ▼             ▼             ▼
        Frame Hook    Memory Writer   Pause/Resume
     (videoFrameEnded)  (HEAPU8)    (pauseGame/resumeGame)
              │             │
              ▼             ▼
       ┌──────────────────────────┐
       │     AI Engine (JS)       │
       │                          │
       │  DialogueDetector        │
       │  BattleStateMonitor      │
       │  TrainerApproachDetector │
       │  MoveSelectionHook       │
       │  TrainerProgression      │
       │  TradeNegotiator         │
       │  PokedexWriter           │
       │  GameJournal             │
       └──────────┬───────────────┘
                  │
                  ▼
       ┌──────────────────────────┐
       │  LLM Provider (abstract) │
       │                          │
       │  ┌─────────┐ ┌────────┐ │
       │  │  Local   │ │ Cloud  │ │
       │  │ (Ollama) │ │(Claude)│ │
       │  │ Qwen3 4B │ │Sonnet  │ │
       │  └─────────┘ └────────┘ │
       └──────────┬───────────────┘
                  │
          ContextBuilder → Prompt → Response
                  │
                  ▼
         TextEncoder (Gen3 encoding)
                  │
                  ▼
         Memory writes / React overlay
```

---

## LLM Provider Abstraction — Local-First Development

All AI calls go through a **provider-agnostic interface**. During development and testing,
everything runs locally against **Qwen3 4B via Ollama** — zero API costs, fast iteration,
no network dependency. In production, swap to Claude with a config change.

### Why Local First

- **Speed:** Qwen3 4B on local hardware has sub-second latency for short prompts.
  Battle AI (Point 4) and overlay reactions (Point 7) feel instant.
- **Cost:** Development involves hundreds of test calls per session. Local = free.
- **Offline:** No internet required during development or demo.
- **Privacy:** Game state never leaves the machine during testing.
- **Iteration speed:** Change a prompt, test immediately. No rate limits, no API keys.

### Provider Interface

```typescript
interface LLMProvider {
  generate(prompt: string, options?: GenerateOptions): Promise<string>;
  isAvailable(): Promise<boolean>;
}

interface GenerateOptions {
  maxTokens?: number;
  temperature?: number;
  systemPrompt?: string;
  timeout?: number;  // ms, hard cutoff
}

// Implementations:
// OllamaProvider  — hits localhost:11434, model: "qwen3:4b"
// ClaudeProvider   — hits Anthropic API, model: "claude-sonnet-4-6"
```

### Configuration

```typescript
const config = {
  provider: process.env.LLM_PROVIDER || "ollama",  // "ollama" | "claude"
  ollama: {
    baseUrl: "http://localhost:11434",
    model: "qwen3:4b",
  },
  claude: {
    apiKey: process.env.ANTHROPIC_API_KEY,
    model: "claude-sonnet-4-6",
  },
  // Fallback chain: try primary provider, fall back to other, fall back to vanilla
  fallbackToVanilla: true,
};
```

### Local Setup (Development)

1. Install Ollama: `curl -fsSL https://ollama.com/install.sh | sh`
2. Pull Qwen3 4B: `ollama pull qwen3:4b`
3. Run: `ollama serve` (default port 11434)
4. Set env: `LLM_PROVIDER=ollama` (or just use the default)
5. All 17 integration points work identically — just faster and free.

### Prompt Compatibility

Prompts are written to work with both Qwen3 4B and Claude. This means:
- Keep prompts concise (Qwen3 4B has a smaller context window)
- Use explicit formatting instructions (JSON output, numbered choices)
- Test edge cases on both providers before shipping
- For Points requiring complex reasoning (Point 4 Battle AI, Point 6 Dynamic Teams),
  Qwen3 4B may produce simpler but still functional output — this is acceptable
  for development; Claude handles the nuance in production

---

## Memory Hooks Summary

| Integration Point | Hook Location | What We Read | What We Write |
|---|---|---|---|
| NPC Dialogue | `sFieldMessageBoxMode` rising edge | `gStringVar4`, `gSaveBlock1/2` | `gStringVar4` (AI text) |
| Pre-battle Line | `BattleIntroPrintTrainerWantsToBattle` | Trainer struct, `gPlayerParty` | `gDisplayedStringBattle` |
| Post-battle Lines | `gBattleOutcome` change | Battle history, trainer struct | `sTrainerADefeatSpeech/VictorySpeech` |
| Enemy Move AI | `OpponentHandleChooseMove` | `gBattleMons[0-3]`, battle log | `AI_ThinkingStruct->score[0-3]` |
| Pokemon Nicknames | After `CreateNPCTrainerParty` | Trainer class, species, moves | `gBattleMons[battler].nickname` |
| Dynamic Teams | Before `CreateNPCTrainerParty` | Player team, badge count | `gEnemyParty[0-5]` |
| Battle Overlay | Frame poll | HP changes, stat stages, faint | React DOM (no game write) |
| Catch Nickname | `gBattleOutcome == CAUGHT` | Caught species, nature, battle | React overlay (player chooses) |
| Wild Flavor | `BATTLE_TYPE_TRAINER` = false | Wild species, level, nature | Dialogue buffer (brief) |
| Opponent XP Gain | `gBattleOutcome == LOST` | Opponent party, player levels | `localStorage` → `gEnemyParty[]` on rematch |
| Trade Haggling | Trade NPC script event | `gPlayerParty[slot]`, `sIngameTrades[]` | Dialogue buffer (accept/reject/counter) |
| Pokedex Entries | `gBattleOutcome == CAUGHT` | Caught mon, battle log, map, team | React overlay + `localStorage` |
| Game Journal | All of the above | Game events | `localStorage` |

---

## Implementation Phases

### Phase 0 — Local LLM Setup & Provider Abstraction
Install Ollama, pull Qwen3 4B, build the LLM provider interface.
Validate that prompts work against local model before touching the emulator.
**Deliverable:** `LLMProvider` interface with Ollama and Claude implementations.
Running `ollama pull qwen3:4b` and confirming round-trip prompt→response locally.
All subsequent phases develop and test against local Qwen3 4B first.

### Phase 1 — Foundation (emulator + memory calibration)
Build the mGBA WASM shell. Load Emerald. Read/write arbitrary EWRAM addresses.
Validate calibration against known addresses from pokeemerald build.
**Deliverable:** Game runs in browser, you can read player name and team from memory.

### Phase 2 — NPC Dialogue (Point 1)
Install `videoFrameEndedCallback`. Detect dialogue open. Inject LLM response.
**Deliverable:** Every NPC has AI dialogue. The world feels different immediately.
Test entirely with Qwen3 4B locally before trying Claude.

### Phase 3 — Battle Bookends (Points 2, 3)
Hook trainer intro and outro text. LLM generates pre/post battle lines.
**Deliverable:** Every trainer battle has a narrative beginning and end.

### Phase 4 — Enemy AI (Point 4)
Replace `BattleAI_ChooseMoveOrAction`. LLM drives enemy move selection.
Pre-generate during player's turn to eliminate perceived latency.
Qwen3 4B is ideal here — fast enough for real-time move selection locally.
**Deliverable:** Battles require actual strategy. Trainers adapt to you.

### Phase 5 — Pokemon Individuality (Points 5, 9, 10)
Nicknames for enemy Pokemon. Personality profiles for player team. Catch suggestions.
**Deliverable:** Every Pokemon in every battle has a name and implied character.

### Phase 6 — Dynamic World (Points 6, 7, 8, 12)
Trainer team generation. In-battle overlay reactions. Game journal. Rumor propagation.
**Deliverable:** The world reacts to your history. Trainers counter you.

### Phase 7 — Consequence & Signature (Points 11, 13, 14, 15)
Wild encounter flavor. Rival arc. Gym leader awareness. Opponent XP gain on loss.
The consequence system (Point 15) ties into the dynamic world — losses make trainers
stronger, and the world notices. NPCs reference your struggles.
**Deliverable:** The game's key narrative beats feel like they know who you are,
and losing has real, persistent consequences.

### Phase 8 — Player Interactions (Points 16, 17)
In-game trade haggling. Personalized Pokedex entries. These are player-facing features
that make routine game actions feel alive — trading becomes a negotiation, catching
becomes a story. Both feed into the game journal (Point 12) for richer world memory.
**Deliverable:** Every trade is a conversation. Every catch writes a journal entry.
The Pokedex becomes a personal narrative of your journey.

---

## Design Constraints

**Latency budget:**
- Dialogue (Points 1-3): 1-3s acceptable, emulator paused while waiting
- Battle AI (Point 4): must complete during player's turn selection (~3s window)
- Battle overlay (Point 7): displayed after the fact, no timing pressure
- Team generation (Point 6): happens during trainer walk animation (~2s)
- Trainer progression (Point 15): computed at battle end, no timing pressure

**Local inference (Qwen3 4B via Ollama):**
- Short prompts (dialogue, reactions): ~200-500ms — well within all latency budgets
- Complex prompts (battle AI, team gen): ~500-1500ms — still fits the 3s window
- No network latency, no API rate limits, no cost
- Acceptable quality tradeoff: simpler output than Claude, but functional for all points

**Fallback rules:**
- Provider chain: primary provider → secondary provider → vanilla behavior
- In dev (Ollama): if Ollama is down → fall back to vanilla immediately
- In prod (Claude): if Claude times out → try Ollama if available → vanilla
- Never block game progress: all LLM calls have hard 5s timeouts
- Vanilla text is always readable as fallback (read before overwriting)

**ROM integrity:**
- Never write to ROM region (0x08000000+)
- Only write to EWRAM/IWRAM (0x02000000-0x0307FFFF)
- Never modify save-critical SRAM (0x0E000000+)

---

## What This Feels Like When Complete

You enter Rustboro City. An NPC outside the Gym says:
*"That trainer who just came from Petalburg Woods... they had a Torchic that knocked out
three Pokemon without taking a hit. Are you them?"*

You walk into the Gym. Roxanne's pre-battle monologue references your Fire-type.
She pulls out Nosepass early because she's heard about Torchic.

You lose. Roxanne says: *"Your Torchic has heart, but heart isn't enough. Train harder."*

You come back. Roxanne's Geodude is a level higher now. It learned Rock Throw.
Her pre-battle line: *"Back again? Good. Geodude learned something from our last fight too."*

You lose again. Her Nosepass evolves its moveset. The NPC outside the Gym says:
*"Someone keeps challenging Roxanne and losing. She's getting sharper every time."*

Third attempt. You've grinded, you've strategized, you brought a Water-type this time.
You win. Roxanne's defeat line: *"Three tries. You earned this badge more than anyone
I've faced this year. That determination — I respect it."*

You step outside. Rival walks up. Their team has a Marshtomp now.
Their challenge line: *"I switched up my team after hearing what you did to Brawly.
Let's see if you're really that good."*

None of this was scripted. All of it is the game reacting to you.
And all of it ran on a local Qwen3 4B model on your machine during development.
