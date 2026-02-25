#!/usr/bin/env node
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = process.cwd();
const E2E_ROOT = path.join(PROJECT_ROOT, 'experiments', 'e2e');
const ANTHROPIC_BASE_URL = process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com';
const DEFAULT_JUDGE_MODEL = process.env.E2E_JUDGE_MODEL || 'claude-sonnet-4-20250514';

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

function parseBoolean(value, fallback = false) {
  if (typeof value === 'boolean') return value;
  if (typeof value !== 'string') return fallback;
  return ['1', 'true', 'yes', 'y', 'on'].includes(value.toLowerCase());
}

function readJson(filePath, fallback = null) {
  if (!existsSync(filePath)) return fallback;
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function readJsonl(filePath) {
  if (!existsSync(filePath)) return [];
  const raw = readFileSync(filePath, 'utf8');
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return { type: 'parse_error', raw: line };
      }
    });
}

function writeJson(filePath, value) {
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function findLatestRunId() {
  if (!existsSync(E2E_ROOT)) return null;
  const entries = readdirSync(E2E_ROOT, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  if (entries.length === 0) return null;
  return entries[entries.length - 1];
}

function countByType(events) {
  const counts = {};
  for (const event of events) {
    const type = typeof event?.type === 'string' ? event.type : 'unknown';
    counts[type] = (counts[type] || 0) + 1;
  }
  return counts;
}

function safeRate(numerator, denominator) {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) return 0;
  return Number((numerator / denominator).toFixed(6));
}

function sampleTraceLines(traces, maxItems = 10) {
  return traces.slice(0, maxItems).map((trace) => ({
    eventId: trace.eventId,
    sourceText: trace.sourceText,
    generatedText: trace.generatedText,
    llmError: Boolean(trace?.pipeline?.llmError),
    usedFallbackSource: Boolean(trace?.pipeline?.usedGarbledFallback),
    latencyMs: Number(trace?.pipeline?.latencyMs ?? 0),
  }));
}

function heuristicVerdict(metrics, hardFailures) {
  if (hardFailures.length > 0) {
    return {
      verdict: 'fail',
      confidence: 0.99,
      summary: 'Hard-fail conditions were triggered during E2E run.',
      findings: hardFailures,
    };
  }

  const warnings = [];
  if (metrics.frameCount < 600) warnings.push('Low frame progression for the requested run window.');
  if (metrics.dialogueOpens < 1 && metrics.battleEvents < 1) warnings.push('No dialogue or battle triggers observed.');
  if (metrics.dialogueWrites < 1 && metrics.battleEvents < 1) warnings.push('No AI text/injection signals observed.');
  if (metrics.dialogueOpens > 0 && metrics.triggerConversionRate < 0.2) warnings.push('Low dialogue trigger conversion rate.');
  if (metrics.llmErrorRate > 0.25) warnings.push('High LLM error rate in dialogue traces.');

  const verdict = warnings.length > 2 ? 'fail' : 'pass';
  return {
    verdict,
    confidence: verdict === 'pass' ? 0.72 : 0.78,
    summary:
      verdict === 'pass'
        ? 'Core E2E signals indicate runtime stability and AI activity.'
        : 'E2E signals indicate unstable runtime triggering or generation reliability.',
    findings: warnings,
  };
}

function parseFirstJsonObject(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error('Judge response did not contain a JSON object');
  }
  return JSON.parse(text.slice(start, end + 1));
}

function loadPngAsBase64(filePath) {
  const bytes = readFileSync(filePath);
  return bytes.toString('base64');
}

