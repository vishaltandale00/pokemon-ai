# Pokemon AI (Pokemon Emerald)

Browser-based Pokemon Emerald play with live AI narration/actions plus deterministic E2E eval loops.

## Setup

```bash
npm install
npx playwright install chromium
```

Start dev server:

```bash
npm run dev
```

## Manual Play Flow

1. Open the app and provide your Anthropic key (or set `VITE_ANTHROPIC_API_KEY`).
2. Select your ROM file.
3. Choose one start mode:
   - `Continue Save`: keep the ROM's existing `.sav` and autosave.
   - `New Game (Reset Save)`: clears only this ROM's `.sav` and autosave, then boots fresh.
   - `Cancel`: returns to ROM picker without loading.

AI starts enabled by default. Toggle during play with `F1`.

## Calibration Mismatch Troubleshooting

Symptoms of a wrong RAM window selection:

- Garbled trainer name in debug panel (for example `À Ó Ó`).
- `Battle: YES` while you are visibly in overworld.
- Party shown as empty or impossible values after you already have a starter.

Current behavior is fail-fast: if startup coherence checks fail after retry, AI bootstrap is stopped and the app shows:

- `Memory calibration mismatch. Wrong RAM window selected. Reload ROM/save.`

Recovery steps:

1. Reload ROM and pick the correct start mode (`Continue Save` vs `New Game`).
2. Hard-refresh the page and reload ROM again.
3. Verify you are using Pokemon Emerald US-compatible ROM/save pair.

## Save Behavior

- Save identity is ROM base filename.
- Save path: `/data/saves/<romBase>.sav`
- Autosave path: `/autosave/<romBase>_auto.ss`
- `New Game` does not clear global save states unless explicitly requested by internal APIs.

## E2E Eval Isolation

- Eval mode is explicit and URL-scoped: `?e2e=1`.
- Manual sessions do not inherit eval mode from persisted storage.
- Eval scripts set run-id and API key through the E2E bridge for the current run lifecycle.

## Eval Commands

Run full live E2E + judge:

```bash
npm run eval:e2e:full
```

Run capture only:

```bash
npm run eval:e2e:run
```

Key env vars:

- `E2E_ROM_PATH`: absolute path to `.gba`
- `E2E_SAVE_PATH`: optional seed `.sav` (used with `continue`)
- `E2E_START_MODE`: optional `continue` or `new` (default: `continue` when `E2E_SAVE_PATH` is set, otherwise `new`)
- `E2E_ACTIONS_PATH`: optional action script override
- `ANTHROPIC_API_KEY`: API key used by app and judge
