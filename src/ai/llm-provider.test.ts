// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ClaudeProvider, createProvider } from './llm-provider';

// ── Factory ──────────────────────────────────────────────────────────────────

describe('createProvider', () => {
  it('returns ClaudeProvider with given API key', () => {
    const provider = createProvider('sk-ant-test');
    expect(provider).toBeInstanceOf(ClaudeProvider);
    expect(provider.name).toBe('claude');
  });

  it('uses Haiku 4.5 model by default', () => {
    const provider = createProvider('sk-ant-test') as ClaudeProvider;
    expect(provider.model).toBe('claude-haiku-4-5-20251001');
  });

  it('allows overriding the model', () => {
    const provider = createProvider('sk-ant-test', 'claude-sonnet-4-20250514') as ClaudeProvider;
    expect(provider.model).toBe('claude-sonnet-4-20250514');
  });
});

// ── ClaudeProvider ───────────────────────────────────────────────────────────

describe('ClaudeProvider', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('generate() calls Anthropic API with correct headers and body', async () => {
    const mockResponse = {
      ok: true,
      json: async () => ({
        content: [{ text: 'Hello from Claude!' }],
      }),
    };

    vi.mocked(fetch).mockResolvedValueOnce(mockResponse as unknown as Response);

    const provider = new ClaudeProvider({ apiKey: 'sk-ant-test-key' });
    const result = await provider.generate('Say hello', {
      maxTokens: 100,
      temperature: 0.5,
      systemPrompt: 'Be brief',
      timeout: 5000,
    });

    expect(result).toBe('Hello from Claude!');

    const fetchCall = vi.mocked(fetch).mock.calls[0];
    expect(fetchCall[0]).toBe('https://api.anthropic.com/v1/messages');

    const reqInit = fetchCall[1]!;
    const headers = reqInit.headers as Record<string, string>;
    expect(headers['x-api-key']).toBe('sk-ant-test-key');
    expect(headers['anthropic-version']).toBe('2023-06-01');
    expect(headers['Content-Type']).toBe('application/json');

    const body = JSON.parse(reqInit.body as string);
    expect(body.model).toBe('claude-haiku-4-5-20251001');
    expect(body.max_tokens).toBe(100);
    expect(body.temperature).toBe(0.5);
    expect(body.messages).toEqual([{ role: 'user', content: 'Say hello' }]);
    expect(body.system).toBe('Be brief');
  });

  it('generate() uses correct defaults', async () => {
    const mockResponse = {
      ok: true,
      json: async () => ({ content: [{ text: 'ok' }] }),
    };
    vi.mocked(fetch).mockResolvedValueOnce(mockResponse as unknown as Response);

    const provider = new ClaudeProvider({ apiKey: 'sk-ant-key' });
    await provider.generate('test');

    const body = JSON.parse(vi.mocked(fetch).mock.calls[0][1]?.body as string);
    expect(body.max_tokens).toBe(256);
    expect(body.temperature).toBe(0.7);
  });

  it('generate() clamps temperature to 1.0', async () => {
    const mockResponse = {
      ok: true,
      json: async () => ({ content: [{ text: 'ok' }] }),
    };
    vi.mocked(fetch).mockResolvedValueOnce(mockResponse as unknown as Response);

    const provider = new ClaudeProvider({ apiKey: 'sk-ant-key' });
    await provider.generate('test', { temperature: 1.5 });

    const body = JSON.parse(vi.mocked(fetch).mock.calls[0][1]?.body as string);
    expect(body.temperature).toBe(1.0);
  });

  it('generate() throws on HTTP error with body snippet', async () => {
    const mockResponse = {
      ok: false,
      status: 401,
      text: async () => '{"error":"invalid_api_key"}',
    };
    vi.mocked(fetch).mockResolvedValueOnce(mockResponse as unknown as Response);

    const provider = new ClaudeProvider({ apiKey: 'sk-ant-bad' });
    await expect(provider.generate('hello')).rejects.toThrow('Claude API HTTP 401');
  });

  it('isAvailable() returns true when apiKey is set', async () => {
    const provider = new ClaudeProvider({ apiKey: 'sk-ant-test' });
    expect(await provider.isAvailable()).toBe(true);
  });

  it('isAvailable() returns false when apiKey is empty', async () => {
    const provider = new ClaudeProvider({ apiKey: '' });
    expect(await provider.isAvailable()).toBe(false);
  });
});
