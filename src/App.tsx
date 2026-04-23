import { useCallback, useEffect, useRef, useState } from 'react';
import '@fontsource/press-start-2p';
import { RomLoader } from './ui/RomLoader';
import { RomStartPrompt } from './ui/RomStartPrompt';
import { DebugPanel } from './ui/DebugPanel';
import type { GameState as DebugGameState } from './ui/DebugPanel';
import { BattleOverlay } from './ui/BattleOverlay';
import { initEmulator, loadRom } from './emulator/mgba-init';
import type { EmulatorModule, RomStartMode } from './emulator/mgba-init';
import {
  pauseEmulator,
  resumeEmulator,
  setSpeed,
  pressButton,
  releaseButton,
  registerFrameCallback,
} from './emulator/emulator-controls';
import { MemoryReader } from './memory/reader';
import type { CalibrationDiagnostics } from './memory/reader';
import { sampleStartupCoherence } from './memory/startup-validation';
import { ClaudeProvider } from './ai/llm-provider';
import { AIEngine } from './engine/ai-engine';
import type { AIEngineState } from './engine/ai-engine';
import { ApiKeyInput } from './ui/ApiKeyInput';
import { getStoredApiKey, storeApiKey } from './ui/api-key-storage';
import {
  clearDialogueTraces,
  exportDialogueTracesAsJsonl,
  setActiveRunId,
} from './eval/trace-store';
import {
  clearE2ETimelineEvents,
  exportE2ETimelineJsonl,
  installE2EBridge,
  isE2EMode,
  recordE2ETimelineEvent,
  removeE2EBridge,
  type E2ESnapshot,
} from './eval/e2e-runtime';

// GBA native resolution × 3
const CANVAS_WIDTH = 720;
const CANVAS_HEIGHT = 480;

// Map keyboard keys to GBA button names (mGBA convention)
const KEY_MAP: Record<string, string> = {
  ArrowUp: 'UP',
  ArrowDown: 'DOWN',
  ArrowLeft: 'LEFT',
  ArrowRight: 'RIGHT',
  w: 'UP',
  a: 'LEFT',
  s: 'DOWN',
  d: 'RIGHT',
  z: 'A',
  j: 'A',
  x: 'B',
  k: 'B',
  Enter: 'START',
  Shift: 'SELECT',
};

const E2E_SPEED = {
  precision: 1,
  battle: 4,
  overworld: 8,
} as const;

