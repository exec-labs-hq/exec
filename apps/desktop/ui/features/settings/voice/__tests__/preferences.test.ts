import { describe, expect, test } from 'vitest';
import type { VoiceSettingsView } from '../../../../platform/tauri/voice-settings.js';
import {
  TALK_KEYS_OPTIONS,
  needsRestart,
  talkKeycaps,
  voiceState,
  withPatch,
} from '../model/preferences.js';

const view = (enabled: boolean, active: boolean): VoiceSettingsView => ({
  preferences: { enabled, talkKeys: 'option_command', voice: null, spokenReplies: true },
  active,
  voices: ['marin'],
});

describe('talk keys', () => {
  test('the default pair is first and every pair has two different keycaps', () => {
    expect(TALK_KEYS_OPTIONS[0]?.value).toBe('option_command');
    for (const { value } of TALK_KEYS_OPTIONS) {
      const [first, second] = talkKeycaps(value);
      expect(first?.name).not.toBe(second?.name);
    }
  });

  test('the keycaps name the right-hand keys of the pair', () => {
    expect(talkKeycaps('option_command').map((key) => key.name)).toEqual(['right option', 'right command']);
    expect(talkKeycaps('command_control').map((key) => key.symbol)).toEqual(['⌘', '⌃']);
  });

  test('the choices are the native ones, in the native order', () => {
    expect(TALK_KEYS_OPTIONS.map((option) => option.value)).toEqual(['option_command', 'option_control', 'command_control']);
  });
});

test('a patch changes only what it names and never mutates the original', () => {
  const original = view(false, false).preferences;
  const next = withPatch(original, { enabled: true });
  expect(next).toEqual({ ...original, enabled: true });
  expect(original.enabled).toBe(false);
});

describe('voice state', () => {
  test('on, off and waiting for a restart are told apart', () => {
    expect(voiceState(view(true, true))).toBe('running');
    expect(voiceState(view(false, false))).toBe('off');
    expect(voiceState(view(true, false))).toBe('restart');
    expect(voiceState(view(false, true))).toBe('restart');
  });

  test('only a differing choice needs a restart', () => {
    expect(needsRestart(view(true, true))).toBe(false);
    expect(needsRestart(view(false, true))).toBe(true);
  });
});
