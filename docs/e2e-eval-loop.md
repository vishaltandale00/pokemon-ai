# E2E Eval Loop (Live ROM + AI Judge)

This loop drives the real browser app, runs deterministic actions, captures runtime artifacts, and judges pass/fail.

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
