# Pokemon AI — Project Specification

## Vision

Run the actual Pokemon Emerald ROM in the browser. Replace NPC dialogue with real-time AI responses from Claude, injected directly into the game's text buffer so it looks and feels indistinguishable from the original game. No overlay panel. No sidebar chatbot. The Pokemon characters themselves speak with AI.

**Novel claim:** No existing project has done real-time LLM dialogue injection into a running GBA ROM in a browser WASM context.

---

## What We're Building

A React web app that:

1. Loads Pokemon Emerald (user-provided ROM) into the mGBA WASM emulator
2. Monitors game memory each frame to detect when an NPC dialogue event fires
3. Calls the Claude API with rich game-state context
4. Writes Claude's response back into the game's text buffer in Gen III character encoding
5. The game renders the AI-generated text through its own dialogue box system — identical to normal gameplay

---

## Assets Already Available

| Asset | Location | Role |
|---|---|---|
| `gbajs3/` | `../gbajs3` | Full working browser GBA emulator (same author as mgba-wasm package) |
| `pokeemerald/` | `../pokeemerald` | Full Emerald decompilation — memory addresses, dialogue system source, char encoding |
| `@thenick775/mgba-wasm` | Already in package.json | mGBA compiled to WASM with JS memory API |

**Key insight:** `gbajs3` is by `thenick775`, the same author as the `@thenick775/mgba-wasm` npm package. Study it heavily — it's the reference implementation for the emulator integration layer.

---

## Tech Stack

| Layer | Technology |
|---|---|
| Frontend | React 19, TypeScript, Tailwind CSS 4, Vite |
| Emulator | `@thenick775/mgba-wasm` (mGBA compiled to WASM) |
| AI | Claude API (`claude-sonnet-4-6`) |
| Font | Press Start 2P (retro GBA feel) |
| Memory reference | `pret/pokeemerald` decompilation |

---

## Architecture

```
┌─────────────────────────────────────────────────────┐
│                   React App                         │
│  ┌──────────────┐   ┌──────────────────────────┐   │
│  │  mGBA WASM   │   │    AI Dialogue Engine     │   │
│  │  Emulator    │◄──│                          │   │
│  │              │   │  1. Frame hook            │   │
│  │  GBA canvas  │   │  2. Dialogue detector     │   │
│  │  rendering   │   │  3. Context builder       │   │
│  │              │   │  4. Claude API call       │   │
│  │              │   │  5. Text encoder          │   │
│  │              │   │  6. Memory writer         │   │
│  └──────────────┘   └──────────────────────────┘   │
└─────────────────────────────────────────────────────┘
```

### Core Loop

```
every frame (60fps):
  read WRAM @ dialogue_active_flag
  if flag just turned ON:
    read NPC_id, map_id, player position
    read player team (gPlayerParty)
    read badges (gSaveBlock2)
    read script_context pointer
    pause emulator frame advance
    call Claude API (async)
    encode response → Gen III charset
    write encoded string → text_buffer_address
    resume emulator
```

---

## Memory Map (Pokemon Emerald)

All addresses from `pret/pokeemerald` decompilation. GBA EWRAM base: `0x02000000`, IWRAM base: `0x03000000`.

### Key Addresses to Map

| Symbol | Source file | Purpose |
|---|---|---|
| `gSaveBlock1Ptr` | `include/global.h:1081` | Pointer to save data (map, items, flags) |
| `gSaveBlock2Ptr` | `include/global.h:544` | Pointer to trainer data (badges, name, ID) |
| `gPlayerParty[6]` | Derived from SaveBlock1 | Player's Pokemon team (species, HP, moves, level) |
| `gMain` | `include/main.h` | Game state (current callback, mode flags) |
| `ScriptContext1` | `include/script.h` | Active script execution state |
| `gTextPrinters` | `src/text.c` | Text rendering state array |

### Dialogue Detection Strategy

