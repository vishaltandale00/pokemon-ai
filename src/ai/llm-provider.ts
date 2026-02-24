/**
 * LLM Provider — Claude Haiku 4.5 via Anthropic Messages API.
 *
 * In development, requests go through the Vite proxy (/api/anthropic → api.anthropic.com)
 * to avoid CORS issues. In production, set VITE_ANTHROPIC_API_URL to your proxy endpoint.
 */

// Use Vite proxy in dev, direct URL in tests/prod (can be overridden via env)
const API_BASE_URL =
  typeof window !== 'undefined'
    ? '/api/anthropic'                          // browser: use Vite proxy
    : 'https://api.anthropic.com';              // Node (tests): direct

export interface GenerateOptions {
  maxTokens?: number;     // default 256
  temperature?: number;   // default 0.7
  systemPrompt?: string;
  timeout?: number;       // default 15000ms
}

export interface LLMProvider {
  generate(prompt: string, options?: GenerateOptions): Promise<string>;
  isAvailable(): Promise<boolean>;
  name: string;
}

// ── ClaudeProvider ──────────────────────────────────────────────────────────

export class ClaudeProvider implements LLMProvider {
  readonly name = 'claude';
  private readonly apiKey: string;
  readonly model: string;
  private readonly baseUrl: string;

  constructor(config: { apiKey: string; model?: string; baseUrl?: string }) {
    this.apiKey = config.apiKey;
    this.model = config.model ?? 'claude-haiku-4-5-20251001';
    this.baseUrl = config.baseUrl ?? API_BASE_URL;
  }

  async generate(prompt: string, options?: GenerateOptions): Promise<string> {
    const maxTokens = options?.maxTokens ?? 256;
    const temperature = Math.min(options?.temperature ?? 0.7, 1.0);
    const timeout = options?.timeout ?? 15000;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);

    try {
      const body: Record<string, unknown> = {
        model: this.model,
        max_tokens: maxTokens,
        temperature,
        messages: [{ role: 'user', content: prompt }],
      };

      if (options?.systemPrompt) {
        body.system = options.systemPrompt;
      }

      const res = await fetch(`${this.baseUrl}/v1/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': this.apiKey,
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true',
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        throw new Error(`Claude API HTTP ${res.status}: ${errBody.slice(0, 200)}`);
      }

      const json = await res.json();
      return json.content[0].text;
    } finally {
      clearTimeout(timer);
    }
  }

  async isAvailable(): Promise<boolean> {
    // Trust the key format — actual validation happens on first real request.
    // Making a test API call here would add latency and cost on every page load.
    return !!this.apiKey;
  }
}

// ── Factory ─────────────────────────────────────────────────────────────────

export function createProvider(apiKey: string, model?: string): LLMProvider {
  return new ClaudeProvider({ apiKey, model });
}
