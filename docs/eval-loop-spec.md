# Manual Local Eval/Tuning Loop

This project provides a manual, laptop-run evaluation and tuning loop for NPC dialogue quality.

## Requirements

- `ANTHROPIC_API_KEY` exported in your shell.
- Recorded dataset JSONL under `experiments/datasets/`.
- Run commands from the `pokemon-ai` directory.

## Commands

- `npm run eval:capture -- --dataset recorded-v1 --runId <id>`
- `npm run eval:score -- --runId <id> --judge claude-sonnet-4-20250514`
- `npm run eval:tune -- --runId <id> --engine dspy`
- `npm run eval:autopatch -- --runId <id>`
- `npm run eval:report -- --runId <id>`
- `npm run eval:full -- --dataset recorded-v1`

## Behavior

- No scheduler or nightly execution.
- One run lock at a time (`experiments/.run.lock`).
- All output written to `experiments/<runId>/`.
- Auto-applied changes are committed to an experiment branch only.

## Artifact Layout

- `episode.jsonl`
- `baseline.judge.jsonl`
- `baseline.aggregate.json`
- `candidates/<candidateId>/episode.jsonl`
- `candidates/<candidateId>/judge.jsonl`
- `candidates/<candidateId>/aggregate.json`
- `winner.json`
- `report.json`
- `report.md`

## Notes

- The `eval:tune` command currently runs a DSPy-style candidate loop in Node.
- Prompt and generation parameter candidates are evaluated and gate-checked before autopatch.
