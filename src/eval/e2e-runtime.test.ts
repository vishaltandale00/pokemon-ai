import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isE2EMode } from './e2e-runtime';

const BASE_PATH = '/';

describe('isE2EMode', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.history.replaceState({}, '', BASE_PATH);
  });

  afterEach(() => {
    window.localStorage.clear();
    window.history.replaceState({}, '', BASE_PATH);
  });

  it('returns false on normal routes even when legacy storage key exists', () => {
    window.localStorage.setItem('pokemon-ai-e2e-enabled', '1');
    window.history.replaceState({}, '', '/play');
    expect(isE2EMode()).toBe(false);
  });

  it('returns true only when e2e query is explicitly set to 1', () => {
    window.history.replaceState({}, '', '/?e2e=1');
    expect(isE2EMode()).toBe(true);
  });

  it('returns false for any other query value', () => {
    window.history.replaceState({}, '', '/?e2e=0');
    expect(isE2EMode()).toBe(false);
  });
});