From `src/scrcmd.c` in pokeemerald, the `msgbox` script command:
1. Sets a message in a string buffer
2. Calls `ScriptContext1_Stop()` to yield execution
3. Waits for A button press to advance

**Detection hook:** Poll `ScriptContext1.isActive` + `gMain.callback1` pointer each frame. When the script context is stopped mid-execution and a message window is open, a dialogue is in progress.

**Alternative approach:** Intercept at the `StringExpandPlaceholders` or `DoMsgBox` function boundary — these are called once per dialogue box, making them reliable single-fire hooks.

### Text Buffer Write

Gen III uses a custom character encoding (not ASCII). Full table in `charmap.txt` at repo root of pokeemerald. Key mappings:

- `0x00` = `'0'`
- `0xBB` = `'A'` (uppercase start)
- `0xD5` = `'a'` (lowercase start)
- `0xFF` = string terminator
- `0xFE` = newline (`\n`)
- `0xFC 0x01` = line break + advance (`\p`)
- `0xFA` = player name placeholder

Text boxes: ~35 chars per line, 2 lines per box. Longer responses auto-split with `\p` markers.

---

## AI Dialogue System

### Context Injected Per API Call

```typescript
interface DialogueContext {
  npc: {
    id: number;
    mapId: number;
    mapName: string;
    originalScriptLine: string;  // vanilla text being replaced
    npcType: 'trainer' | 'townsfolk' | 'rival' | 'gym_leader' | 'professor';
  };
  player: {
    name: string;
    badgeCount: number;
    badges: string[];            // named badges earned
    mapName: string;
    coordinates: [number, number];
  };
  team: Array<{
    species: string;
    level: number;
    hp: number;
    maxHp: number;
    moves: string[];
    status: string | null;
  }>;
  gameState: {
    inBattle: boolean;
    currentRoute: string;
    timeOfDay: 'morning' | 'day' | 'evening' | 'night';
  };
}
```

### System Prompt Template

```
You are {npc_name}, an NPC in Pokemon Emerald. Speak in character.
Your role: {npc_type description}
Current location: {map_name}

Player context:
- Name: {player_name}
- Badges: {badge_count}/8 ({badge_names})
- Party: {team_summary}
- Their original script said: "{original_dialogue}"

Respond AS this character in 1-2 short sentences max (GBA textbox is small).
Use the original dialogue as inspiration but make it richer and more aware of the player's journey.
Do not break the fourth wall. Do not mention AI. Stay in the Pokemon world.
Format: plain text only, no quotes around your response.
```

### NPC Personality Registry

A static map of `npc_id → personality` loaded from a JSON file, built from pokeemerald's NPC definitions in `data/maps/*/scripts.inc`. Key NPCs to prioritize:

- Professor Birch — mentor, scientific curiosity
- May/Brendan (rival) — competitive, friendly
- Gym Leaders (Roxanne, Brawly, etc.) — authoritative, type-specialist flavor
- Nurse Joy — caring, slightly tired from healing all day
- Generic trainers — use their trainer class for flavor (Bug Catcher, Fisherman, etc.)

---

## Dialogue Injection Implementation Plan

### Phase 1 — Emulator Shell
- Port mGBA WASM initialization from `gbajs3` (study `gbajs3/src/` for patterns)
- ROM file upload UI (user provides their own Emerald ROM)
- Game renders to canvas, controls work, save states work

### Phase 2 — Memory Reading Layer
- `src/memory/reader.ts` — typed interface over mGBA WASM memory API
- Map and validate the key EWRAM addresses against a known Emerald ROM (use sha1 in `rom.sha1` from pokeemerald to verify ROM version)
- Read `gSaveBlock1Ptr`, `gSaveBlock2Ptr`, `gPlayerParty` at 1Hz for game state
- Read dialogue state flag at 60fps (frame hook)

### Phase 3 — Dialogue Detection
- `src/memory/dialogue-detector.ts`
- Frame-by-frame polling of script context state
- Debounce: only fire on rising edge (dialogue box just opened)
- Cache last NPC id to avoid duplicate calls for same dialogue

