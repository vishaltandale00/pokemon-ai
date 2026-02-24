/**
 * NPC dialogue pipeline.
 *
 *  Flow:
 * 1. Dialogue detector fires 'opened' event
 * 2. Pauses emulator (prevents race with text buffer writes)
 * 3. Reads original text from gStringVar4
 * 4. Calls LLM with game state context
 * 5. Encodes response to Gen3 text
 * 6. Writes encoded text back to gStringVar4
 * 7. Resumes emulator
 *
 * The game's own text renderer then displays the AI-generated text.
 */

import type { LLMProvider } from './llm-provider';
import type { MemoryReader } from '../memory/reader';
import { encodeGen3Text, decodeGen3Text } from '../memory/gen3-text';
import { EWRAM_STRING_VAR4, STRING_VAR4_SIZE, GEN3_TERMINATOR } from '../memory/addresses';
import type { PokemonSummary } from '../memory/pokemon-data';
import { buildNPCDialoguePrompt, buildDialogueSystemPrompt } from './context-builder';
import type { DialogueContext } from './context-builder';
import { getRecentEvents, loadJournal } from './game-journal';
import type { DialogueTraceRecord } from '../eval/types';
import { hashText } from '../eval/hash';
import { getActiveRunId, recordDialogueTrace } from '../eval/trace-store';
import { recordE2ETimelineEvent } from '../eval/e2e-runtime';

/** Max bytes to scan for a 0xFF terminator to consider the buffer "populated". */
const MAX_VALID_TEXT_LENGTH = 500;
const DIALOGUE_PROMPT_VERSION = 'npc-dialogue-v1';
const DIALOGUE_SYSTEM_PROMPT_VERSION = 'npc-dialogue-system-v1';
const DIALOGUE_GENERATE_OPTIONS = {
  maxTokens: 96,
  temperature: 0.65,
  timeout: 120000,
} as const;

/** Check whether the raw byte buffer contains a properly terminated Gen3 string. */
function hasValidGen3Text(bytes: Uint8Array): boolean {
  // A valid Gen3 string must have a 0xFF terminator within a reasonable range
  // and contain at least a few alphanumeric characters (0xA1–0xEE range).
  let terminatorIdx = -1;
  let alphaCount = 0;

  for (let i = 0; i < Math.min(bytes.length, MAX_VALID_TEXT_LENGTH); i++) {
    if (bytes[i] === GEN3_TERMINATOR) {
      terminatorIdx = i;
      break;
    }
    // Count characters in the printable range (letters + digits: 0xA1–0xEE)
    if (bytes[i] >= 0xa1 && bytes[i] <= 0xee) {
      alphaCount++;
    }
  }

  // Must have a terminator and at least 2 printable characters
  return terminatorIdx > 0 && alphaCount >= 2;
}

