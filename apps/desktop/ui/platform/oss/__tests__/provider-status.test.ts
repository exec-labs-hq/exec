import { expect, test } from 'vitest';

import type { OssProvidersStatus } from '../oss-providers.js';
import { activeDictationProvider, latestProviderStatus } from '../provider-status.js';

const field = (configured: boolean) => ({ configured, maskedHint: configured ? '****1234' : null, source: configured ? 'saved' as const : 'none' as const });
const status = (revision: number, dictationSyncing: boolean): OssProvidersStatus => ({
  ossMode: true, revision, dictationSyncing, gemini: field(false), openrouter: field(true),
});

test('a confirmation of the same revision replaces a waiting snapshot, never the reverse', () => {
  const waiting = status(4, true);
  const confirmed = status(4, false);
  expect(latestProviderStatus(waiting, confirmed)).toBe(confirmed);
  expect(latestProviderStatus(confirmed, waiting)).toBe(confirmed);
});

test('a newer revision wins and an older one is ignored', () => {
  const current = status(4, false);
  const newer = status(5, true);
  expect(latestProviderStatus(current, newer)).toBe(newer);
  expect(latestProviderStatus(newer, status(4, false))).toBe(newer);
});

test('Gemini is the dictation provider whenever it is set, otherwise OpenRouter, otherwise none', () => {
  expect(activeDictationProvider({ gemini: field(true), openrouter: field(true) })).toBe('gemini');
  expect(activeDictationProvider({ gemini: field(false), openrouter: field(true) })).toBe('openrouter');
  expect(activeDictationProvider({ gemini: field(false), openrouter: field(false) })).toBeNull();
  expect(activeDictationProvider(null)).toBeNull();
});
