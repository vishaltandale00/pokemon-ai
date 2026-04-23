const STORAGE_KEY = 'pokemon-ai-api-key';

/** Read API key: env var first, then sessionStorage, then localStorage. */
export function getStoredApiKey(): string | null {
  // 1. Vite env var (for local dev)
  const envKey = import.meta.env.VITE_ANTHROPIC_API_KEY;
  if (envKey) return envKey;

  // 2. sessionStorage (current tab only, cleared on close)
  const sessionKey = sessionStorage.getItem(STORAGE_KEY);
  if (sessionKey) return sessionKey;

  // 3. localStorage (persisted across sessions, user opted in)
  return localStorage.getItem(STORAGE_KEY);
}

/** Store API key. Always in sessionStorage; optionally in localStorage. */
export function storeApiKey(key: string, persist: boolean): void {
  sessionStorage.setItem(STORAGE_KEY, key);
  if (persist) {
    localStorage.setItem(STORAGE_KEY, key);
  } else {
    localStorage.removeItem(STORAGE_KEY);
  }
}

/** Clear stored API key from all storage. */
export function clearApiKey(): void {
  sessionStorage.removeItem(STORAGE_KEY);
  localStorage.removeItem(STORAGE_KEY);
}
