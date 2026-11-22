/**
 * The input-transcription language hint resolved from OS locale or `EXEC_VOICE_LANGUAGE`.
 *
 * Resolved from the OS locale rather than hard-coded to English, so non-English
 * speakers keep their locale while unusable locales never fall through to
 * silent auto-detect on room noise.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { buildVoiceTaskInputPrompt } from '../src/voice-input/prompt.js';
import { resolveTranscriptionLanguage } from '../src/voice/realtime/sessionConfig.js';

test('the OS locale supplies the language hint', () => {
  assert.equal(resolveTranscriptionLanguage(undefined, 'en-GB'), 'en');
  assert.equal(resolveTranscriptionLanguage(undefined, 'fr-FR'), 'fr');
  assert.equal(resolveTranscriptionLanguage(undefined, 'pt-BR'), 'pt');
  assert.equal(resolveTranscriptionLanguage(undefined, 'ta'), 'ta');
});

test('an unusable locale falls back to English rather than auto-detect', () => {
  for (const locale of [undefined, '', ' ', 'x', '123']) {
    assert.equal(
      resolveTranscriptionLanguage(undefined, locale),
      'en',
      `locale ${JSON.stringify(locale)} must not fall through to auto-detect`,
    );
  }
});

test('an explicit override wins over the locale', () => {
  assert.equal(resolveTranscriptionLanguage('ta', 'en-US'), 'ta');
  assert.equal(resolveTranscriptionLanguage('  de  ', 'en-US'), 'de');
});

test('an explicitly empty override restores auto-detect', () => {
  assert.equal(resolveTranscriptionLanguage('', 'en-US'), undefined);
  assert.equal(resolveTranscriptionLanguage('   ', 'en-US'), undefined);
});

test('the dictation prompt embeds the resolved language hint only when present', () => {
  assert.match(buildVoiceTaskInputPrompt('ta'), /Default transcription language: ta/);
  assert.doesNotMatch(buildVoiceTaskInputPrompt(undefined), /Default transcription language:/);
});