/** Collapse spacing/placeholders so quality checks and prompts are stable. */
function normalizeDecodedText(text: string): string {
  return text
    .replace(/\{PLAYER\}/g, 'PLAYER')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Heuristic: filter out obvious decode noise before prompting the LLM. */
function isLikelyReadableDialogue(text: string): boolean {
  if (text.length < 3) return false;

  const letters = (text.match(/[A-Za-z]/g) ?? []).length;
  const words = text.split(' ').filter(Boolean).length;
  const allowedChars = (text.match(/[A-Za-z0-9 .,!?'"():;\-/%&+]/g) ?? []).length;
  const allowedRatio = allowedChars / text.length;

  return letters >= 3 && words >= 1 && allowedRatio >= 0.7;
}

function classifyDecodedDialogue(text: string): 'readable' | 'too_short' | 'garbled' {
  if (text.length < 3) return 'too_short';
  return isLikelyReadableDialogue(text) ? 'readable' : 'garbled';
}

function createTraceEventId(): string {
  return `evt-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

function getProviderModel(provider: LLMProvider): string {
  const typed = provider as LLMProvider & { model?: string };
  if (typed.model) return `${provider.name}:${typed.model}`;
  return provider.name;
}

export interface DialoguePipelineConfig {
  provider: LLMProvider;
  reader: MemoryReader;
  pauseEmulator: () => void;
  resumeEmulator: () => void;
  onGenerating?: () => void;
  onComplete?: (original: string, generated: string) => void;
  onError?: (error: Error) => void;
  enabled?: boolean;
}

export class DialoguePipeline {
  private config: DialoguePipelineConfig;
  private processing: boolean = false;
  private _enabled: boolean;

  constructor(config: DialoguePipelineConfig) {
    this.config = config;
    this._enabled = config.enabled ?? true;
  }

  get enabled(): boolean {
    return this._enabled;
  }

  set enabled(value: boolean) {
    this._enabled = value;
  }

  get isProcessing(): boolean {
    return this.processing;
  }

  /**
   * Called when dialogue is detected as opened.
   * Reads the original text, generates AI replacement, and writes it back.
   */
  async onDialogueOpened(gameState: {
    playerName: string;
    badges: number;
    mapGroup: number;
    mapNumber: number;
    party: PokemonSummary[];
  }): Promise<void> {
    if (!this._enabled || this.processing) return;

    this.processing = true;

    try {
      const runId = getActiveRunId();
      const episodeId = `${runId}-episode`;
      const eventId = createTraceEventId();
      let retryCount = 0;
      let usedFallbackSource = false;
      let llmLatencyMs = 0;
      recordE2ETimelineEvent('pipeline_started', { runId, eventId });

      // 1. Yield first so we exit the synchronous mGBA frame callback,
      //    then pause — calling pauseGame() inside videoFrameEndedCallback deadlocks.
      await new Promise(r => setTimeout(r, 0));
      this.config.pauseEmulator();

      // 2. Poll the text buffer — the game's script engine may not have finished
      //    writing gStringVar4 by the time sFieldMessageBoxMode transitions.
      //    Resume briefly between attempts to let the emulator advance frames.
      const MAX_ATTEMPTS = 8;
      const POLL_DELAY_MS = 50; // 3 frames at 60fps per attempt
      let originalText = '';
      let sawGarbledBuffer = false;

      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
        retryCount = attempt + 1;
        // Wait for the script engine to populate the buffer
        if (attempt === 0) {
          // First attempt: small delay for in-flight frame to finish
          await new Promise(r => setTimeout(r, 32));
        } else {
          // Subsequent attempts: briefly resume emulator to let it advance
          this.config.resumeEmulator();
          await new Promise(r => setTimeout(r, POLL_DELAY_MS));
          this.config.pauseEmulator();
          await new Promise(r => setTimeout(r, 16));
        }

        const bytes = this.config.reader.readBytes(
          EWRAM_STRING_VAR4,
          STRING_VAR4_SIZE,
        );

        if (hasValidGen3Text(bytes)) {
          const decoded = normalizeDecodedText(decodeGen3Text(bytes));
          const classification = classifyDecodedDialogue(decoded);
          if (classification === 'readable') {
            originalText = decoded;
            console.log(`[DialoguePipeline] Read text (attempt ${attempt + 1}):`, JSON.stringify(originalText));
            recordE2ETimelineEvent('pipeline_source_ready', { eventId, attempt: attempt + 1 });
            break;
          }

          if (classification === 'garbled') {
            sawGarbledBuffer = true;
            console.log(`[DialoguePipeline] Buffer decoded as garbled text (attempt ${attempt + 1}), retrying...`);
            recordE2ETimelineEvent('pipeline_source_garbled', { eventId, attempt: attempt + 1 });
          } else {
            console.log(`[DialoguePipeline] Buffer text too short (attempt ${attempt + 1}), retrying...`);
            recordE2ETimelineEvent('pipeline_source_short', { eventId, attempt: attempt + 1 });
          }
          continue;
        }

        console.log(`[DialoguePipeline] Buffer not ready (attempt ${attempt + 1}/${MAX_ATTEMPTS}), retrying...`);
        recordE2ETimelineEvent('pipeline_source_not_ready', { eventId, attempt: attempt + 1 });
      }

      // If we never got clean text, either use a safe fallback (garbled buffer)
      // or skip entirely (buffer never became valid).
      if (originalText.trim().length < 3) {
        if (sawGarbledBuffer) {
          originalText = 'The NPC says a short line to the player.';
          usedFallbackSource = true;
          console.log('[DialoguePipeline] Using fallback source line for LLM prompt');
          recordE2ETimelineEvent('pipeline_source_fallback_used', { eventId });
        } else {
          console.log('[DialoguePipeline] No valid text after polling, resuming:', JSON.stringify(originalText));
          recordE2ETimelineEvent('pipeline_skipped_no_source', { eventId });
          this.config.resumeEmulator();
          this.processing = false;
          return;
        }
      }

      this.config.onGenerating?.();

      // 3. Build context and call LLM
      const journal = loadJournal();
      const context: DialogueContext = {
        playerName: gameState.playerName,
        badges: gameState.badges,
        mapGroup: gameState.mapGroup,
        mapNumber: gameState.mapNumber,
        originalText,
        party: gameState.party,
        recentEvents: getRecentEvents(journal),
      };

      const prompt = buildNPCDialoguePrompt(context);
      const systemPrompt = buildDialogueSystemPrompt();

      console.log('[DialoguePipeline] Calling LLM with prompt length:', prompt.length);
      recordE2ETimelineEvent('pipeline_llm_start', { eventId, promptLength: prompt.length });

      let generated: string;
      try {
        const startedAt = Date.now();
        generated = await this.config.provider.generate(prompt, {
          systemPrompt,
          maxTokens: DIALOGUE_GENERATE_OPTIONS.maxTokens,
          temperature: DIALOGUE_GENERATE_OPTIONS.temperature,
          timeout: DIALOGUE_GENERATE_OPTIONS.timeout, // Qwen3 4B thinking mode needs 30-90s
        });
        llmLatencyMs = Date.now() - startedAt;
        console.log('[DialoguePipeline] LLM response:', JSON.stringify(generated));
        recordE2ETimelineEvent('pipeline_llm_success', { eventId, latencyMs: llmLatencyMs });
      } catch (llmErr) {
        // LLM failed — fall back to original text
        console.warn('[DialoguePipeline] LLM failed, keeping original text:', llmErr);
        recordE2ETimelineEvent('pipeline_llm_error', {
          eventId,
          message: llmErr instanceof Error ? llmErr.message : String(llmErr),
        });
        this.recordTrace({
          runId,
          episodeId,
          eventId,
          timestampMs: Date.now(),
          context: {
            playerName: gameState.playerName,
            badges: gameState.badges,
            mapGroup: gameState.mapGroup,
            mapNumber: gameState.mapNumber,
            party: gameState.party.map((member) => ({
              speciesName: member.speciesName,
              level: member.level,
              nickname: member.nickname || undefined,
            })),
          },
          sourceText: originalText,
          generatedText: originalText,
          promptVersion: DIALOGUE_PROMPT_VERSION,
          promptHash: hashText(prompt),
          systemPromptVersion: DIALOGUE_SYSTEM_PROMPT_VERSION,
          systemPromptHash: hashText(systemPrompt),
          model: getProviderModel(this.config.provider),
          params: {
            temperature: DIALOGUE_GENERATE_OPTIONS.temperature,
            maxTokens: DIALOGUE_GENERATE_OPTIONS.maxTokens,
            timeoutMs: DIALOGUE_GENERATE_OPTIONS.timeout,
          },
          pipeline: {
            retryCount,
            usedGarbledFallback: usedFallbackSource,
            llmError: true,
            latencyMs: llmLatencyMs,
          },
        });
        this.config.resumeEmulator();
        this.processing = false;
        return;
      }

      // 4. Clean up the generated text
      generated = generated.trim();
      // Remove any quotes the LLM might wrap around the text
      generated = generated.replace(/^["']|["']$/g, '');
      // Collapse newlines/whitespace and hard-cap to intended dialogue budget.
      generated = generated.replace(/\s+/g, ' ').trim();
      if (generated.length > 70) {
        generated = generated.slice(0, 70).trim();
      }

      const finalText = generated;

      // 5. Encode to Gen3 text and write to memory
      const encoded = encodeGen3Text(finalText, STRING_VAR4_SIZE - 1);
      this.config.reader.writeBytes(EWRAM_STRING_VAR4, encoded);
      console.log('[DialoguePipeline] Wrote AI text to memory:', JSON.stringify(finalText));
      recordE2ETimelineEvent('pipeline_text_written', {
        eventId,
        length: finalText.length,
        usedFallbackSource,
      });

      this.recordTrace({
        runId,
        episodeId,
        eventId,
        timestampMs: Date.now(),
        context: {
          playerName: gameState.playerName,
          badges: gameState.badges,
          mapGroup: gameState.mapGroup,
          mapNumber: gameState.mapNumber,
          party: gameState.party.map((member) => ({
            speciesName: member.speciesName,
            level: member.level,
            nickname: member.nickname || undefined,
          })),
        },
        sourceText: originalText,
        generatedText: finalText,
        promptVersion: DIALOGUE_PROMPT_VERSION,
        promptHash: hashText(prompt),
        systemPromptVersion: DIALOGUE_SYSTEM_PROMPT_VERSION,
        systemPromptHash: hashText(systemPrompt),
        model: getProviderModel(this.config.provider),
        params: {
          temperature: DIALOGUE_GENERATE_OPTIONS.temperature,
          maxTokens: DIALOGUE_GENERATE_OPTIONS.maxTokens,
          timeoutMs: DIALOGUE_GENERATE_OPTIONS.timeout,
        },
        pipeline: {
          retryCount,
          usedGarbledFallback: usedFallbackSource,
          llmError: false,
          latencyMs: llmLatencyMs,
        },
      });

      // 6. Resume emulator
      this.config.resumeEmulator();

      this.config.onComplete?.(originalText, finalText);
    } catch (error) {
      // Ensure emulator is resumed even on unexpected errors
      try {
        this.config.resumeEmulator();
      } catch {
        // swallow
      }
      recordE2ETimelineEvent('pipeline_unhandled_error', {
        message: error instanceof Error ? error.message : String(error),
      });
      this.config.onError?.(error as Error);
    } finally {
      this.processing = false;
      recordE2ETimelineEvent('pipeline_finished');
    }
  }

  private recordTrace(record: DialogueTraceRecord): void {
    try {
      recordDialogueTrace(record);
    } catch {
      // Trace capture should never break gameplay.
    }
  }
}
