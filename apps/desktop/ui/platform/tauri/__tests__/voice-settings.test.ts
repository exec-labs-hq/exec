import { afterEach, expect, test, vi } from 'vitest';
import type { VoicePreferences, VoiceSettingsView } from '../voice-settings.js';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn() }));
vi.mock('../client.js', () => ({ invokeFinite: mocks.invokeFinite }));

const preferences: VoicePreferences = {
  enabled: true,
  talkKeys: 'right_option',
  screenTool: 'area',
  voice: 'cedar',
  spokenReplies: false,
  wakeWord: false,
  dictation: true,
  dictateKey: 'right_control',
  dictationLanguage: 'hi',
  dictationSounds: false,
};

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.clearAllMocks();
  vi.resetModules();
});

test('native reads and writes go through the finite commands with the exact wire names', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  const view: VoiceSettingsView = { preferences, active: false, voices: ['marin', 'cedar'], wakeStatus: null };
  mocks.invokeFinite.mockResolvedValue(view);
  const { voiceSettingsGet, voiceSettingsSet } = await import('../voice-settings.js');

  await expect(voiceSettingsGet()).resolves.toBe(view);
  await expect(voiceSettingsSet(preferences)).resolves.toBe(view);
  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['voice_settings_get'],
    ['voice_settings_set', { preferences }],
  ]);
});

test('browser preview keeps edits in memory and never calls the native shell', async () => {
  const { voiceSettingsGet, voiceSettingsSet } = await import('../voice-settings.js');
  const before = await voiceSettingsGet();
  expect(before.preferences.enabled).toBe(true);
  expect(before.active).toBe(true);
  expect(before.voices.length).toBeGreaterThan(0);

  const disabled = { ...preferences, enabled: false };
  const saved = await voiceSettingsSet(disabled);
  expect(saved.preferences).toEqual(disabled);
  expect((await voiceSettingsGet()).preferences).toEqual(disabled);
  expect(saved.active, 'startup state changes only after a restart').toBe(true);
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
});

test('whether replies are spoken is known only after preferences were read, and follows every change', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  const { spokenRepliesEnabled, voiceSettingsGet, voiceSettingsSet } = await import('../voice-settings.js');
  expect(spokenRepliesEnabled(), 'unknown means the older text-only behavior').toBe(false);

  mocks.invokeFinite.mockResolvedValueOnce({ preferences: { ...preferences, spokenReplies: true }, active: true, voices: [] });
  await voiceSettingsGet();
  expect(spokenRepliesEnabled()).toBe(true);

  mocks.invokeFinite.mockResolvedValueOnce({ preferences: { ...preferences, spokenReplies: false }, active: true, voices: [] });
  await voiceSettingsSet({ ...preferences, spokenReplies: false });
  expect(spokenRepliesEnabled()).toBe(false);
});
