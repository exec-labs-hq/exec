/**
 * The realtime input-transcription language hint.
 *
 * RCA 2026-07-31: Exec answered in French on an English machine.
 *
 * Two causes, both of which had to be fixed for the symptom to go away:
 *
 * 1. `buildSessionUpdate` sent `transcription: { model }` with no `language`, so
 *    the provider auto-detected per utterance. An always-open microphone feeds it
 *    silence and room noise, and auto-detect on non-speech reliably picks a wrong
 *    language.
 * 2. `prompts/roles/realtime-host.md` never pinned a reply language, so once a
 *    wrong language was detected the model happily continued in it.
 *
 * The hint is resolved from the OS locale rather than hard-coded to English,
 * because forcing English on a non-English user would be a different bug.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import {
  buildSessionUpdate,
  resolveTranscriptionLanguage,
} from '../src/voice/realtime/sessionConfig.js';

function sessionUpdate(transcriptionLanguage?: string): Record<string, unknown> {
  const payload = buildSessionUpdate({
    model: 'gpt-realtime',
    voice: 'ash',
    noiseReduction: 'near_field',
    turnDetection: 'server_vad',
    instructions: 'be brief',
    transcriptionLanguage,
  });
  return (payload.session as Record<string, unknown>) ?? {};
}

function transcription(transcriptionLanguage?: string): Record<string, unknown> {
  const session = sessionUpdate(transcriptionLanguage);
  const audio = session.audio as { input: { transcription: Record<string, unknown> } };
  return audio.input.transcription;
}

test('the OS locale supplies the language hint', () => {
  assert.equal(resolveTranscriptionLanguage(undefined, 'en-GB'), 'en');
  assert.equal(resolveTranscriptionLanguage(undefined, 'fr-FR'), 'fr');
  assert.equal(resolveTranscriptionLanguage(undefined, 'pt-BR'), 'pt');
  assert.equal(resolveTranscriptionLanguage(undefined, 'ta'), 'ta');
});

/**
 * The default must never be "let the provider guess", because guessing on silence
 * is what produced the French bug.
 */
test('an unusable locale falls back to English rather than auto-detect', () => {
  // `Intl.getCanonicalLocales` throws RangeError on each of these.
  //
  // Note what is *not* asserted: a string like `not-a-locale-at-all` is a
  // structurally valid BCP-47 tag whose primary subtag is `not`, and no validator
  // can reject it. An earlier version of this test claimed otherwise and was
  // wrong. What matters is that a locale the platform rejects never becomes a
  // silent auto-detect.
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

/** Deliberate code-switching stays possible, but only when asked for. */
test('an explicitly empty override restores auto-detect', () => {
  assert.equal(resolveTranscriptionLanguage('', 'en-US'), undefined);
  assert.equal(resolveTranscriptionLanguage('   ', 'en-US'), undefined);
});

test('the session payload carries the resolved language', () => {
  assert.deepEqual(transcription('en'), {
    model: 'gpt-4o-mini-transcribe',
    language: 'en',
  });
  assert.equal(transcription('ta').language, 'ta');
});

/**
 * When auto-detect is requested the key must be absent, not `undefined`: a
 * present-but-null field is a different thing to the provider than no field.
 */
test('auto-detect omits the language key entirely', () => {
  const payload = transcription(undefined);

  assert.deepEqual(payload, { model: 'gpt-4o-mini-transcribe' });
  assert.ok(!('language' in payload));
});

test('pinning a language changes nothing else about the session payload', () => {
  const withLanguage = sessionUpdate('en');
  const withoutLanguage = sessionUpdate(undefined);

  for (const key of ['type', 'output_modalities', 'instructions', 'tools', 'tool_choice']) {
    assert.deepEqual(withLanguage[key], withoutLanguage[key], `${key} must be untouched`);
  }
  const audio = withLanguage.audio as { output: { voice: string } };
  assert.equal(audio.output.voice, 'ash', 'the output voice is unrelated to input language');
});

/**
 * The transcription hint only covers what the provider *hears*. The model chooses
 * what language to *speak*, so the prompt has to pin that too, or a single
 * misheard word still flips the reply language.
 */
test('the realtime host prompt pins the reply language', () => {
  const prompt = readFileSync(
    join(import.meta.dirname, '../../../prompts/roles/realtime-host.md'),
    'utf8',
  );

  assert.match(prompt, /^# Language$/m, 'the prompt must have a Language section');
  assert.match(prompt, /use English/i, 'it must name a fallback language');
  assert.match(
    prompt,
    /Never switch language because of background noise/i,
    'it must forbid switching on noise, which is the observed failure',
  );
});
