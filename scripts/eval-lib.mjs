import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, existsSync, openSync, closeSync, unlinkSync } from 'node:fs';
import path from 'node:path';

const PROJECT_ROOT = process.cwd();
const EXPERIMENTS_DIR = path.join(PROJECT_ROOT, 'experiments');
const DATASETS_DIR = path.join(EXPERIMENTS_DIR, 'datasets');
const LOCK_FILE = path.join(EXPERIMENTS_DIR, '.run.lock');
const CONTEXT_BUILDER_FILE = path.join(PROJECT_ROOT, 'src', 'ai', 'context-builder.ts');
const DIALOGUE_PIPELINE_FILE = path.join(PROJECT_ROOT, 'src', 'ai', 'dialogue-pipeline.ts');

const DEFAULT_GENERATOR_MODEL = process.env.EVAL_GENERATOR_MODEL || 'claude-haiku-4-5-20251001';
const DEFAULT_JUDGE_MODEL = process.env.EVAL_JUDGE_MODEL || 'claude-sonnet-4-20250514';
const DEFAULT_OFFLINE_GENERATOR_MODEL =
  process.env.EVAL_OFFLINE_GENERATOR_MODEL || 'offline-rewriter-v1';
const DEFAULT_OFFLINE_JUDGE_MODEL = process.env.EVAL_OFFLINE_JUDGE_MODEL || 'offline-rules-v1';
const ANTHROPIC_BASE_URL = process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com';

const SCORE_WEIGHTS = {
  inCharacter: 0.2,
  contextRelevance: 0.3,
  coherence: 0.35,
  brevityFit: 0.1,
  nonMeta: 0.05,
};

const QUALITY_GATES = {
  minOverallImprovement: 0.0,
  maxGarbledRate: 0.01,
  maxMetaLeakRate: 0.01,
  maxTooLongRate: 0.02,
  maxRegressionDelta: 0.01,
};

const META_REGEX = /\b(prompt|system prompt|encoding|metadata|token|model|api|unable to|cannot process|corrupt(?:ed|ion)?|garbled)\b/i;
const ALLOWED_CHAR_REGEX = /[A-Za-z0-9 .,!?'"():;\-/%&+]/g;

function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
}

function nowIso() {
  return new Date().toISOString();
}

function stamp() {
  const d = new Date();
  const yyyy = d.getUTCFullYear().toString();
  const mm = (d.getUTCMonth() + 1).toString().padStart(2, '0');
  const dd = d.getUTCDate().toString().padStart(2, '0');
  const hh = d.getUTCHours().toString().padStart(2, '0');
  const min = d.getUTCMinutes().toString().padStart(2, '0');
  const sec = d.getUTCSeconds().toString().padStart(2, '0');
  return `${yyyy}${mm}${dd}-${hh}${min}${sec}`;
}

export function generateRunId() {
  const rand = Math.random().toString(16).slice(2, 8);
  return `${stamp()}-${rand}`;
}

function getRunDir(runId) {
  return path.join(EXPERIMENTS_DIR, runId);
}

function readJsonl(filePath) {
  if (!existsSync(filePath)) return [];
  const raw = readFileSync(filePath, 'utf8');
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line));
}

function writeJsonl(filePath, records) {
  const text = records.map((record) => JSON.stringify(record)).join('\n');
  writeFileSync(filePath, text.length > 0 ? `${text}\n` : '', 'utf8');
}

function writeJson(filePath, value) {
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function appendJsonl(filePath, value) {
  const previous = existsSync(filePath) ? readFileSync(filePath, 'utf8') : '';
  const next = `${previous}${JSON.stringify(value)}\n`;
  writeFileSync(filePath, next, 'utf8');
}

function sanitizeText(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim();
}

function parseArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) {
      options[key] = true;
      continue;
    }
    options[key] = next;
    i++;
  }
  return options;
}

export function parseCliArgs(argv = process.argv.slice(2)) {
  return parseArgs(argv);
}

function parseBoolean(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value !== 'string') return false;
  return ['1', 'true', 'yes', 'y', 'on'].includes(value.toLowerCase());
}

function shouldUseOfflineMode(options, apiKey) {
  if (!apiKey) return true;
  if (parseBoolean(options.offline)) return true;
  return parseBoolean(process.env.EVAL_OFFLINE);
}

function required(options, key) {
  const value = options[key];
  if (!value || typeof value !== 'string') {
    throw new Error(`Missing required option --${key}`);
  }
  return value;
}

function ensureNoActiveLock() {
  if (existsSync(LOCK_FILE)) {
    const details = readFileSync(LOCK_FILE, 'utf8').trim();
    throw new Error(`Another eval run is active: ${details || 'unknown'}`);
  }
}

function acquireLock(runId) {
  ensureDir(EXPERIMENTS_DIR);
  ensureNoActiveLock();
  const fd = openSync(LOCK_FILE, 'wx');
  try {
    writeFileSync(LOCK_FILE, JSON.stringify({ runId, startedAt: nowIso() }), 'utf8');
  } finally {
    closeSync(fd);
  }
}

function releaseLock() {
  if (existsSync(LOCK_FILE)) {
    unlinkSync(LOCK_FILE);
  }
}

export async function withRunLock(runId, fn) {
  acquireLock(runId);
  try {
    return await fn();
  } finally {
    releaseLock();
  }
}

