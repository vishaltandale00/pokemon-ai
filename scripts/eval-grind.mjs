#!/usr/bin/env node
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

import { parseCliArgs, runFull } from './eval-lib.mjs';

function parseBoolean(value, fallback = false) {
  if (typeof value === 'boolean') return value;
  if (typeof value !== 'string') return fallback;
  return ['1', 'true', 'yes', 'y', 'on'].includes(value.toLowerCase());
}

function parseNumber(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return n;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const options = parseCliArgs();
const dataset = typeof options.dataset === 'string' ? options.dataset : 'recorded-v2';
const hours = parseNumber(options.hours, 4);
const pauseMs = parseNumber(options.pauseMs, 300000);
const defaultMaxCycles = Math.max(1, Math.ceil((hours * 60 * 60 * 1000) / Math.max(pauseMs, 1000)));
const maxCycles = options.maxCycles ? parseNumber(options.maxCycles, defaultMaxCycles) : defaultMaxCycles;
const maxEvents = options.maxEvents ? parseNumber(options.maxEvents, 20) : 20;
const keepGoing = parseBoolean(options.keepGoing, true);
const offline = options.offline ?? (!process.env.ANTHROPIC_API_KEY ? 'true' : 'false');
const reuseBranch = options.reuseBranch ?? 'true';
const commitSnapshot = options.commitSnapshot ?? 'false';
const commitArtifacts = options.commitArtifacts ?? 'false';

const now = new Date();
const stamp = now.toISOString().replace(/[:.]/g, '-');
const deadlineMs = Date.now() + hours * 60 * 60 * 1000;
const grindDir = path.join(process.cwd(), 'experiments', 'grind');
const sessionId = `grind-${stamp}`;
const sessionLog = path.join(grindDir, `${sessionId}.jsonl`);

mkdirSync(grindDir, { recursive: true });

let stopRequested = false;
process.on('SIGINT', () => {
  stopRequested = true;
  console.log('[eval:grind] SIGINT received, stopping after current cycle');
});
process.on('SIGTERM', () => {
  stopRequested = true;
  console.log('[eval:grind] SIGTERM received, stopping after current cycle');
});

function logEvent(event) {
  const payload = {
    timestamp: new Date().toISOString(),
    ...event,
  };
  appendFileSync(sessionLog, `${JSON.stringify(payload)}\n`, 'utf8');
}

const startEvent = {
  type: 'start',
  sessionId,
  dataset,
  hours,
  maxCycles: Number.isFinite(maxCycles) ? maxCycles : null,
  pauseMs,
  keepGoing,
  offline: parseBoolean(offline, false),
  reuseBranch: parseBoolean(reuseBranch, true),
  maxEvents,
  commitSnapshot: parseBoolean(commitSnapshot, false),
  commitArtifacts: parseBoolean(commitArtifacts, false),
  cwd: process.cwd(),
  log: sessionLog,
};

logEvent(startEvent);
console.log(
  `[eval:grind] session=${sessionId} dataset=${dataset} hours=${hours} log=${sessionLog}`,
);

let cycle = 0;
let succeeded = 0;
let failed = 0;
let lastRunId = null;

while (!stopRequested && Date.now() < deadlineMs && cycle < maxCycles) {
  cycle += 1;
  const cycleStarted = Date.now();

  try {
    const result = await runFull({
      dataset,
      judge: options.judge,
      engine: options.engine,
      maxEvents,
      offline,
      reuseBranch,
      commitSnapshot,
      commitArtifacts,
    });
    succeeded += 1;
    lastRunId = result.runId;
    const durationSec = Number(((Date.now() - cycleStarted) / 1000).toFixed(2));
    logEvent({
      type: 'cycle_success',
      cycle,
      runId: result.runId,
      durationSec,
    });
    console.log(`[eval:grind] cycle=${cycle} run=${result.runId} duration=${durationSec}s`);
  } catch (error) {
    failed += 1;
    const durationSec = Number(((Date.now() - cycleStarted) / 1000).toFixed(2));
    const message = error instanceof Error ? error.message : String(error);
    logEvent({
      type: 'cycle_error',
      cycle,
      durationSec,
      error: message,
    });
    console.error(`[eval:grind] cycle=${cycle} failed after ${durationSec}s: ${message}`);
    if (!keepGoing) break;
  }

  if (stopRequested || Date.now() >= deadlineMs || cycle >= maxCycles) break;
  await sleep(pauseMs);
}

const finishedEvent = {
  type: 'finish',
  sessionId,
  cycles: cycle,
  succeeded,
  failed,
  lastRunId,
  endedAt: new Date().toISOString(),
  reason: stopRequested
    ? 'signal'
    : Date.now() >= deadlineMs
      ? 'deadline'
      : cycle >= maxCycles
        ? 'max_cycles'
        : 'completed',
};

logEvent(finishedEvent);
console.log(
  `[eval:grind] done cycles=${cycle} succeeded=${succeeded} failed=${failed} lastRun=${lastRunId ?? 'none'}`,
);
