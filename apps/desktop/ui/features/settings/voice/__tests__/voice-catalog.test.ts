import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

import { VOICE_FACES } from '../../../../components/icons/index.js';
import { DEFAULT_VOICE, voiceName, voiceTrait } from '../model/preferences.js';

const root = resolve(fileURLToPath(import.meta.url), '../../../../../../../..');
const source = (path: string): string => readFileSync(resolve(root, path), 'utf8');
const quoted = (text: string): string[] => [...text.matchAll(/"([a-z]+)"/g)].map((match) => match[1]!);

const rust = quoted(/VOICES: \[&str; \d+\] = \[([^\]]*)\]/.exec(source('apps/desktop/src-tauri/src/voice_settings/model.rs'))![1]!);
const go = quoted(/var Voices = \[\]string\{([^}]*)\}/.exec(source('services/api/internal/voicepreview/preview.go'))![1]!);

test('the desktop and the API offer exactly the same voices', () => {
  expect(rust).toHaveLength(10);
  expect([...go].sort()).toEqual([...rust].sort());
});

test('every offered voice has its own name, trait and face, and the default is offered', () => {
  expect(rust).toContain(DEFAULT_VOICE);
  for (const voice of rust) {
    expect(voiceName(voice), voice).not.toBe('Another voice');
    expect(voiceTrait(voice), voice).not.toBe('');
    expect(VOICE_FACES[voice], voice).toBeDefined();
  }
  expect(new Set(rust.map(voiceName)).size).toBe(rust.length);
});

test('no shown name is a provider voice name', () => {
  const shown = rust.map((voice) => voiceName(voice).toLowerCase());
  for (const voice of rust) expect(shown).not.toContain(voice);
});

test('every layer defaults to the same voice the picker shows as Baymax', () => {
  expect(source('packages/core/src/config.ts')).toContain(`realtimeVoice: '${DEFAULT_VOICE}'`);
  expect(source('services/api/internal/config/config.go')).toContain(`"EXEC_REALTIME_VOICE", "${DEFAULT_VOICE}"`);
  expect(source('.env.example')).toContain(`EXEC_REALTIME_VOICE=${DEFAULT_VOICE}`);
});
