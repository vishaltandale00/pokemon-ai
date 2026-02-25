#!/usr/bin/env node
import { fileURLToPath } from 'node:url';

import { runE2E } from './e2e-run.mjs';
import { runE2EJudge } from './e2e-judge.mjs';

function parseArgs(argv = process.argv.slice(2)) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) {
      out[key] = true;
      continue;
    }
    out[key] = next;
    i += 1;
  }
  return out;
}

function isKnownHeadlessMgbaFailure(error) {
  const text = error instanceof Error ? `${error.message}\n${error.stack || ''}` : String(error);
  return /function signature mismatch/i.test(text)
    || /Timed out waiting for 12 frame\(s\)\. Current=0 target=12/i.test(text);
}

export async function runE2EFull(options = {}) {
  const headedExplicit = Object.prototype.hasOwnProperty.call(options, 'headed');
  let runResult;
  try {
    runResult = await runE2E(options);
  } catch (error) {
    if (headedExplicit || !isKnownHeadlessMgbaFailure(error)) {
      throw error;
    }
    console.warn('[eval:e2e:full] Headless mGBA startup failed; retrying with headed mode.');
    runResult = await runE2E({
      ...options,
      headed: true,
    });
  }
  const judgeResult = await runE2EJudge({
    ...options,
    runId: runResult.runId,
  });

  return {
    runId: runResult.runId,
    runSummary: runResult.runSummary,
    judge: judgeResult,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const options = parseArgs();
  runE2EFull(options)
    .then((result) => {
      console.log(
        `[eval:e2e:full] run=${result.runId} verdict=${result.judge.finalVerdict} gate=${result.judge.gatePass ? 'pass' : 'fail'}`,
      );
      if (!result.judge.gatePass) {
        process.exitCode = 2;
      }
    })
    .catch((error) => {
      console.error(`[eval:e2e:full] ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    });
}