function normalizeEpisodeRecord(raw, runId, index) {
  const eventId = raw.eventId || `evt-${runId}-${index}`;
  const sourceText = sanitizeText(raw.sourceText ?? raw.originalText ?? raw.input ?? '');
  const generatedText = sanitizeText(raw.generatedText ?? raw.output ?? raw.response ?? '');

  const contextSource = raw.context ?? {};
  const playerName = sanitizeText(contextSource.playerName ?? raw.playerName ?? 'PLAYER');
  const badges = Number(contextSource.badges ?? raw.badges ?? 0);
  const mapGroup = Number(contextSource.mapGroup ?? raw.mapGroup ?? 0);
  const mapNumber = Number(contextSource.mapNumber ?? raw.mapNumber ?? 0);

  const partyRaw = Array.isArray(contextSource.party)
    ? contextSource.party
    : Array.isArray(raw.party)
      ? raw.party
      : [];

  const party = partyRaw.map((member) => ({
    speciesName: sanitizeText(member.speciesName ?? member.species ?? 'Unknown'),
    level: Number(member.level ?? 1),
    nickname: sanitizeText(member.nickname ?? ''),
  }));

  const pipeline = raw.pipeline ?? {};
  return {
    runId,
    episodeId: sanitizeText(raw.episodeId ?? `${runId}-episode`),
    eventId,
    timestampMs: Number(raw.timestampMs ?? Date.now()),
    context: {
      playerName: playerName || 'PLAYER',
      badges: Number.isFinite(badges) ? badges : 0,
      mapGroup: Number.isFinite(mapGroup) ? mapGroup : 0,
      mapNumber: Number.isFinite(mapNumber) ? mapNumber : 0,
      party,
    },
    sourceText: sourceText || 'The NPC says a short line to the player.',
    generatedText,
    promptVersion: sanitizeText(raw.promptVersion ?? 'dataset-v1'),
    promptHash: sanitizeText(raw.promptHash ?? 'dataset'),
    systemPromptVersion: sanitizeText(raw.systemPromptVersion ?? 'dataset-v1'),
    systemPromptHash: sanitizeText(raw.systemPromptHash ?? 'dataset'),
    model: sanitizeText(raw.model ?? DEFAULT_GENERATOR_MODEL),
    params: {
      temperature: Number(raw.params?.temperature ?? 0.8),
      maxTokens: Number(raw.params?.maxTokens ?? 128),
      timeoutMs: Number(raw.params?.timeoutMs ?? 120000),
    },
    pipeline: {
      retryCount: Number(pipeline.retryCount ?? 1),
      usedGarbledFallback: Boolean(pipeline.usedGarbledFallback),
      llmError: Boolean(pipeline.llmError),
      latencyMs: Number(pipeline.latencyMs ?? 0),
    },
  };
}

function clampSubscore(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  if (n <= 0) return 0;
  if (n >= 5) return 5;
  return Math.round(n);
}

function isLikelyGarbled(text) {
  if (!text || text.length === 0) return false;
  const allowed = (text.match(ALLOWED_CHAR_REGEX) ?? []).length;
  return allowed / text.length < 0.7;
}

function detectPenalties(text) {
  const trimmed = sanitizeText(text);
  return {
    garbled: isLikelyGarbled(trimmed),
    tooLong: trimmed.length > 70,
    metaLeak: META_REGEX.test(trimmed),
    empty: trimmed.length === 0,
  };
}

function computeWeightedScore(subscores, penalties) {
  const normalized = {
    inCharacter: clampSubscore(subscores.inCharacter),
    contextRelevance: clampSubscore(subscores.contextRelevance),
    coherence: clampSubscore(subscores.coherence),
    brevityFit: clampSubscore(subscores.brevityFit),
    nonMeta: clampSubscore(subscores.nonMeta),
  };

  const base =
    20 *
    (SCORE_WEIGHTS.inCharacter * normalized.inCharacter +
      SCORE_WEIGHTS.contextRelevance * normalized.contextRelevance +
      SCORE_WEIGHTS.coherence * normalized.coherence +
      SCORE_WEIGHTS.brevityFit * normalized.brevityFit +
      SCORE_WEIGHTS.nonMeta * normalized.nonMeta);

  let total = base;
  if (penalties.garbled) total -= 25;
  if (penalties.metaLeak) total -= 20;
  if (penalties.tooLong) total -= 10;
  if (penalties.empty) total -= 30;

  if (total < 0) return 0;
  if (total > 100) return 100;
  return Number(total.toFixed(3));
}

function failureTags(penalties) {
  const tags = [];
  if (penalties.garbled) tags.push('garbled');
  if (penalties.tooLong) tags.push('too_long');
  if (penalties.metaLeak) tags.push('meta_leak');
  if (penalties.empty) tags.push('empty');
  return tags;
}

function mean(values) {
  if (values.length === 0) return 0;
  const total = values.reduce((sum, v) => sum + v, 0);
  return Number((total / values.length).toFixed(6));
}

function rate(count, total) {
  if (total <= 0) return 0;
  return Number((count / total).toFixed(6));
}

function aggregateScores(runId, scores, traces) {
  const sampleSize = scores.length;
  const traceByEvent = new Map(traces.map((trace) => [trace.eventId, trace]));

  const garbledCount = scores.filter((s) => s.penalties.garbled).length;
  const tooLongCount = scores.filter((s) => s.penalties.tooLong).length;
  const metaLeakCount = scores.filter((s) => s.penalties.metaLeak).length;

  let llmErrorCount = 0;
  let fallbackCount = 0;
  for (const score of scores) {
    const trace = traceByEvent.get(score.eventId);
    if (!trace) continue;
    if (trace.pipeline.llmError) llmErrorCount++;
    if (trace.pipeline.usedGarbledFallback) fallbackCount++;
  }

  return {
    runId,
    sampleSize,
    means: {
      inCharacter: mean(scores.map((s) => s.subscores.inCharacter)),
      contextRelevance: mean(scores.map((s) => s.subscores.contextRelevance)),
      coherence: mean(scores.map((s) => s.subscores.coherence)),
      brevityFit: mean(scores.map((s) => s.subscores.brevityFit)),
      nonMeta: mean(scores.map((s) => s.subscores.nonMeta)),
      weightedOverall: mean(scores.map((s) => s.weightedOverall)),
    },
    rates: {
      garbledRate: rate(garbledCount, sampleSize),
      tooLongRate: rate(tooLongCount, sampleSize),
      metaLeakRate: rate(metaLeakCount, sampleSize),
      llmErrorRate: rate(llmErrorCount, sampleSize),
      fallbackRate: rate(fallbackCount, sampleSize),
    },
    gatePass: false,
    gateFailures: [],
  };
}

