import { describe, expect, test } from 'vitest';
import type { VoiceSettingsView } from '../../../../platform/tauri/voice-settings.js';
import {
  handsFreeKeycaps,
  TALK_KEYS_OPTIONS,
  needsRestart,
  talkKeycaps,
  voiceState,
  withPatch,
} from '../model/preferences.js';

const view = (enabled: boolean, active: boolean): VoiceSettingsView => ({
  preferences: { enabled, talkKeys: 'left_option', screenTool: 'pencil', voice: null, spokenReplies: true, wakeWord: false, dictation: true, dictateKey: 'left_control', dictationLanguage: null, dictationSounds: true },
  active,
  voices: ['Puck'],
  wakeStatus: null,
});

describe('talk keys', () => {
  test('the default is left option, first on offer', () => {
    expect(TALK_KEYS_OPTIONS[0]?.value).toBe('left_option');
  });

  test('the talk keycap names its side, and hands-free adds the command key beside it', () => {
    expect(talkKeycaps('left_option').map((key) => key.name)).toEqual(['left option']);
    expect(talkKeycaps('right_option').map((key) => key.symbol)).toEqual(['⌥']);
    expect(handsFreeKeycaps('left_option').map((key) => key.name)).toEqual(['left option', 'left command']);
    expect(handsFreeKeycaps('right_option').map((key) => key.symbol)).toEqual(['⌥', '⌘']);
  });

  test('the choices are the native ones, in the native order', () => {
    expect(TALK_KEYS_OPTIONS.map((option) => option.value)).toEqual(['left_option', 'right_option']);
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
