# E2E Eval Loop (Live ROM + AI Judge)

This loop drives the real browser app, runs deterministic actions, captures runtime artifacts, and judges pass/fail.

## Manual play mode (non-eval)

- Manual app usage is isolated from eval mode.
- Eval mode is only active when the URL includes `?e2e=1`.
- Legacy persisted storage flags do not enable eval mode.

When loading a ROM in the app, you must choose:
- `Continue Save`
- `New Game (Reset Save)`
- `Cancel`

`New Game` reset scope is limited to the active ROM's save/autosave:
- `/data/saves/<romBase>.sav`
- `/autosave/<romBase>_auto.ss`

Global save states are untouched unless explicitly requested by internal APIs.

## One-time setup

1. Install dependencies:

```bash
npm install
```

2. Install Playwright Chromium:

```bash
npx playwright install chromium
```

## Required environment

```bash
export ANTHROPIC_API_KEY="sk-ant-..."
export E2E_ROM_PATH="/absolute/path/to/Pokemon - Emerald Version (USA, Europe).gba"
```

Optional seed save (recommended for deterministic runs):

```bash
export E2E_SAVE_PATH="/absolute/path/to/seed.sav"
```

Optional start mode (defaults to `continue` when `E2E_SAVE_PATH` is set; otherwise `new`):

```bash
export E2E_START_MODE="continue"
```

Optional scripted action route:

```bash
export E2E_ACTIONS_PATH="/absolute/path/to/actions.json"
```

## Run commands

Run full live E2E + judge:

```bash
npm run eval:e2e:full
```

Run only playthrough capture:

```bash
npm run eval:e2e:run
```

Judge an existing run:

```bash
npm run eval:e2e:judge -- --runId <runId>
```

## Output artifacts

Each run writes to:

```text
experiments/e2e/<runId>/
```

Artifacts include:
- `timeline.jsonl`
- `dialogue-traces.jsonl`
- `run-summary.json`
- `judge.json`
- `judge-report.md`
- `screenshots/*.png`

## Speed policy

In E2E mode, adaptive speed is enabled:
- Overworld: `8x`
- Battle: `4x`
- Dialogue and injection windows: `1x`

You can override from the bridge in custom scripts via `setSpeedMultiplier`, then re-enable adaptive speed with `setAdaptiveSpeedEnabled(true)`.

## Default eval route behavior

The built-in route is deterministic and interaction-biased:
- title bootstrap (`START`/`A`)
- movement toward early NPC-adjacent positions
- repeated `A` interaction cycles
- short exploratory loops with periodic screenshots

Pass `--actions` / `E2E_ACTIONS_PATH` to override with a custom script.