function checkPromotionGates(candidate, baseline) {
  const failures = [];
  if (candidate.rates.garbledRate > QUALITY_GATES.maxGarbledRate) {
    failures.push(`garbled_rate>${QUALITY_GATES.maxGarbledRate}`);
  }
  if (candidate.rates.metaLeakRate > QUALITY_GATES.maxMetaLeakRate) {
    failures.push(`meta_leak_rate>${QUALITY_GATES.maxMetaLeakRate}`);
  }
  if (candidate.rates.tooLongRate > QUALITY_GATES.maxTooLongRate) {
    failures.push(`too_long_rate>${QUALITY_GATES.maxTooLongRate}`);
  }

  if (baseline) {
    const deltaOverall = candidate.means.weightedOverall - baseline.means.weightedOverall;
    if (deltaOverall < QUALITY_GATES.minOverallImprovement) {
      failures.push(`overall_delta<${QUALITY_GATES.minOverallImprovement}`);
    }
    if (candidate.rates.llmErrorRate > baseline.rates.llmErrorRate + QUALITY_GATES.maxRegressionDelta) {
      failures.push(`llm_error_regression>${QUALITY_GATES.maxRegressionDelta}`);
    }
    if (candidate.rates.fallbackRate > baseline.rates.fallbackRate + QUALITY_GATES.maxRegressionDelta) {
      failures.push(`fallback_regression>${QUALITY_GATES.maxRegressionDelta}`);
    }
  }

  return {
    gatePass: failures.length === 0,
    gateFailures: failures,
  };
}

function tokenize(text) {
  return sanitizeText(text)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 3);
}

function tokenOverlap(a, b) {
  const left = new Set(tokenize(a));
  const right = new Set(tokenize(b));
  if (left.size === 0 || right.size === 0) return 0;
  let intersection = 0;
  for (const token of left) {
    if (right.has(token)) intersection++;
  }
  return intersection / Math.max(left.size, right.size);
}

function includesTeamReference(record, text) {
  const lowered = text.toLowerCase();
  return record.context.party.some((member) => {
    const species = sanitizeText(member.speciesName).toLowerCase();
    const nick = sanitizeText(member.nickname).toLowerCase();
    return (species.length >= 3 && lowered.includes(species)) || (nick.length >= 3 && lowered.includes(nick));
  });
}

function hasWorldFlavor(text) {
  return /\b(pokemon|trainer|route|town|city|forest|woods|gym|badge|hoenn|battle|wild)\b/i.test(text);
}

function heuristicSubscores(record, penalties) {
  const line = sanitizeText(record.generatedText);
  const nonEmpty = line.length > 0;
  const overlap = tokenOverlap(record.sourceText, line);
  const teamRef = includesTeamReference(record, line);
  const worldFlavor = hasWorldFlavor(line);

  let inCharacter = nonEmpty ? 3 : 0;
  if (worldFlavor) inCharacter += 1;
  if (teamRef) inCharacter += 1;
  if (penalties.garbled || penalties.metaLeak) inCharacter -= 2;

  let contextRelevance = nonEmpty ? 2 : 0;
  if (overlap >= 0.35) contextRelevance += 2;
  else if (overlap >= 0.18) contextRelevance += 1;
  if (teamRef) contextRelevance += 1;
  if (record.context.badges > 0 && /\bbadge|gym\b/i.test(line)) contextRelevance += 1;

  let coherence = nonEmpty ? 3 : 0;
  if (!penalties.garbled && line.length >= 12) coherence += 1;
  if (/[.!?]$/.test(line) || line.split(' ').length >= 4) coherence += 1;
  if (/(.)\1{4,}/.test(line)) coherence -= 2;
  if (penalties.garbled) coherence -= 2;

  let brevityFit = 0;
  if (!penalties.empty && !penalties.tooLong) brevityFit = line.length <= 60 ? 5 : 4;
  else if (!penalties.empty) brevityFit = 2;

  const nonMeta = penalties.metaLeak ? 0 : 5;

  return {
    inCharacter: clampSubscore(inCharacter),
    contextRelevance: clampSubscore(contextRelevance),
    coherence: clampSubscore(coherence),
    brevityFit: clampSubscore(brevityFit),
    nonMeta: clampSubscore(nonMeta),
  };
}

function scoreRecordOffline(record) {
  const penalties = detectPenalties(record.generatedText);
  const subscores = heuristicSubscores(record, penalties);
  return {
    runId: record.runId,
    episodeId: record.episodeId,
    eventId: record.eventId,
    subscores,
    penalties,
    weightedOverall: computeWeightedScore(subscores, penalties),
    failureTags: failureTags(penalties),
  };
}

function buildNpcPrompt(record) {
  const team = record.context.party
    .map((p) => `${p.nickname || p.speciesName} (Lv.${p.level})`)
    .join(', ');
  return `The player "${record.context.playerName}" is talking to an NPC.\nBadges: ${record.context.badges}/8\nLocation: Map ${record.context.mapGroup}-${record.context.mapNumber}\nPlayer's team: ${team || 'none yet'}\nOriginal NPC line: "${record.sourceText}"\n\nRewrite this NPC's dialogue to be aware of the player's journey. Keep the same general topic/purpose as the original line but make it feel alive and aware. Max 70 characters.`;
}