function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const emulatorRef = useRef<EmulatorModule | null>(null);
  const aiEngineRef = useRef<AIEngine | null>(null);

  const [emulator, setEmulator] = useState<EmulatorModule | null>(null);
  const [romLoaded, setRomLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [debugVisible, setDebugVisible] = useState(false);
  const [aiEnabled, setAiEnabled] = useState(true);
  const [llmAvailable, setLlmAvailable] = useState<boolean | null>(null);
  const [pendingRomFile, setPendingRomFile] = useState<File | null>(null);

  // API key state — check env/storage on mount
  const [apiKey, setApiKey] = useState<string | null>(() => getStoredApiKey());

  // State driven by AIEngine
  const [gameState, setGameState] = useState<DebugGameState | null>(null);
  const [llmStatus, setLlmStatus] = useState<'idle' | 'generating' | 'error'>('idle');
  const [lastPrompt, setLastPrompt] = useState<string>('');
  const [lastResponse, setLastResponse] = useState<string>('');
  const [battleMessage, setBattleMessage] = useState<string | null>(null);
  const [battleTrainer, setBattleTrainer] = useState<string>('');
  const [calibrationDiagnostics, setCalibrationDiagnostics] = useState<CalibrationDiagnostics | null>(null);
  const [calibrationAttempts, setCalibrationAttempts] = useState(0);

  // Debug status bar state
  const frameCountRef = useRef(0);
  const [debugInfo, setDebugInfo] = useState({
    calibrated: false,
    frames: 0,
    lastEvent: 'none',
    status: 'idle' as 'idle' | 'generating' | 'error',
    apiConnected: false,
    calibrationScore: null as number | null,
    calibrationFailureReason: null as string | null,
  });

  const e2eEnabled = isE2EMode();
  const e2eAdaptiveSpeedRef = useRef(true);
  const e2eCurrentSpeedRef = useRef(1);
  const e2eManualSpeedRef = useRef<number | null>(null);
  const lastDialogueActiveRef = useRef(false);
  const lastBattleActiveRef = useRef(false);
  const lastLlmStatusRef = useRef<'idle' | 'generating' | 'error'>('idle');
  const romLoadedRef = useRef(romLoaded);
  const errorRef = useRef<string | null>(error);
  const debugInfoRef = useRef(debugInfo);
  const gameStateRef = useRef(gameState);
  const llmStatusRef = useRef(llmStatus);
  const aiEnabledRef = useRef(aiEnabled);

  useEffect(() => {
    romLoadedRef.current = romLoaded;
    errorRef.current = error;
    debugInfoRef.current = debugInfo;
    gameStateRef.current = gameState;
    llmStatusRef.current = llmStatus;
    aiEnabledRef.current = aiEnabled;
  }, [aiEnabled, debugInfo, error, gameState, llmStatus, romLoaded]);

  const waitFrames = useCallback(async (frames: number) => {
    const frameBudget = Math.max(0, Math.floor(frames));
    const target = frameCountRef.current + frameBudget;
    const deadline = Date.now() + Math.max(20_000, frameBudget * 200);
    while (frameCountRef.current < target) {
      if (Date.now() > deadline) {
        throw new Error(
          `Timed out waiting for ${frameBudget} frame(s). ` +
          `Current=${frameCountRef.current} target=${target}`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 16));
    }
  }, []);

  const applyE2ESpeed = useCallback((state: AIEngineState | null) => {
    if (!e2eEnabled || !romLoaded) return;

    const mod = emulatorRef.current;
    if (!mod) return;

    let target = e2eCurrentSpeedRef.current;
    if (e2eManualSpeedRef.current && e2eManualSpeedRef.current > 0) {
      target = e2eManualSpeedRef.current;
    } else if (e2eAdaptiveSpeedRef.current) {
      const isGenerating = state?.llmStatus === 'generating';
      const dialogueActive = Boolean(state?.gameState?.dialogueActive);
      const inBattle = Boolean(state?.gameState?.isInBattle);
      target = isGenerating || dialogueActive
        ? E2E_SPEED.precision
        : inBattle
          ? E2E_SPEED.battle
          : E2E_SPEED.overworld;
    }

    if (target !== e2eCurrentSpeedRef.current) {
      setSpeed(mod, target);
      e2eCurrentSpeedRef.current = target;
      recordE2ETimelineEvent('speed_changed', { target, adaptive: e2eAdaptiveSpeedRef.current });
    }
  }, [e2eEnabled, romLoaded]);

  // ── Initialize emulator ───────────────────────────────────────────────
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || emulatorRef.current) return;

    if (e2eEnabled) {
      recordE2ETimelineEvent('app_boot');
    }

    initEmulator(canvas)
      .then((module) => {
        emulatorRef.current = module;
        setEmulator(module);
        if (e2eEnabled) {
          // Headless automation can hit audio runtime issues; disable audio in E2E runs.
          try {
            module.pauseAudio();
            module.setVolume(0);
            recordE2ETimelineEvent('audio_disabled_for_e2e');
          } catch {
            // best-effort
          }
        }
        console.log('[Pokemon AI] Emulator initialized');
        recordE2ETimelineEvent('emulator_initialized');
      })
      .catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        setError(`Failed to initialize emulator: ${message}`);
        console.error('[Pokemon AI] Init error:', err);
        recordE2ETimelineEvent('emulator_init_error', { message });
      });
  }, [e2eEnabled]);

  // ── Handle ROM loading & AI engine bootstrap ──────────────────────────
  const startRom = useCallback(
    async (file: File, mode: RomStartMode) => {
      const mod = emulatorRef.current;
      if (!mod) return;

      try {
        setError(null);
        recordE2ETimelineEvent('rom_load_started', { name: file.name, size: file.size, mode });
        const success = await loadRom(mod, file, { mode });
        if (!success) {
          setError('Failed to load ROM. Make sure it is a valid Pokemon Emerald (US) ROM.');
          recordE2ETimelineEvent('rom_load_failed');
          return;
        }

        setRomLoaded(true);
        console.log('[Pokemon AI] ROM loaded:', file.name);
        recordE2ETimelineEvent('rom_loaded', { name: file.name });

        // ── Memory reader ──────────────────────────────────────────
        const reader = new MemoryReader();
        // mGBA extends EmscriptenModule which has HEAP* properties at runtime
        // but the published types don't expose them, so we cast through unknown.
        const emsMod = mod as unknown as import('./memory/reader').EmulatorMemory;
        reader.attach(emsMod);
        setCalibrationAttempts(0);
        setCalibrationDiagnostics(null);
        setDebugInfo((prev) => ({
          ...prev,
          calibrated: false,
          calibrationScore: null,
          calibrationFailureReason: null,
        }));

        const calibrateWithRetries = async (
          calibrationAttempt: number,
          minScore: number,
        ): Promise<boolean> => {
          setCalibrationAttempts(calibrationAttempt);
          for (let retry = 0; retry < 5; retry++) {
            const calibrated = reader.calibrate({
              expectedStartMode: mode,
              minScore,
            });
            const diagnostics = reader.getCalibrationDiagnostics();
            if (diagnostics) {
              setCalibrationDiagnostics(diagnostics);
              setDebugInfo((prev) => ({
                ...prev,
                calibrationScore: diagnostics.selectedScore,
                calibrationFailureReason: diagnostics.failureReason ?? null,
              }));
            }
            if (calibrated) {
              return true;
            }
            await new Promise((r) => setTimeout(r, 200));
          }
          return false;
        };

        const firstPassCalibrated = await calibrateWithRetries(1, 8);
        if (!firstPassCalibrated) {
          const diagnostics = reader.getCalibrationDiagnostics();
          console.error('[Pokemon AI] Memory calibration failed (pass 1)', diagnostics);
          setError('Memory calibration failed. Is this a US Pokemon Emerald ROM?');
          recordE2ETimelineEvent('memory_calibration_failed', {
            pass: 1,
            reason: diagnostics?.failureReason ?? 'calibration returned false',
          });
          setGameState({
            playerName: '???',
            badges: 0,
            mapGroup: 0,
            mapNumber: 0,
            party: [],
            isInBattle: false,
            dialogueActive: false,
          });
          return;
        }

        let coherence = await sampleStartupCoherence(reader, mode);
        if (!coherence.ok) {
          recordE2ETimelineEvent('startup_state_incoherent', {
            pass: 1,
            reason: coherence.reason,
          });
          const secondPassCalibrated = await calibrateWithRetries(2, 10);
          if (!secondPassCalibrated) {
            const diagnostics = reader.getCalibrationDiagnostics();
            console.error('[Pokemon AI] Memory calibration failed (pass 2)', diagnostics);
            setError('Memory calibration mismatch. Wrong RAM window selected. Reload ROM/save.');
            recordE2ETimelineEvent('memory_calibration_failed', {
              pass: 2,
              reason: diagnostics?.failureReason ?? 'calibration returned false',
            });
            return;
          }

          coherence = await sampleStartupCoherence(reader, mode);
          if (!coherence.ok) {
            const diagnostics = reader.getCalibrationDiagnostics();
            console.error('[Pokemon AI] Memory calibration mismatch after retry', {
              reason: coherence.reason,
              diagnostics,
            });
            setError('Memory calibration mismatch. Wrong RAM window selected. Reload ROM/save.');
            setDebugInfo((prev) => ({
              ...prev,
              calibrated: false,
              calibrationFailureReason: coherence.reason,
            }));
            recordE2ETimelineEvent('startup_state_incoherent', {
              pass: 2,
              reason: coherence.reason,
            });
            return;
          }
        }

        console.log('[Pokemon AI] Memory reader calibrated');
        console.log('[Pokemon AI] Memory offsets:', reader.getCalibrationInfo());
        setDebugInfo((prev) => ({ ...prev, calibrated: true }));
        recordE2ETimelineEvent('memory_calibrated', {
          ...reader.getCalibrationInfo(),
          mode,
        });
        recordE2ETimelineEvent('startup_state_coherent');

        // ── LLM provider ───────────────────────────────────────────
        const currentKey = apiKey ?? getStoredApiKey();
        console.log('[Pokemon AI] Key source:', apiKey ? 'state' : 'storage', 'key starts with:', currentKey?.slice(0, 10) ?? 'NULL');
        if (!currentKey) {
          setError('No API key configured. Please enter your Anthropic API key.');
          recordE2ETimelineEvent('api_key_missing');
          return;
        }
        const provider = new ClaudeProvider({ apiKey: currentKey });
        const available = await provider.isAvailable();
        setLlmAvailable(available);
        setDebugInfo((prev) => ({ ...prev, apiConnected: available }));
        if (!available) {
          setError('API key validation failed. Check your Anthropic API key.');
          console.warn('[Pokemon AI] Claude API not reachable or key invalid');
          recordE2ETimelineEvent('api_key_invalid');
          return;
        }
        recordE2ETimelineEvent('api_key_valid');

        // ── AI Engine ──────────────────────────────────────────────
        const engine = new AIEngine({
          provider,
          reader,
          pauseEmulator: () => pauseEmulator(mod),
          resumeEmulator: () => resumeEmulator(mod),
        });

        aiEngineRef.current = engine;
        console.log('[Pokemon AI] AI engine constructed');
        recordE2ETimelineEvent('ai_engine_constructed');

        // Subscribe to state changes
        engine.onStateChange((state: AIEngineState) => {
          const dialogueActive = Boolean(state.gameState?.dialogueActive);
          const inBattle = Boolean(state.gameState?.isInBattle);
          if (dialogueActive !== lastDialogueActiveRef.current) {
            recordE2ETimelineEvent(dialogueActive ? 'dialogue_opened' : 'dialogue_closed');
            lastDialogueActiveRef.current = dialogueActive;
          }
          if (inBattle !== lastBattleActiveRef.current) {
            recordE2ETimelineEvent(inBattle ? 'battle_entered' : 'battle_exited');
            lastBattleActiveRef.current = inBattle;
          }
          if (state.llmStatus !== lastLlmStatusRef.current) {
            recordE2ETimelineEvent('llm_status_changed', {
              from: lastLlmStatusRef.current,
              to: state.llmStatus,
            });
            lastLlmStatusRef.current = state.llmStatus;
          }

          if (state.gameState) {
            setGameState({
              playerName: state.gameState.playerName,
              badges: state.gameState.badges,
              mapGroup: state.gameState.mapGroup,
              mapNumber: state.gameState.mapNumber,
              party: state.gameState.party,
              isInBattle: state.gameState.isInBattle,
              dialogueActive: state.gameState.dialogueActive,
            });
          }
          setLlmStatus(state.llmStatus);
          setLastPrompt(state.lastPrompt);
          setLastResponse(state.lastResponse);
          setBattleMessage(state.battleOverlayMessage);
          setBattleTrainer(state.battleOverlayTrainer);
          setAiEnabled(state.isEnabled);

          // Feed the debug status bar
          setDebugInfo((prev) => ({
            ...prev,
            status: state.llmStatus,
            lastEvent: state.gameState?.dialogueActive ? 'dialogue' : prev.lastEvent === 'dialogue' ? 'dialogue-end' : prev.lastEvent,
          }));

          applyE2ESpeed(state);
        });

        // Register the per-frame callback
        console.log('[Pokemon AI] Registering frame callback');
        recordE2ETimelineEvent('frame_callback_registering');
        registerFrameCallback(mod, () => {
          engine.onFrame();
          frameCountRef.current += 1;
          // Update frame count in debug bar every 60 frames (~1 sec at 60fps)
          if (frameCountRef.current % 60 === 0) {
            setDebugInfo((prev) => ({ ...prev, frames: frameCountRef.current }));
          }
        });
        console.log('[Pokemon AI] Frame callback registered');
        recordE2ETimelineEvent('frame_callback_registered');

        // Ensure emulation is actively running for browser automation and bridge frame waits.
        console.log('[Pokemon AI] Resuming emulator');
        recordE2ETimelineEvent('emulator_resuming');
        resumeEmulator(mod);
        console.log('[Pokemon AI] Emulator resumed');
        recordE2ETimelineEvent('emulator_resumed');

        // Set initial placeholder game state
        setGameState({
          playerName: '...',
          badges: 0,
          mapGroup: 0,
          mapNumber: 0,
          party: [],
          isInBattle: false,
          dialogueActive: false,
        });

        console.log('[Pokemon AI] AI engine started');
        recordE2ETimelineEvent('ai_engine_started');
        applyE2ESpeed(engine.state);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error('[Pokemon AI] ROM load error:', err);
        setError(`Error loading ROM: ${message}`);
        recordE2ETimelineEvent('rom_load_exception', { message });
      }
    },
    [apiKey, applyE2ESpeed],
  );

  const handleRomSelected = useCallback((file: File) => {
    if (!emulatorRef.current) return;
    setError(null);
    setPendingRomFile(file);
  }, []);

  const handleRomModeSelected = useCallback((mode: RomStartMode) => {
    if (!pendingRomFile) return;
    const selected = pendingRomFile;
    setPendingRomFile(null);
    void startRom(selected, mode);
  }, [pendingRomFile, startRom]);

  const handleRomStartCanceled = useCallback(() => {
    setPendingRomFile(null);
  }, []);

  // ── Keyboard input ────────────────────────────────────────────────────
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Debug panel toggle
      if (e.key === 'F12' || (e.ctrlKey && e.key === 'd')) {
        e.preventDefault();
        setDebugVisible((v) => !v);
        return;
      }

      // AI toggle
      if (e.key === 'F1') {
        e.preventDefault();
        const engine = aiEngineRef.current;
        if (engine) {
          const next = !engine.state.isEnabled;
          engine.setEnabled(next);
          setAiEnabled(next);
          recordE2ETimelineEvent('ai_toggled', { enabled: next });
        }
        return;
      }

      // Forward GBA buttons
      const mod = emulatorRef.current;
      if (!mod || !romLoaded) return;
      const btn = KEY_MAP[e.key];
      if (btn) {
        e.preventDefault();
        pressButton(mod, btn);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const mod = emulatorRef.current;
      if (!mod || !romLoaded) return;
      const btn = KEY_MAP[e.key];
      if (btn) {
        e.preventDefault();
        releaseButton(mod, btn);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [romLoaded]);

  useEffect(() => {
    if (!e2eEnabled) return;

    const getSnapshot = (): E2ESnapshot => ({
      timestampMs: Date.now(),
      romLoaded: romLoadedRef.current,
      calibrated: debugInfoRef.current.calibrated,
      frameCount: frameCountRef.current,
      llmStatus: llmStatusRef.current,
      lastEvent: debugInfoRef.current.lastEvent,
      apiConnected: debugInfoRef.current.apiConnected,
      aiEnabled: aiEnabledRef.current,
      currentSpeed: e2eCurrentSpeedRef.current,
      adaptiveSpeedEnabled: e2eAdaptiveSpeedRef.current,
      hasError: Boolean(errorRef.current),
      errorMessage: errorRef.current,
      mapGroup: gameStateRef.current?.mapGroup ?? 0,
      mapNumber: gameStateRef.current?.mapNumber ?? 0,
      inBattle: Boolean(gameStateRef.current?.isInBattle),
      dialogueActive: Boolean(gameStateRef.current?.dialogueActive),
      playerName: gameStateRef.current?.playerName ?? '',
      badges: gameStateRef.current?.badges ?? 0,
    });

    installE2EBridge({
      setRunId: (runId: string) => {
        const trimmed = runId.trim();
        if (!trimmed) return;
        setActiveRunId(trimmed);
        recordE2ETimelineEvent('run_id_set', { runId: trimmed });
      },
      setApiKey: (nextApiKey: string) => {
        const trimmed = nextApiKey.trim();
        if (!trimmed) return;
        // Keep eval API keys scoped to the current browser session.
        storeApiKey(trimmed, false);
        setApiKey(trimmed);
        recordE2ETimelineEvent('api_key_set_by_e2e');
      },
      tap: async (button: string, frames: number = 2) => {
        const mod = emulatorRef.current;
        if (!mod) throw new Error('Emulator is not initialized');
        pressButton(mod, button);
        await waitFrames(frames);
        releaseButton(mod, button);
      },
      waitFrames,
      setSpeedMultiplier: (multiplier: number) => {
        const mod = emulatorRef.current;
        if (!mod) return;
        if (!Number.isFinite(multiplier) || multiplier <= 0) return;
        e2eAdaptiveSpeedRef.current = false;
        e2eManualSpeedRef.current = multiplier;
        setSpeed(mod, multiplier);
        e2eCurrentSpeedRef.current = multiplier;
        recordE2ETimelineEvent('speed_changed', { target: multiplier, adaptive: false });
      },
      setAdaptiveSpeedEnabled: (enabled: boolean) => {
        e2eAdaptiveSpeedRef.current = enabled;
        if (enabled) {
          e2eManualSpeedRef.current = null;
          applyE2ESpeed(aiEngineRef.current?.state ?? null);
        }
        recordE2ETimelineEvent('adaptive_speed_toggled', { enabled });
      },
      getSnapshot,
      exportDialogueTracesJsonl: () => exportDialogueTracesAsJsonl(),
      clearDialogueTraces: () => clearDialogueTraces(),
      exportTimelineJsonl: () => exportE2ETimelineJsonl(),
      clearTimeline: () => clearE2ETimelineEvents(),
      uploadSave: async (fileName: string, bytes: number[]) => {
        const mod = emulatorRef.current;
        if (!mod) throw new Error('Emulator is not initialized');
        const data = Uint8Array.from(bytes);
        const file = new File([data], fileName, { type: 'application/octet-stream' });

        await new Promise<void>((resolve, reject) => {
          let settled = false;
          const finish = (err?: unknown) => {
            if (settled) return;
            settled = true;
            if (err) {
              reject(err);
              return;
            }
            resolve();
          };

          const timer = setTimeout(() => finish(), 2000);
          try {
            mod.uploadSaveOrSaveState(file, () => {
              clearTimeout(timer);
              finish();
            });
          } catch (err) {
            clearTimeout(timer);
            finish(err);
          }
        });

        recordE2ETimelineEvent('save_uploaded', { fileName, bytes: data.length });
      },
    });

    recordE2ETimelineEvent('e2e_bridge_ready', { ...getSnapshot() });
    return () => removeE2EBridge();
  }, [applyE2ESpeed, e2eEnabled, waitFrames]);

  // ── Cleanup AI engine on unmount ──────────────────────────────────────
  useEffect(() => {
    return () => {
      aiEngineRef.current?.destroy();
    };
  }, []);

  // ── Render ────────────────────────────────────────────────────────────
  return (
    <div className="min-h-screen bg-gray-950 flex flex-col items-center justify-center">
      {/* Title */}
      <h1
        className="text-2xl text-white mb-6"
        style={{ fontFamily: '"Press Start 2P", monospace' }}
      >
        Pokemon AI
      </h1>

      {/* Error display */}
      {error && (
        <div className="mb-4 px-4 py-2 bg-red-900/50 border border-red-500 rounded text-red-300 text-sm max-w-lg text-center">
          {error}
        </div>
      )}

      {/* Game Canvas + overlays */}
      <div className="relative">
        <canvas
          ref={canvasRef}
          width={240}
          height={160}
          className={`border-4 border-gray-700 rounded-lg bg-black 
                     ${romLoaded ? `w-[${CANVAS_WIDTH}px] h-[${CANVAS_HEIGHT}px]` : 'w-[480px] h-[320px]'}
                     image-rendering-pixelated`}
          style={{
            imageRendering: 'pixelated',
            width: romLoaded ? CANVAS_WIDTH : 480,
            height: romLoaded ? CANVAS_HEIGHT : 320,
          }}
        />

        {/* API key input → ROM Loader overlay */}
        {!romLoaded && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/80 rounded-lg">
            {!apiKey ? (
              <ApiKeyInput onKeySubmit={(key) => setApiKey(key)} />
            ) : pendingRomFile ? (
              <RomStartPrompt
                romName={pendingRomFile.name}
                onContinue={() => handleRomModeSelected('continue')}
                onNewGame={() => handleRomModeSelected('new')}
                onCancel={handleRomStartCanceled}
              />
            ) : (
              <RomLoader onRomSelected={handleRomSelected} disabled={!emulator} />
            )}
          </div>
        )}

        {/* Battle overlay (rendered inside canvas container for correct positioning) */}
        {romLoaded && (
          <BattleOverlay message={battleMessage} trainerName={battleTrainer} />
        )}
      </div>

      {/* Status bar */}
      <div className="mt-4 flex items-center gap-4">
        <span
          className="text-xs text-gray-500"
          style={{ fontFamily: '"Press Start 2P", monospace' }}
        >
          {!emulator
            ? 'Initializing emulator...'
            : !romLoaded
              ? 'Waiting for ROM...'
              : 'Running'}
        </span>

        {/* AI status indicator */}
        {romLoaded && (
          <span
            className="flex items-center gap-2 text-xs"
            style={{ fontFamily: '"Press Start 2P", monospace' }}
          >
            <span
              className={`inline-block w-2 h-2 rounded-full ${
                aiEnabled
                  ? llmStatus === 'generating'
                    ? 'bg-blue-400 animate-pulse'
                    : llmStatus === 'error'
                      ? 'bg-red-400'
                      : 'bg-green-400'
                  : 'bg-gray-600'
              }`}
            />
            <span className={aiEnabled ? 'text-green-400' : 'text-gray-600'}>
              AI {aiEnabled ? 'ON' : 'OFF'}
            </span>
            {llmAvailable === false && (
              <span className="text-yellow-500 text-[10px]">(API error)</span>
            )}
          </span>
        )}

        {/* Keyboard hints */}
        {romLoaded && (
          <span className="text-[10px] text-gray-600">
            F1: AI toggle | Ctrl+D: debug
          </span>
        )}
      </div>

      {/* Debug Panel */}
      <DebugPanel
        gameState={gameState}
        llmStatus={llmStatus}
        lastPrompt={lastPrompt}
        lastResponse={lastResponse}
        calibrationAttempts={calibrationAttempts}
        calibrationDiagnostics={calibrationDiagnostics}
        calibrationFailureReason={debugInfo.calibrationFailureReason}
        visible={debugVisible}
        onToggle={() => setDebugVisible((v) => !v)}
      />

      {/* Always-visible debug status bar */}
      <div
        style={{
          position: 'fixed',
          bottom: 0,
          left: 0,
          right: 0,
          height: '28px',
          background: '#111827',
          borderTop: '1px solid #374151',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: '18px',
          fontFamily: '"Press Start 2P", monospace',
          fontSize: '9px',
          zIndex: 100,
          padding: '0 16px',
        }}
      >
        {/* Calibration */}
        <span style={{ color: debugInfo.calibrated ? '#4ade80' : '#f87171' }}>
          [CAL: {debugInfo.calibrated ? '✓' : '✗'}]
        </span>

        <span style={{ color: '#94a3b8' }}>
          [CScore: {debugInfo.calibrationScore ?? 0} | Try: {calibrationAttempts}]
        </span>

        <span style={{ color: debugInfo.calibrationFailureReason ? '#f87171' : '#64748b' }}>
          [CReason: {(debugInfo.calibrationFailureReason ?? 'none').slice(0, 28)}]
        </span>

        {/* Frame count */}
        <span style={{ color: '#94a3b8' }}>
          [Frames: {debugInfo.frames.toLocaleString()}]
        </span>

        {/* Last dialogue event */}
        <span
          style={{
            color:
              debugInfo.lastEvent === 'dialogue'
                ? '#facc15'
                : debugInfo.lastEvent === 'dialogue-end'
                  ? '#94a3b8'
                  : '#64748b',
          }}
        >
          [Dialogue: {debugInfo.lastEvent}]
        </span>

        {/* AI status */}
        <span
          style={{
            color:
              debugInfo.status === 'generating'
                ? '#60a5fa'
                : debugInfo.status === 'error'
                  ? '#f87171'
                  : '#4ade80',
          }}
        >
          [AI: {debugInfo.status}]
        </span>

        {/* Ollama connection */}
        <span style={{ color: debugInfo.apiConnected ? '#4ade80' : '#f87171' }}>
          [Haiku: {debugInfo.apiConnected ? '✓' : '✗'}]
        </span>
      </div>
    </div>
  );
}

export default App;