async function callAnthropicJudge({ apiKey, model, prompt, screenshotPaths }) {
  const content = [{ type: 'text', text: prompt }];

  for (const screenshotPath of screenshotPaths.slice(0, 2)) {
    if (!existsSync(screenshotPath)) continue;
    content.push({
      type: 'image',
      source: {
        type: 'base64',
        media_type: 'image/png',
        data: loadPngAsBase64(screenshotPath),
      },
    });
  }

  const response = await fetch(`${ANTHROPIC_BASE_URL}/v1/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model,
      max_tokens: 700,
      temperature: 0,
      system: 'You are a strict E2E quality gate for a Pokemon Emerald AI runtime. Return JSON only.',
      messages: [
        {
          role: 'user',
          content,
        },
      ],
    }),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`Anthropic API ${response.status}: ${body.slice(0, 220)}`);
  }

  const payload = await response.json();
  const text = payload?.content?.[0]?.text;
  if (typeof text !== 'string') {
    throw new Error('Judge response missing content text');
  }

  return parseFirstJsonObject(text);
}

export async function runE2EJudge(options = {}) {
  const runId =
    typeof options.runId === 'string'
      ? options.runId
      : (findLatestRunId() || '');
  if (!runId) {
    throw new Error('Missing runId and no E2E runs found in experiments/e2e');
  }

  const runDir = path.join(E2E_ROOT, runId);
  if (!existsSync(runDir)) {
    throw new Error(`Run directory not found: ${runDir}`);
  }

  const timeline = readJsonl(path.join(runDir, 'timeline.jsonl'));
  const traces = readJsonl(path.join(runDir, 'dialogue-traces.jsonl'));
  const runSummary = readJson(path.join(runDir, 'run-summary.json'), {});
  const pageErrors = readJson(path.join(runDir, 'page-errors.json'), []);

  const counts = countByType(timeline);

  const dialogueOpens = (counts.dialogue_opened || 0) + (counts.detector_dialogue_opened || 0);
  const dialogueWrites = counts.pipeline_text_written || 0;
  const llmErrorsFromTimeline = counts.pipeline_llm_error || 0;
  const llmErrorsFromTraces = traces.filter((trace) => trace?.pipeline?.llmError).length;
  const llmErrors = Math.max(llmErrorsFromTimeline, llmErrorsFromTraces);

  const metrics = {
    totalTimelineEvents: timeline.length,
    dialogueOpens,
    dialogueWrites,
    battleEvents: (counts.battle_event || 0) + (counts.battle_entered || 0) + (counts.battle_exited || 0),
    traceCount: traces.length,
    llmErrors,
    llmErrorRate: safeRate(llmErrors, Math.max(1, traces.length)),
    triggerConversionRate: safeRate(dialogueWrites, Math.max(1, dialogueOpens)),
    readGameStateFailures: counts.read_game_state_failed || 0,
    consoleErrors: Number(runSummary?.consoleErrorCount ?? 0),
    pageErrors: Array.isArray(pageErrors) ? pageErrors.length : 0,
    frameCount: Number(runSummary?.finalSnapshot?.frameCount ?? 0),
  };

  const hardFailures = [];
  if ((counts.memory_calibration_failed || 0) > 0) {
    hardFailures.push('Memory calibration failed during E2E execution.');
  }
  if ((counts.emulator_init_error || 0) > 0) {
    hardFailures.push('Emulator initialization error was recorded.');
  }
  if (metrics.frameCount <= 0) {
    hardFailures.push('No frame progression was observed.');
  }
  if (metrics.pageErrors > 0) {
    hardFailures.push('Browser page errors were recorded during run.');
  }
  if (metrics.dialogueWrites <= 0 && metrics.battleEvents <= 0) {
    hardFailures.push('No dialogue injections or battle AI events were observed.');
  }

  const heuristic = heuristicVerdict(metrics, hardFailures);

  const offline = parseBoolean(options.offline ?? process.env.E2E_OFFLINE, false);
  const apiKey = process.env.ANTHROPIC_API_KEY || process.env.VITE_ANTHROPIC_API_KEY || '';

  let aiJudge = {
    used: false,
    verdict: null,
    confidence: null,
    summary: '',
    findings: [],
    error: null,
  };

  if (!offline && apiKey) {
    const screenshots = Array.isArray(runSummary?.screenshots) ? runSummary.screenshots : [];
    const screenshotPaths = screenshots.map((name) => path.join(runDir, 'screenshots', name));

    const prompt = [
      'Evaluate this Pokemon AI runtime E2E run and return strict JSON:',
      '{',
      '  "verdict": "pass" | "fail",',
      '  "confidence": number,',
      '  "summary": string,',
      '  "findings": string[],',
      '  "scores": {',
      '    "stability": number,',
      '    "triggering": number,',
      '    "injection_quality": number',
      '  }',
      '}',
      '',
      'Evaluation rule: pass if runtime is stable and at least one AI activity channel is working:',
      '- dialogue injection writes, OR',
      '- battle AI / battle narration events with visible generated text.',
      '',
      'Hard failures from runtime gate (already detected):',
      JSON.stringify(hardFailures),
      '',
      'Metrics:',
      JSON.stringify(metrics, null, 2),
      '',
      'Timeline counts:',
      JSON.stringify(counts, null, 2),
      '',
      'Sample dialogue traces:',
      JSON.stringify(sampleTraceLines(traces, 12), null, 2),
    ].join('\n');

    try {
      const judged = await callAnthropicJudge({
        apiKey,
        model: typeof options.judge === 'string' ? options.judge : DEFAULT_JUDGE_MODEL,
        prompt,
        screenshotPaths,
      });

      aiJudge = {
        used: true,
        verdict: judged?.verdict === 'pass' ? 'pass' : 'fail',
        confidence: Number.isFinite(Number(judged?.confidence)) ? Number(judged.confidence) : null,
        summary: typeof judged?.summary === 'string' ? judged.summary : '',
        findings: Array.isArray(judged?.findings) ? judged.findings.map(String) : [],
        scores: judged?.scores ?? null,
        error: null,
      };
    } catch (error) {
      aiJudge = {
        used: true,
        verdict: null,
        confidence: null,
        summary: '',
        findings: [],
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  const finalVerdict = hardFailures.length > 0
    ? 'fail'
    : (aiJudge.verdict === 'pass' || heuristic.verdict === 'pass')
      ? 'pass'
      : 'fail';

  const judgeOutput = {
    runId,
    runDir,
    evaluatedAt: new Date().toISOString(),
    metrics,
    hardFailures,
    heuristic,
    aiJudge,
    finalVerdict,
    gatePass: finalVerdict === 'pass',
  };

  writeJson(path.join(runDir, 'judge.json'), judgeOutput);

  const report = [
    `# E2E Judge Report: ${runId}`,
    '',
    `- Final verdict: **${judgeOutput.finalVerdict.toUpperCase()}**`,
    `- Gate pass: **${judgeOutput.gatePass ? 'YES' : 'NO'}**`,
    `- Dialogue opens: ${metrics.dialogueOpens}`,
    `- Dialogue writes: ${metrics.dialogueWrites}`,
    `- Trigger conversion rate: ${metrics.triggerConversionRate.toFixed(3)}`,
    `- LLM error rate: ${metrics.llmErrorRate.toFixed(3)}`,
    '',
    '## Hard Failures',
    ...(hardFailures.length ? hardFailures.map((line) => `- ${line}`) : ['- none']),
    '',
    '## Heuristic Summary',
    `- Verdict: ${heuristic.verdict}`,
    `- Confidence: ${heuristic.confidence}`,
    `- Summary: ${heuristic.summary}`,
    ...(heuristic.findings.length ? heuristic.findings.map((line) => `- ${line}`) : ['- none']),
    '',
    '## AI Judge',
    `- Used: ${aiJudge.used ? 'yes' : 'no'}`,
    `- Verdict: ${aiJudge.verdict || 'n/a'}`,
    `- Confidence: ${aiJudge.confidence ?? 'n/a'}`,
    `- Error: ${aiJudge.error || 'none'}`,
    `- Summary: ${aiJudge.summary || 'n/a'}`,
    ...(Array.isArray(aiJudge.findings) && aiJudge.findings.length
      ? aiJudge.findings.map((line) => `- ${line}`)
      : ['- no findings']),
    '',
  ].join('\n');

  writeFileSync(path.join(runDir, 'judge-report.md'), report, 'utf8');

  return judgeOutput;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const options = parseArgs();
  runE2EJudge(options)
    .then((result) => {
      console.log(`[eval:e2e:judge] run=${result.runId} verdict=${result.finalVerdict} gate=${result.gatePass ? 'pass' : 'fail'}`);
      if (!result.gatePass) {
        process.exitCode = 2;
      }
    })
    .catch((error) => {
      console.error(`[eval:e2e:judge] ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    });
}