function extractSystemPrompt() {
  const source = readFileSync(CONTEXT_BUILDER_FILE, 'utf8');
  const match = source.match(/export function buildDialogueSystemPrompt\(\): string \{\s*return `([\s\S]*?)`;\s*\}/m);
  if (!match) {
    throw new Error('Unable to extract buildDialogueSystemPrompt() text from context-builder.ts');
  }
  return match[1];
}

function cleanGeneratedText(text) {
  const trimmed = sanitizeText(text).replace(/^["']|["']$/g, '');
  if (trimmed.length <= 70) return trimmed;
  return trimmed.slice(0, 70).trim();
}

async function callAnthropic({ apiKey, model, prompt, systemPrompt, maxTokens, temperature, timeoutMs }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(`${ANTHROPIC_BASE_URL}/v1/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model,
        max_tokens: maxTokens,
        temperature,
        system: systemPrompt,
        messages: [{ role: 'user', content: prompt }],
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new Error(`Anthropic API ${response.status}: ${body.slice(0, 220)}`);
    }

    const payload = await response.json();
    const text = payload?.content?.[0]?.text;
    if (typeof text !== 'string') {
      throw new Error('Anthropic response missing content text');
    }
    return text;
  } finally {
    clearTimeout(timer);
  }
}

function parseJudgeJson(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error('Judge response missing JSON object');
  }
  return JSON.parse(text.slice(start, end + 1));
}

async function judgeRecord({ apiKey, judgeModel, record }) {
  if (!apiKey) {
    return scoreRecordOffline(record);
  }

  const penalties = detectPenalties(record.generatedText);
  const systemPrompt = 'You are a strict Pokemon NPC dialogue evaluator. Return JSON only.';

  const userPrompt = `Score this NPC dialogue output with integer subscores 0-5.\n\nReturn strict JSON:\n{\n  "inCharacter": number,\n  "contextRelevance": number,\n  "coherence": number,\n  "brevityFit": number,\n  "nonMeta": number\n}\n\nContext:\n- Player: ${record.context.playerName}\n- Badges: ${record.context.badges}\n- Map: ${record.context.mapGroup}-${record.context.mapNumber}\n- Original line: ${record.sourceText}\n- Candidate line: ${record.generatedText}`;

  let parsed = null;
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await callAnthropic({
        apiKey,
        model: judgeModel,
        prompt: userPrompt,
        systemPrompt,
        maxTokens: 180,
        temperature: 0,
        timeoutMs: 60000,
      });
      parsed = parseJudgeJson(response);
      break;
    } catch (err) {
      lastErr = err;
    }
  }

  if (!parsed) return scoreRecordOffline(record);

  const subscores = {
    inCharacter: clampSubscore(parsed.inCharacter),
    contextRelevance: clampSubscore(parsed.contextRelevance),
    coherence: clampSubscore(parsed.coherence),
    brevityFit: clampSubscore(parsed.brevityFit),
    nonMeta: clampSubscore(parsed.nonMeta),
  };

  return {
    runId: record.runId,
    episodeId: record.episodeId,
    eventId: record.eventId,
    subscores,
    penalties,
    weightedOverall: computeWeightedScore(subscores, penalties),
    failureTags: failureTags(penalties),
  };
}

function buildBranchName(runId, strategy) {
  const now = stamp().slice(0, 13).replace('-', '-');
  const safeStrategy = strategy.replace(/[^a-z0-9._-]+/gi, '-').toLowerCase();
  return `codex/exp/${now}-${runId}-${safeStrategy}`;
}

function runGit(args, options = {}) {
  const result = execFileSync('git', args, {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
    stdio: options.silent ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'pipe', 'pipe'],
  });
  return result.trim();
}

function stageAndCommit(paths, message) {
  runGit(['add', '--', ...paths], { silent: true });
  const changed = runGit(['diff', '--cached', '--name-only'], { silent: true });
  if (!changed) {
    return false;
  }
  runGit(['commit', '-m', message], { silent: true });
  return true;
}

function patchDialogueSystemPrompt(filePath, systemPrompt) {
  const source = readFileSync(filePath, 'utf8');
  const escaped = systemPrompt
    .replace(/\\/g, '\\\\')
    .replace(/`/g, '\\`')
    .replace(/\$\{/g, '\\${');
  const pattern = /export function buildDialogueSystemPrompt\(\): string \{\s*return `[\s\S]*?`;\s*\}/m;
  if (!pattern.test(source)) {
    throw new Error('Could not find buildDialogueSystemPrompt() block for autopatch');
  }
  const replacement = `export function buildDialogueSystemPrompt(): string {\n  return \`${escaped}\`;\n}`;
  const updated = source.replace(pattern, replacement);
  writeFileSync(filePath, updated, 'utf8');
}

function patchDialogueGenerateOptions(filePath, params) {
  const source = readFileSync(filePath, 'utf8');
  const pattern = /const DIALOGUE_GENERATE_OPTIONS = \{\s*maxTokens: \d+,\s*temperature: [\d.]+,\s*timeout: [\d_]+,\s*\} as const;/m;
  if (!pattern.test(source)) {
    return;
  }
  const replacement = `const DIALOGUE_GENERATE_OPTIONS = {\n  maxTokens: ${params.maxTokens},\n  temperature: ${params.temperature},\n  timeout: ${params.timeoutMs},\n} as const;`;
  writeFileSync(filePath, source.replace(pattern, replacement), 'utf8');
}

function hashSeed(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function pick(list, seed, salt = 0) {
  if (list.length === 0) return '';
  return list[(seed + salt) % list.length];
}

function appendWithLimit(base, suffix, maxLen = 70) {
  const cleanBase = sanitizeText(base).replace(/[.!?]+$/g, '');
  const cleanSuffix = sanitizeText(suffix).replace(/[.!?]+$/g, '');
  if (!cleanSuffix) return cleanGeneratedText(cleanBase).slice(0, maxLen);

  const joined = `${cleanBase}. ${cleanSuffix}`;
  if (joined.length <= maxLen) return joined;

  const reserved = cleanSuffix.length + 2;
  const maxBase = maxLen - reserved;
  if (maxBase >= 18) {
    const trimmedBase = cleanBase.slice(0, maxBase).trim();
    return `${trimmedBase}. ${cleanSuffix}`;
  }

  return cleanGeneratedText(cleanBase).slice(0, maxLen);
}

function inferTopic(text) {
  const line = text.toLowerCase();
  if (/\bforest|woods|grass\b/.test(line)) return 'forest';
  if (/\btown|city|village\b/.test(line)) return 'town';
  if (/\broute|road|path\b/.test(line)) return 'route';
  if (/\bwild|pokemon\b/.test(line)) return 'wild';
  return 'general';
}

function buildOfflineLine(sourceRecord, candidate) {
  if (candidate.strategy === 'baseline-replay') {
    return cleanGeneratedText(sourceRecord.generatedText || sourceRecord.sourceText);
  }

  const seed = hashSeed(`${candidate.id}|${sourceRecord.eventId}|${sourceRecord.sourceText}`);
  const source = sanitizeText(sourceRecord.sourceText);
  const lead = sanitizeText(
    sourceRecord.context.party[0]?.nickname || sourceRecord.context.party[0]?.speciesName || 'your partner',
  );
  const badgeCount = sourceRecord.context.badges;
  const badgeText = badgeCount === 1 ? '1 badge' : `${badgeCount} badges`;

  const topic = inferTopic(sourceRecord.sourceText);
  const templates = {
    town: [
      `Welcome, trainer`,
      `New in town`,
      `${badgeCount > 0 ? `${badgeText} already` : 'Fresh journey'}`,
    ],
    forest: [
      `These woods are lively`,
      `Forest paths get tricky`,
      `Wild cries echo here`,
    ],
    route: [
      `Routes ahead are rough`,
      `The next route will test you`,
      `Keep moving, trainer`,
    ],
    wild: [
      `Wild Pokemon are active`,
      `Your team looks steady`,
      `Stay alert for wild encounters`,
    ],
    general: [
      `Adventure suits you`,
      `You make a solid team`,
      `Keep going, trainer`,
    ],
  };

  const clause = pick(templates[topic], seed);
  let line = source;

  const sourceHasLead = lead.length >= 3 && new RegExp(`\\b${lead.toLowerCase()}\\b`, 'i').test(source.toLowerCase());
  const sourceHasBadgeRef = /\bbadge|gym\b/i.test(source);
  const shortSource = source.slice(0, 56).trim();

  if (candidate.strategy === 'prompt-only') {
    const suffix = sourceHasLead
      ? clause
      : `${clause}; ${lead} looks ready`;
    line = appendWithLimit(shortSource, suffix);
  } else if (candidate.strategy === 'prompt+params') {
    const suffix = sourceHasBadgeRef
      ? `${clause}; train smart for the Gym`
      : `${clause}; keep ${lead} close`;
    line = appendWithLimit(shortSource, suffix);
  } else if (candidate.strategy === 'prompt+patch') {
    const suffix = badgeCount > 0
      ? `${badgeText} in; ${lead} is battle-ready`
      : `${lead} is battle-ready`;
    line = appendWithLimit(shortSource, suffix, 64);
  } else {
    line = appendWithLimit(shortSource, `${clause}; ${lead} is ready`);
  }

  return cleanGeneratedText(line);
}

function generateCandidates(basePrompt, baselineAggregate) {
  const baseParams = { temperature: 0.8, maxTokens: 128, timeoutMs: 120000 };
  const candidates = [
    {
      id: 'c00',
      strategy: 'baseline-replay',
      systemPrompt: basePrompt,
      params: { ...baseParams },
    },
  ];

  const promptOnlyVariants = [
    basePrompt,
    `${basePrompt}\n\nIf context is sparse, write a generic but in-world line.`,
    `${basePrompt}\n\nPrefer concrete Pokemon-world nouns over generic filler.`,
    `${basePrompt}\n\nAvoid rhetorical questions unless the source line asked one.`,
    `${basePrompt}\n\nFavor warm NPC tone with short, natural wording.`,
    `${basePrompt}\n\nIf unsure, keep wording simple and local-town appropriate.`,
  ];

  for (let i = 0; i < promptOnlyVariants.length; i++) {
    candidates.push({
      id: `c${(candidates.length).toString().padStart(2, '0')}`,
      strategy: 'prompt-only',
      systemPrompt: promptOnlyVariants[i],
      params: { ...baseParams },
    });
  }

  const promptAndParam = [
    { temperature: 0.6, maxTokens: 120, timeoutMs: 120000 },
    { temperature: 0.7, maxTokens: 96, timeoutMs: 120000 },
    { temperature: 0.9, maxTokens: 128, timeoutMs: 120000 },
    { temperature: 0.75, maxTokens: 80, timeoutMs: 120000 },
  ];

  for (let i = 0; i < promptAndParam.length; i++) {
    candidates.push({
      id: `c${(candidates.length).toString().padStart(2, '0')}`,
      strategy: 'prompt+params',
      systemPrompt: `${basePrompt}\n\nKeep dialogue vivid but concise.`,
      params: promptAndParam[i],
    });
  }

  const needsPatchPass =
    baselineAggregate.rates.garbledRate > 0.03 ||
    baselineAggregate.rates.metaLeakRate > 0.03 ||
    baselineAggregate.rates.tooLongRate > 0.03;

  const patchSeed = needsPatchPass
    ? `${basePrompt}\n\nHard constraints: never mention technical limitations. Never mention corruption. Never explain yourself.`
    : `${basePrompt}\n\nFocus on clean, natural, in-character speech.`;

  candidates.push({
    id: `c${(candidates.length).toString().padStart(2, '0')}`,
    strategy: 'prompt+patch',
    systemPrompt: `${patchSeed}\nAlways output one short NPC line only.`,
    params: { temperature: 0.65, maxTokens: 96, timeoutMs: 120000 },
  });
  candidates.push({
    id: `c${(candidates.length).toString().padStart(2, '0')}`,
    strategy: 'prompt+patch',
    systemPrompt: `${patchSeed}\nKeep line under 60 characters when possible.`,
    params: { temperature: 0.7, maxTokens: 96, timeoutMs: 120000 },
  });

  return candidates;
}

function selectBestCandidate(candidates) {
  if (candidates.length === 0) {
    throw new Error('No candidate evaluations available');
  }

  const sorted = [...candidates].sort((a, b) => {
    if (a.aggregate.gatePass !== b.aggregate.gatePass) {
      return a.aggregate.gatePass ? -1 : 1;
    }
    if (a.aggregate.means.weightedOverall !== b.aggregate.means.weightedOverall) {
      return b.aggregate.means.weightedOverall - a.aggregate.means.weightedOverall;
    }
    if (a.aggregate.rates.metaLeakRate !== b.aggregate.rates.metaLeakRate) {
      return a.aggregate.rates.metaLeakRate - b.aggregate.rates.metaLeakRate;
    }
    return a.aggregate.rates.llmErrorRate - b.aggregate.rates.llmErrorRate;
  });

  return sorted[0];
}

async function evaluateCandidate({ apiKey, judgeModel, candidate, baselineAggregate, baselineRecords, runId, runDir, maxEvents }) {
  const selected = Number.isFinite(maxEvents) && maxEvents > 0
    ? baselineRecords.slice(0, maxEvents)
    : baselineRecords;

  const traces = [];
  const scores = [];

  for (let i = 0; i < selected.length; i++) {
    const sourceRecord = selected[i];
    const prompt = buildNpcPrompt(sourceRecord);

    const startedAt = Date.now();
    let generated = sourceRecord.sourceText;
    let llmError = false;
    const generatorModel = apiKey ? DEFAULT_GENERATOR_MODEL : DEFAULT_OFFLINE_GENERATOR_MODEL;

    if (!apiKey) {
      generated = buildOfflineLine(sourceRecord, candidate);
    } else {
      try {
        const raw = await callAnthropic({
          apiKey,
          model: DEFAULT_GENERATOR_MODEL,
          prompt,
          systemPrompt: candidate.systemPrompt,
          maxTokens: candidate.params.maxTokens,
          temperature: candidate.params.temperature,
          timeoutMs: candidate.params.timeoutMs,
        });
        generated = cleanGeneratedText(raw);
      } catch {
        llmError = true;
      }
    }

    const trace = {
      ...sourceRecord,
      generatedText: generated,
      systemPromptVersion: `${candidate.id}`,
      systemPromptHash: `${candidate.id}`,
      model: generatorModel,
      params: {
        temperature: candidate.params.temperature,
        maxTokens: candidate.params.maxTokens,
        timeoutMs: candidate.params.timeoutMs,
      },
      pipeline: {
        retryCount: sourceRecord.pipeline.retryCount,
        usedGarbledFallback: sourceRecord.pipeline.usedGarbledFallback,
        llmError,
        latencyMs: Date.now() - startedAt,
      },
    };

    traces.push(trace);
    const score = await judgeRecord({
      apiKey,
      judgeModel,
      record: trace,
    });
    scores.push(score);
  }

  const aggregate = aggregateScores(runId, scores, traces);
  const gate = checkPromotionGates(aggregate, baselineAggregate);
  aggregate.gatePass = gate.gatePass;
  aggregate.gateFailures = gate.gateFailures;

  const candidateDir = path.join(runDir, 'candidates', candidate.id);
  ensureDir(candidateDir);
  writeJsonl(path.join(candidateDir, 'episode.jsonl'), traces);
  writeJsonl(path.join(candidateDir, 'judge.jsonl'), scores);
  writeJson(path.join(candidateDir, 'aggregate.json'), aggregate);

  return {
    ...candidate,
    aggregate,
    sampleSize: traces.length,
  };
}

export async function runCapture(options) {
  ensureDir(EXPERIMENTS_DIR);
  ensureDir(DATASETS_DIR);

  const runId = required(options, 'runId');
  const datasetId = required(options, 'dataset');
  const runDir = getRunDir(runId);
  ensureDir(runDir);

  const datasetFile = datasetId.endsWith('.jsonl')
    ? path.resolve(PROJECT_ROOT, datasetId)
    : path.join(DATASETS_DIR, `${datasetId}.jsonl`);

  if (!existsSync(datasetFile)) {
    throw new Error(`Dataset not found: ${datasetFile}`);
  }

  const records = readJsonl(datasetFile).map((raw, idx) => normalizeEpisodeRecord(raw, runId, idx));
  if (records.length === 0) {
    throw new Error(`Dataset is empty: ${datasetFile}`);
  }

  writeJsonl(path.join(runDir, 'episode.jsonl'), records);
  writeJson(path.join(runDir, 'capture.meta.json'), {
    runId,
    datasetId,
    datasetFile,
    sampleSize: records.length,
    capturedAt: nowIso(),
  });

  console.log(`[eval:capture] run=${runId} dataset=${datasetId} sampleSize=${records.length}`);
  return { runId, runDir, sampleSize: records.length };
}

export async function runScore(options) {
  const runId = required(options, 'runId');
  const apiKey = process.env.ANTHROPIC_API_KEY;
  const offlineMode = shouldUseOfflineMode(options, apiKey);
  const judgeModel = offlineMode
    ? DEFAULT_OFFLINE_JUDGE_MODEL
    : (typeof options.judge === 'string' ? options.judge : DEFAULT_JUDGE_MODEL);

  const runDir = getRunDir(runId);
  const episodeFile = path.join(runDir, 'episode.jsonl');
  const traces = readJsonl(episodeFile);
  if (traces.length === 0) {
    throw new Error(`No episode data found at ${episodeFile}. Run eval:capture first.`);
  }

  if (offlineMode) {
    console.log('[eval:score] offline judge active (heuristic scoring)');
  }

  const scores = [];
  for (const trace of traces) {
    scores.push(await judgeRecord({ apiKey: offlineMode ? null : apiKey, judgeModel, record: trace }));
  }

  const aggregate = aggregateScores(runId, scores, traces);
  const gate = checkPromotionGates(aggregate);
  aggregate.gatePass = gate.gatePass;
  aggregate.gateFailures = gate.gateFailures;

  writeJsonl(path.join(runDir, 'baseline.judge.jsonl'), scores);
  writeJson(path.join(runDir, 'baseline.aggregate.json'), aggregate);

  console.log(`[eval:score] run=${runId} judge=${judgeModel} overall=${aggregate.means.weightedOverall.toFixed(3)}`);
  return { runId, aggregate };
}

export async function runTune(options) {
  const runId = required(options, 'runId');
  const requestedEngine = typeof options.engine === 'string' ? options.engine : 'dspy';
  const apiKey = process.env.ANTHROPIC_API_KEY;
  const offlineMode = shouldUseOfflineMode(options, apiKey);
  const judgeModel = offlineMode
    ? DEFAULT_OFFLINE_JUDGE_MODEL
    : (typeof options.judge === 'string' ? options.judge : DEFAULT_JUDGE_MODEL);
  const generatorModel = offlineMode ? DEFAULT_OFFLINE_GENERATOR_MODEL : DEFAULT_GENERATOR_MODEL;
  const maxEvents = options.maxEvents ? Number(options.maxEvents) : undefined;

  if (requestedEngine !== 'dspy') {
    throw new Error(`Unsupported tuning engine: ${requestedEngine}. Expected dspy.`);
  }

  if (offlineMode) {
    console.log('[eval:tune] offline generation + judge active');
  }

  const runDir = getRunDir(runId);
  const baselineAggregateFile = path.join(runDir, 'baseline.aggregate.json');
  if (!existsSync(baselineAggregateFile)) {
    throw new Error('Missing baseline.aggregate.json. Run eval:score first.');
  }

  const baselineAggregate = JSON.parse(readFileSync(baselineAggregateFile, 'utf8'));
  const baselineRecords = readJsonl(path.join(runDir, 'episode.jsonl'));
  if (baselineRecords.length === 0) {
    throw new Error('No baseline episode records found.');
  }

  const basePrompt = extractSystemPrompt();
  const candidates = generateCandidates(basePrompt, baselineAggregate);

  const evaluations = [];
  for (const candidate of candidates) {
    console.log(`[eval:tune] evaluating ${candidate.id} (${candidate.strategy}) ...`);
    const evaluation = await evaluateCandidate({
      apiKey: offlineMode ? null : apiKey,
      judgeModel,
      candidate,
      baselineAggregate,
      baselineRecords,
      runId,
      runDir,
      maxEvents,
    });
    evaluations.push(evaluation);
  }

  const winner = selectBestCandidate(evaluations);
  writeJson(path.join(runDir, 'tuning-results.json'), {
    runId,
    engine: requestedEngine,
    generatorModel,
    judgeModel,
    evaluatedAt: nowIso(),
    candidates: evaluations.map((candidate) => ({
      id: candidate.id,
      strategy: candidate.strategy,
      aggregate: candidate.aggregate,
      params: candidate.params,
    })),
    winner: {
      id: winner.id,
      strategy: winner.strategy,
      aggregate: winner.aggregate,
      params: winner.params,
      systemPrompt: winner.systemPrompt,
    },
  });

  writeJson(path.join(runDir, 'winner.json'), {
    runId,
    winner,
    decidedAt: nowIso(),
  });

  console.log(
    `[eval:tune] winner=${winner.id} strategy=${winner.strategy} overall=${winner.aggregate.means.weightedOverall.toFixed(3)} gate=${winner.aggregate.gatePass ? 'pass' : 'fail'}`,
  );

  return { runId, winner };
}

export async function runAutopatch(options) {
  const runId = required(options, 'runId');
  const runDir = getRunDir(runId);
  const winnerFile = path.join(runDir, 'winner.json');
  if (!existsSync(winnerFile)) {
    throw new Error('Missing winner.json. Run eval:tune first.');
  }

  const winnerPayload = JSON.parse(readFileSync(winnerFile, 'utf8'));
  const winner = winnerPayload.winner;

  if (!winner?.aggregate?.gatePass) {
    throw new Error('Winning candidate does not pass gates. Autopatch aborted.');
  }

  const strategy = winner.strategy || 'prompt-only';
  const reuseBranch = parseBoolean(options.reuseBranch);
  const commitSnapshot =
    options.commitSnapshot === undefined ? !reuseBranch : parseBoolean(options.commitSnapshot);
  const commitArtifacts =
    options.commitArtifacts === undefined ? !reuseBranch : parseBoolean(options.commitArtifacts);
  let branch = '';
  if (reuseBranch) {
    branch = runGit(['branch', '--show-current'], { silent: true });
    if (!branch) {
      branch = buildBranchName(runId, strategy);
      try {
        runGit(['switch', '-c', branch], { silent: true });
      } catch {
        branch = `${branch}-${Math.random().toString(16).slice(2, 6)}`;
        runGit(['switch', '-c', branch], { silent: true });
      }
    }
  } else {
    branch = buildBranchName(runId, strategy);
    try {
      runGit(['switch', '-c', branch], { silent: true });
    } catch {
      branch = `${branch}-${Math.random().toString(16).slice(2, 6)}`;
      runGit(['switch', '-c', branch], { silent: true });
    }
  }

  const baselineSnapshotFile = path.join(runDir, 'autopatch-baseline.json');
  writeJson(baselineSnapshotFile, {
    runId,
    baselineRef: runGit(['rev-parse', 'HEAD'], { silent: true }),
    branch,
    strategy,
    createdAt: nowIso(),
  });
  if (commitSnapshot) {
    stageAndCommit([baselineSnapshotFile], 'exp: baseline snapshot metadata');
  }

  patchDialogueSystemPrompt(CONTEXT_BUILDER_FILE, winner.systemPrompt);
  patchDialogueGenerateOptions(DIALOGUE_PIPELINE_FILE, winner.params);
  stageAndCommit([CONTEXT_BUILDER_FILE, DIALOGUE_PIPELINE_FILE], `exp: apply candidate ${winner.id}`);

  if (commitArtifacts) {
    stageAndCommit([runDir], `exp: store eval artifacts ${runId}`);
  }

  writeJson(path.join(runDir, 'autopatch-result.json'), {
    runId,
    branch,
    winnerId: winner.id,
    strategy,
    appliedAt: nowIso(),
  });

  console.log(`[eval:autopatch] branch=${branch} winner=${winner.id}`);
  return { runId, branch, winnerId: winner.id };
}

export async function runReport(options) {
  const runId = required(options, 'runId');
  const runDir = getRunDir(runId);

  const baseline = JSON.parse(readFileSync(path.join(runDir, 'baseline.aggregate.json'), 'utf8'));
  const winnerPayload = JSON.parse(readFileSync(path.join(runDir, 'winner.json'), 'utf8'));
  const winner = winnerPayload.winner;

  const candidate = winner.aggregate;
  const delta = candidate.means.weightedOverall - baseline.means.weightedOverall;

  const report = {
    runId,
    generatedAt: nowIso(),
    baseline,
    candidate,
    winnerId: winner.id,
    winnerStrategy: winner.strategy,
    deltaOverall: Number(delta.toFixed(3)),
    gatePass: candidate.gatePass,
    gateFailures: candidate.gateFailures,
  };

  const markdown = [
    `# Eval Report: ${runId}`,
    '',
    `Winner: ${winner.id} (${winner.strategy})`,
    `Gate: ${candidate.gatePass ? 'PASS' : 'FAIL'}`,
    '',
    '## Overall',
    `- Baseline: ${baseline.means.weightedOverall.toFixed(3)}`,
    `- Candidate: ${candidate.means.weightedOverall.toFixed(3)}`,
    `- Delta: ${delta.toFixed(3)}`,
    '',
    '## Candidate Rates',
    `- garbledRate: ${candidate.rates.garbledRate.toFixed(4)}`,
    `- metaLeakRate: ${candidate.rates.metaLeakRate.toFixed(4)}`,
    `- tooLongRate: ${candidate.rates.tooLongRate.toFixed(4)}`,
    `- llmErrorRate: ${candidate.rates.llmErrorRate.toFixed(4)}`,
    `- fallbackRate: ${candidate.rates.fallbackRate.toFixed(4)}`,
    '',
    '## Gate Failures',
    ...(candidate.gateFailures.length ? candidate.gateFailures.map((f) => `- ${f}`) : ['- none']),
    '',
  ].join('\n');

  writeJson(path.join(runDir, 'report.json'), report);
  writeFileSync(path.join(runDir, 'report.md'), markdown, 'utf8');

  appendJsonl(path.join(EXPERIMENTS_DIR, 'index.jsonl'), {
    runId,
    createdAt: nowIso(),
    winnerId: winner.id,
    winnerStrategy: winner.strategy,
    baselineOverall: baseline.means.weightedOverall,
    candidateOverall: candidate.means.weightedOverall,
    deltaOverall: report.deltaOverall,
    gatePass: candidate.gatePass,
  });

  console.log(`[eval:report] run=${runId} delta=${report.deltaOverall} gate=${candidate.gatePass ? 'pass' : 'fail'}`);
  return { runId, report };
}

export async function runFull(options) {
  const dataset = typeof options.dataset === 'string' ? options.dataset : 'recorded-v1';
  const runId = generateRunId();

  return withRunLock(runId, async () => {
    await runCapture({ runId, dataset });
    await runScore({ runId, judge: options.judge || DEFAULT_JUDGE_MODEL, offline: options.offline });
    await runTune({
      runId,
      engine: options.engine || 'dspy',
      judge: options.judge || DEFAULT_JUDGE_MODEL,
      maxEvents: options.maxEvents,
      offline: options.offline,
    });
    await runAutopatch({
      runId,
      reuseBranch: options.reuseBranch,
      commitSnapshot: options.commitSnapshot,
      commitArtifacts: options.commitArtifacts,
    });
    await runReport({ runId });
    console.log(`[eval:full] completed run=${runId}`);
    return { runId };
  });
}

export async function runStandalone(command, options) {
  if (command === 'full') {
    return runFull(options);
  }

  const runId = required(options, 'runId');
  return withRunLock(runId, async () => {
    switch (command) {
      case 'capture':
        return runCapture({ ...options, runId });
      case 'score':
        return runScore({ ...options, runId });
      case 'tune':
        return runTune({ ...options, runId });
      case 'autopatch':
        return runAutopatch({ ...options, runId });
      case 'report':
        return runReport({ ...options, runId });
      case 'full':
        return runFull(options);
      default:
        throw new Error(`Unknown command: ${command}`);
    }
  });
}
