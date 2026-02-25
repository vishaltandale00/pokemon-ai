#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';

const PROJECT_ROOT = process.cwd();
const E2E_ROOT = path.join(PROJECT_ROOT, 'experiments', 'e2e');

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

function parseNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function parseBoolean(value, fallback = false) {
  if (typeof value === 'boolean') return value;
  if (typeof value !== 'string') return fallback;
  return ['1', 'true', 'yes', 'y', 'on'].includes(value.toLowerCase());
}

function parseStartMode(value, fallback = 'continue') {
  if (typeof value !== 'string') return fallback;
  const normalized = value.trim().toLowerCase();
  if (!normalized) return fallback;
  if (normalized === 'continue' || normalized === 'cont') return 'continue';
  if (normalized === 'new' || normalized === 'fresh' || normalized === 'reset') return 'new';
  return fallback;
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

function generateRunId() {
  return `${stamp()}-${Math.random().toString(16).slice(2, 8)}`;
}

function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
}

function writeJson(filePath, value) {
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function writeText(filePath, text) {
  writeFileSync(filePath, text, 'utf8');
}

async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForHttp(url, timeoutMs) {
  const started = Date.now();
  let lastError = null;

  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(url, { method: 'GET' });
      if (response.ok || response.status >= 300) {
        return;
      }
    } catch (error) {
      lastError = error;
    }
    await sleep(400);
  }

  throw new Error(`Timed out waiting for ${url}: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
}

function startDevServer({ host, port }) {
  const args = ['run', 'dev', '--', '--host', host, '--port', String(port), '--strictPort'];
  const child = spawn('npm', args, {
    cwd: PROJECT_ROOT,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const output = [];
  child.stdout.on('data', (chunk) => output.push(chunk.toString('utf8')));
  child.stderr.on('data', (chunk) => output.push(chunk.toString('utf8')));

  return {
    child,
    getOutput: () => output.join(''),
    async stop() {
      if (child.exitCode !== null) return;
      child.kill('SIGTERM');
      await Promise.race([
        new Promise((resolve) => child.once('exit', resolve)),
        sleep(4000),
      ]);
      if (child.exitCode === null) {
        child.kill('SIGKILL');
      }
    },
  };
}

function loadActionScript(scriptPath) {
  if (!scriptPath) return null;
  const fullPath = path.resolve(PROJECT_ROOT, scriptPath);
  if (!existsSync(fullPath)) {
    throw new Error(`Action script not found: ${fullPath}`);
  }
  const raw = readFileSync(fullPath, 'utf8');
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error(`Action script must be a JSON array: ${fullPath}`);
  }
  return parsed;
}

async function uploadSaveIfPresent(page, savePath, romPath, artifacts) {
  if (!savePath) return;
  const resolved = path.resolve(PROJECT_ROOT, savePath);
  if (!existsSync(resolved)) {
    throw new Error(`Save file not found: ${resolved}`);
  }

  const bytes = readFileSync(resolved);
  const romBaseName = path.basename(romPath, path.extname(romPath));
  const name = `${romBaseName}.sav`;

  await page.evaluate(async ({ name, bytes }) => {
    const bridge = window.__POKEMON_AI_E2E__;
    if (!bridge) throw new Error('E2E bridge missing');
    await bridge.uploadSave(name, Array.from(bytes));
  }, { name, bytes: Array.from(bytes) });

  artifacts.runnerEvents.push({
    timestampMs: Date.now(),
    type: 'save_uploaded',
    payload: { source: path.basename(resolved), uploadedAs: name, bytes: bytes.length },
  });
}

async function setApiKey(page, apiKey) {
  if (!apiKey) return;
  await page.evaluate((key) => {
    window.__POKEMON_AI_E2E__?.setApiKey(key);
  }, apiKey);
}

async function captureScreenshot(page, screenshotDir, name, artifacts) {
  const safe = name.replace(/[^a-z0-9._-]+/gi, '-').toLowerCase();
  const fileName = `${safe}.png`;
  const fullPath = path.join(screenshotDir, fileName);
  await page.screenshot({ path: fullPath, fullPage: true });
  artifacts.screenshots.push(fileName);
}

async function runAction(page, action, artifacts) {
  switch (action.type) {
    case 'wait': {
      const frames = Math.max(1, Math.floor(action.frames ?? 1));
      await page.evaluate(async ({ frames }) => {
        const b = window.__POKEMON_AI_E2E__;
        if (!b) throw new Error('E2E bridge missing');
        await b.waitFrames(frames);
      }, { frames });
      break;
    }
    case 'tap': {
      const button = String(action.button ?? 'A');
      const frames = Math.max(1, Math.floor(action.frames ?? 2));
      const repeat = Math.max(1, Math.floor(action.repeat ?? 1));
      for (let i = 0; i < repeat; i++) {
        await page.evaluate(async ({ button, frames }) => {
          const b = window.__POKEMON_AI_E2E__;
          if (!b) throw new Error('E2E bridge missing');
          await b.tap(button, frames);
        }, { button, frames });
      }
      break;
    }
    case 'path': {
      const buttons = Array.isArray(action.buttons) ? action.buttons : [];
      const frames = Math.max(1, Math.floor(action.frames ?? 3));
      const repeat = Math.max(1, Math.floor(action.repeat ?? 1));
      for (let r = 0; r < repeat; r++) {
        for (const button of buttons) {
          await page.evaluate(async ({ button, frames }) => {
            const b = window.__POKEMON_AI_E2E__;
            if (!b) throw new Error('E2E bridge missing');
            await b.tap(button, frames);
          }, { button, frames });
        }
      }
      break;
    }
    case 'setSpeed': {
      const value = Number(action.value);
      await page.evaluate((multiplier) => {
        const b = window.__POKEMON_AI_E2E__;
        if (!b) throw new Error('E2E bridge missing');
        b.setSpeedMultiplier(multiplier);
      }, value);
      break;
    }
    case 'adaptiveSpeed': {
      const enabled = Boolean(action.enabled);
      await page.evaluate((enabled) => {
        const b = window.__POKEMON_AI_E2E__;
        if (!b) throw new Error('E2E bridge missing');
        b.setAdaptiveSpeedEnabled(enabled);
      }, enabled);
      break;
    }
    case 'screenshot': {
      artifacts.pendingScreenshotNames.push(action.name || `step-${artifacts.stepIndex}`);
      break;
    }
    default:
      throw new Error(`Unsupported action type: ${String(action.type)}`);
  }
}

function buildDefaultActions(totalMinutes) {
  const loops = Math.max(8, Math.floor((totalMinutes * 60) / 18));
  const actions = [
    { type: 'adaptiveSpeed', enabled: true },
    // Title/bootstrap progression.
    { type: 'wait', frames: 50 },
    { type: 'tap', button: 'START', frames: 2, repeat: 6 },
    { type: 'tap', button: 'A', frames: 2, repeat: 20 },
    { type: 'wait', frames: 100 },
    // Move toward early-town NPC areas.
    { type: 'path', buttons: ['UP', 'UP', 'LEFT', 'LEFT', 'UP', 'RIGHT'], frames: 3, repeat: 1 },
    { type: 'tap', button: 'A', frames: 2, repeat: 10 },
    { type: 'wait', frames: 40 },
  ];

  const explorationLoops = [
    ['RIGHT', 'RIGHT', 'UP', 'UP', 'LEFT', 'DOWN', 'DOWN'],
    ['UP', 'RIGHT', 'RIGHT', 'DOWN', 'LEFT', 'LEFT', 'UP'],
    ['LEFT', 'UP', 'UP', 'RIGHT', 'DOWN', 'RIGHT', 'DOWN'],
    ['DOWN', 'LEFT', 'UP', 'UP', 'RIGHT', 'DOWN', 'LEFT'],
  ];

  for (let i = 0; i < loops; i++) {
    const route = explorationLoops[i % explorationLoops.length];
    actions.push({ type: 'path', buttons: route, frames: 3, repeat: 2 });
    actions.push({ type: 'tap', button: 'A', frames: 2, repeat: 12 });
    actions.push({ type: 'wait', frames: 36 });
    actions.push({ type: 'tap', button: 'B', frames: 2, repeat: 2 });
    actions.push({ type: 'wait', frames: 24 });
    actions.push({ type: 'path', buttons: ['UP', 'UP', 'RIGHT', 'RIGHT', 'DOWN', 'LEFT', 'LEFT'], frames: 2, repeat: 1 });
    actions.push({ type: 'tap', button: 'A', frames: 2, repeat: 6 });
    if (i % 2 === 0) {
      actions.push({ type: 'screenshot', name: `loop-${String(i).padStart(3, '0')}` });
    }
  }

  return actions;
}

async function chooseRomStartMode(page, startMode, artifacts) {
  const continueButton = page.getByRole('button', { name: /Continue Save/i });
  const newGameButton = page.getByRole('button', { name: /New Game \(Reset Save\)/i });
  const promptVisible = await Promise.any([
    continueButton.waitFor({ state: 'visible', timeout: 15_000 }).then(() => true),
    newGameButton.waitFor({ state: 'visible', timeout: 15_000 }).then(() => true),
  ]).catch(() => false);

  if (!promptVisible) {
    artifacts.runnerEvents.push({
      timestampMs: Date.now(),
      type: 'rom_start_prompt_not_visible',
      payload: { startMode },
    });
    return;
  }

  if (startMode === 'new') {
    await newGameButton.click();
  } else {
    await continueButton.click();
  }
  artifacts.runnerEvents.push({
    timestampMs: Date.now(),
    type: 'rom_start_mode_selected',
    payload: { startMode },
  });
}

function summarizeTimeline(timelineJsonl) {
  const counts = {};
  const lines = timelineJsonl
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  for (const line of lines) {
    try {
      const event = JSON.parse(line);
      const type = event?.type || 'unknown';
      counts[type] = (counts[type] || 0) + 1;
    } catch {
      counts.parse_error = (counts.parse_error || 0) + 1;
    }
  }

  return {
    totalEvents: lines.length,
    counts,
  };
}

export async function runE2E(options = {}) {
  const runId = typeof options.runId === 'string' ? options.runId : generateRunId();
  const romPath =
    typeof options.rom === 'string'
      ? options.rom
      : (process.env.E2E_ROM_PATH || '');
  if (!romPath) {
    throw new Error('Missing ROM path. Pass --rom or set E2E_ROM_PATH.');
  }

  const savePath =
    typeof options.save === 'string'
      ? options.save
      : (process.env.E2E_SAVE_PATH || '');
  const startMode = parseStartMode(
    typeof options.startMode === 'string'
      ? options.startMode
      : (process.env.E2E_START_MODE || ''),
    savePath ? 'continue' : 'new',
  );
  const apiKey =
    typeof options.apiKey === 'string'
      ? options.apiKey
      : (process.env.ANTHROPIC_API_KEY || process.env.VITE_ANTHROPIC_API_KEY || '');

  const runMinutes = parseNumber(options.minutes ?? process.env.E2E_RUN_MINUTES, 30);
  const host = typeof options.host === 'string' ? options.host : (process.env.E2E_HOST || '127.0.0.1');
  const port = parseNumber(options.port ?? process.env.E2E_PORT, 4173);
  const appUrl = typeof options.url === 'string' ? options.url : (process.env.E2E_APP_URL || `http://${host}:${port}`);
  const headed = parseBoolean(options.headed ?? process.env.E2E_HEADED, false);
  const actionScriptPath =
    typeof options.actions === 'string'
      ? options.actions
      : (process.env.E2E_ACTIONS_PATH || '');

  const runDir = path.join(E2E_ROOT, runId);
  const screenshotDir = path.join(runDir, 'screenshots');
  ensureDir(runDir);
  ensureDir(screenshotDir);

  const artifacts = {
    runId,
    startedAt: new Date().toISOString(),
    options: {
      runMinutes,
      appUrl,
      headed,
      startMode,
      romPath: path.resolve(PROJECT_ROOT, romPath),
      savePath: savePath ? path.resolve(PROJECT_ROOT, savePath) : null,
      actionScriptPath: actionScriptPath ? path.resolve(PROJECT_ROOT, actionScriptPath) : null,
    },
    screenshots: [],
    console: [],
    pageErrors: [],
    runnerEvents: [],
    pendingScreenshotNames: [],
    stepIndex: 0,
  };

  let devServer = null;
  let browser = null;

  try {
    if (!options.url && !process.env.E2E_APP_URL) {
      devServer = startDevServer({ host, port });
      await waitForHttp(appUrl, 90_000);
      artifacts.runnerEvents.push({
        timestampMs: Date.now(),
        type: 'dev_server_started',
        payload: { appUrl },
      });
    }

    browser = await chromium.launch({
      headless: !headed,
      args: ['--autoplay-policy=no-user-gesture-required'],
    });
    const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
    const page = await context.newPage();

    page.on('console', (msg) => {
      artifacts.console.push({
        timestampMs: Date.now(),
        type: msg.type(),
        text: msg.text(),
      });
    });

    page.on('pageerror', (error) => {
      artifacts.pageErrors.push({
        timestampMs: Date.now(),
        message: error.message,
      });
    });

    await page.addInitScript(() => {
      // mGBA's headless audio callback path can crash this build.
      // E2E does not need audio, so disable browser audio APIs up front.
      try {
        Object.defineProperty(window, 'AudioContext', {
          configurable: true,
          writable: true,
          value: undefined,
        });
      } catch {
        // best-effort
      }
      try {
        Object.defineProperty(window, 'webkitAudioContext', {
          configurable: true,
          writable: true,
          value: undefined,
        });
      } catch {
        // best-effort
      }
      try {
        if (navigator.mediaDevices && 'getUserMedia' in navigator.mediaDevices) {
          Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
            configurable: true,
            writable: true,
            value: undefined,
          });
        }
      } catch {
        // best-effort
      }
      try {
        Object.defineProperty(navigator, 'webkitGetUserMedia', {
          configurable: true,
          writable: true,
          value: undefined,
        });
      } catch {
        // best-effort
      }

      const originalSetInterval = window.setInterval.bind(window);
      const originalClearInterval = window.clearInterval.bind(window);
      window.setInterval = (handler, timeout, ...args) => {
        const source = typeof handler === 'function'
          ? Function.prototype.toString.call(handler)
          : String(handler);
        // Prevent SDL silence timers that call dynCall('vi', ...) and crash this build.
        if (source.includes("dynCall('vi'")) {
          return 0;
        }
        return originalSetInterval(handler, timeout, ...args);
      };
      window.clearInterval = (id) => {
        if (id === 0) return;
        originalClearInterval(id);
      };
    });

    await page.goto(`${appUrl}/?e2e=1`, { waitUntil: 'networkidle', timeout: 120_000 });

    await page.waitForFunction(() => Boolean(window.__POKEMON_AI_E2E__), { timeout: 120_000 });
    await page.evaluate((runId) => {
      window.__POKEMON_AI_E2E__?.clearTimeline();
      window.__POKEMON_AI_E2E__?.clearDialogueTraces();
      window.__POKEMON_AI_E2E__?.setRunId(runId);
    }, runId);

    await setApiKey(page, apiKey);

    await page.waitForSelector('input[type="file"]', { state: 'attached', timeout: 120_000 });
    if (startMode === 'continue') {
      await uploadSaveIfPresent(page, savePath, romPath, artifacts);
    } else if (savePath) {
      artifacts.runnerEvents.push({
        timestampMs: Date.now(),
        type: 'save_upload_skipped_for_new_game',
        payload: { source: path.basename(path.resolve(PROJECT_ROOT, savePath)) },
      });
    }

    const romAbsolutePath = path.resolve(PROJECT_ROOT, romPath);
    await page.setInputFiles('input[type="file"]', romAbsolutePath);
    await chooseRomStartMode(page, startMode, artifacts);

    await page.waitForFunction(() => {
      const bridge = window.__POKEMON_AI_E2E__;
      if (!bridge) return false;
      const snap = bridge.getSnapshot();
      return snap.romLoaded === true || snap.hasError;
    }, { timeout: 180_000 });

    await captureScreenshot(page, screenshotDir, 'after-rom-load', artifacts);

    let startupReady = false;
    try {
      await page.waitForFunction(() => {
        const bridge = window.__POKEMON_AI_E2E__;
        if (!bridge) return false;
        const snap = bridge.getSnapshot();
        if (!snap) return false;
        if (snap.hasError) return true;
        return snap.romLoaded === true && snap.calibrated === true;
      }, { timeout: 120_000 });
      startupReady = true;
    } catch {
      startupReady = false;
    }

    const initialSnap = await page.evaluate(() => window.__POKEMON_AI_E2E__?.getSnapshot());
    artifacts.runnerEvents.push({ timestampMs: Date.now(), type: 'initial_snapshot', payload: initialSnap || null });

    if (!initialSnap) {
      throw new Error('Missing initial snapshot from E2E bridge');
    }
    if (initialSnap.hasError) {
      const recoveryHint = startMode === 'continue'
        ? 'Provide a valid save in overworld via E2E_SAVE_PATH.'
        : 'Try E2E_START_MODE=continue with a known-good overworld save.';
      throw new Error(
        `App entered error state after ROM load: ${initialSnap.errorMessage || 'unknown error'}. ` +
        recoveryHint,
      );
    }
    if (!startupReady) {
      throw new Error(
        `Startup state did not reach ready condition (romLoaded=${initialSnap.romLoaded}, ` +
        `calibrated=${initialSnap.calibrated}, frameCount=${initialSnap.frameCount}).`,
      );
    }

    // Ensure frame callbacks are actively progressing before action scripts run.
    await page.evaluate(async () => {
      const bridge = window.__POKEMON_AI_E2E__;
      if (!bridge) throw new Error('E2E bridge missing');
      await bridge.waitFrames(12);
    });
    const postWarmupSnap = await page.evaluate(() => window.__POKEMON_AI_E2E__?.getSnapshot() || null);
    artifacts.runnerEvents.push({ timestampMs: Date.now(), type: 'post_warmup_snapshot', payload: postWarmupSnap });
    if (!postWarmupSnap) {
      throw new Error('Missing post-warmup snapshot from E2E bridge');
    }
    if (postWarmupSnap.hasError) {
      throw new Error(
        `App entered error state during warmup: ${postWarmupSnap.errorMessage || 'unknown error'}`,
      );
    }
    if ((Number(postWarmupSnap.frameCount) || 0) <= (Number(initialSnap.frameCount) || 0)) {
      throw new Error(
        `Frame progression check failed (initial=${initialSnap.frameCount}, postWarmup=${postWarmupSnap.frameCount}).`,
      );
    }

    const scriptedActions = loadActionScript(actionScriptPath) || buildDefaultActions(runMinutes);
    const hardDeadlineMs = Date.now() + runMinutes * 60_000;

    for (let i = 0; i < scriptedActions.length; i++) {
      if (Date.now() >= hardDeadlineMs) break;
      artifacts.stepIndex = i;
      const action = scriptedActions[i];
      artifacts.runnerEvents.push({ timestampMs: Date.now(), type: 'action_start', payload: { index: i, action } });

      await runAction(page, action, artifacts);

      if (typeof action.waitAfter === 'number' && action.waitAfter > 0) {
        await page.evaluate(async ({ frames }) => {
          await window.__POKEMON_AI_E2E__?.waitFrames(frames);
        }, { frames: Math.floor(action.waitAfter) });
      }

      for (const name of artifacts.pendingScreenshotNames.splice(0)) {
        await captureScreenshot(page, screenshotDir, name, artifacts);
      }

      if (i % 20 === 0) {
        const snap = await page.evaluate(() => window.__POKEMON_AI_E2E__?.getSnapshot());
        artifacts.runnerEvents.push({ timestampMs: Date.now(), type: 'checkpoint', payload: snap || null });
      }
    }

    await captureScreenshot(page, screenshotDir, 'final', artifacts);

    const timelineJsonl = await page.evaluate(() => window.__POKEMON_AI_E2E__?.exportTimelineJsonl() || '');
    const tracesJsonl = await page.evaluate(() => window.__POKEMON_AI_E2E__?.exportDialogueTracesJsonl() || '');
    const finalSnapshot = await page.evaluate(() => window.__POKEMON_AI_E2E__?.getSnapshot() || null);

    writeText(path.join(runDir, 'timeline.jsonl'), timelineJsonl ? `${timelineJsonl}\n` : '');
    writeText(path.join(runDir, 'dialogue-traces.jsonl'), tracesJsonl ? `${tracesJsonl}\n` : '');

    const timelineSummary = summarizeTimeline(timelineJsonl);

    const runSummary = {
      runId,
      completedAt: new Date().toISOString(),
      runMinutes,
      finalSnapshot,
      timelineSummary,
      dialogueTraceCount: tracesJsonl
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean).length,
      screenshots: artifacts.screenshots,
      pageErrorCount: artifacts.pageErrors.length,
      consoleErrorCount: artifacts.console.filter((entry) => entry.type === 'error').length,
    };

    writeJson(path.join(runDir, 'run-summary.json'), runSummary);
    writeJson(path.join(runDir, 'runner-events.json'), artifacts.runnerEvents);
    writeJson(path.join(runDir, 'console.json'), artifacts.console);
    writeJson(path.join(runDir, 'page-errors.json'), artifacts.pageErrors);

    return {
      runId,
      runDir,
      runSummary,
      devServerOutput: devServer?.getOutput() || '',
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    writeJson(path.join(runDir, 'run-error.json'), {
      runId,
      failedAt: new Date().toISOString(),
      message,
      stack: error instanceof Error ? error.stack : null,
      console: artifacts.console,
      pageErrors: artifacts.pageErrors,
      runnerEvents: artifacts.runnerEvents,
    });
    if (devServer?.getOutput) {
      writeText(path.join(runDir, 'dev-server.log'), devServer.getOutput());
    }
    throw error;
  } finally {
    if (browser) {
      await browser.close().catch(() => undefined);
    }
    if (devServer) {
      await devServer.stop();
      writeText(path.join(runDir, 'dev-server.log'), devServer.getOutput());
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const options = parseArgs();
  runE2E(options)
    .then((result) => {
      console.log(`[eval:e2e:run] run=${result.runId} traces=${result.runSummary.dialogueTraceCount} events=${result.runSummary.timelineSummary.totalEvents}`);
    })
    .catch((error) => {
      console.error(`[eval:e2e:run] ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    });
}