### Phase 4 — Claude Integration
- `src/ai/claude-client.ts` — API wrapper (user provides key, stored in localStorage)
- `src/ai/context-builder.ts` — assembles `DialogueContext` from current memory reads
- `src/ai/npc-registry.ts` — NPC personality definitions
- `src/ai/text-encoder.ts` — Claude response → Gen III charset bytes, with line splitting

### Phase 5 — Memory Write & Timing
- Pause frame advance during API call (mGBA WASM supports step/pause)
- Write encoded bytes to text buffer address
- Resume emulator — game renders AI text through its own system
- Handle timeout (>3s): fall back to original vanilla dialogue

### Phase 6 — Battle AI Layer
- Detect battle state via `gMain.callback1` pointer pointing to battle loop
- Read opponent's visible data (species, moves used, HP %)
- Surface Claude analysis in a slim HUD overlay (acceptable here — battle UI has no spare text space)
- Suggest optimal move with brief reasoning

---

## File Structure

```
src/
├── emulator/
│   ├── mgba-init.ts          # mGBA WASM bootstrap (port from gbajs3)
│   ├── emulator-controls.ts  # button mapping, pause/resume
│   └── canvas-renderer.tsx   # React component for game canvas
├── memory/
│   ├── addresses.ts          # Emerald EWRAM/IWRAM address constants
│   ├── reader.ts             # Typed memory read interface
│   ├── structs.ts            # TypeScript types mirroring C structs
│   ├── dialogue-detector.ts  # Frame hook, rising-edge detection
│   └── pokemon-decoder.ts    # Decode Pokemon data structs from memory
├── ai/
│   ├── claude-client.ts      # Claude API calls
│   ├── context-builder.ts    # Game state → DialogueContext
│   ├── npc-registry.ts       # NPC id → personality map
│   ├── text-encoder.ts       # Claude response → Gen III bytes
│   └── prompts.ts            # System prompt templates
├── ui/
│   ├── RomLoader.tsx         # ROM file upload + SHA1 validation
│   ├── ApiKeySetup.tsx       # Claude API key input
│   ├── BattleHUD.tsx         # Battle AI overlay
│   └── DebugPanel.tsx        # Dev-only memory viewer
└── App.tsx
```

---

## Legal / ROM Handling

- App never distributes or hosts ROM files
- User loads their own ROM via file picker (stored in browser only, IndexedDB or memory)
- SHA1 is validated against `pokeemerald/rom.sha1` (Emerald US v1.0) to ensure address compatibility
- If ROM SHA1 doesn't match, warn user that memory addresses may be incorrect

---

## Open Questions / Risks

| Risk | Mitigation |
|---|---|
| EWRAM addresses shift between game versions | SHA1 validate ROM on load, only support US v1.0 |
| Dialogue detection misses edge cases (cutscenes, tutorials) | Allowlist-based: only intercept standard `msgbox` events, skip scripted sequences |
| Claude response latency (1-3s) creates noticeable pause | Show a subtle animated "..." in dialogue box during API call; fall back to vanilla if >3s |
| Gen III character encoding gaps (Claude outputs emoji, etc.) | Strip or transliterate unknown characters in `text-encoder.ts` |
| mGBA WASM frame hook API | Study `gbajs3/src/` — thenick775 has already solved this; reuse patterns |
| Battle AI has no inline text space | Battle HUD overlay is acceptable — focus Phase 1-5 on overworld dialogue |

---

## Success Criteria

- [ ] Pokemon Emerald runs in browser, playable at full speed
- [ ] NPC dialogue boxes show AI-generated text with no visual difference from vanilla
- [ ] Game state (team, badges, location) is accurately read and injected into every prompt
- [ ] Each unique NPC has a consistent personality across interactions
- [ ] Fallback to vanilla dialogue if API call fails or times out
- [ ] ROM is never stored or transmitted outside the user's browser
