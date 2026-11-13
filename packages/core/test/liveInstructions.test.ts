/**
 * The instructions follow the chosen voice and keep conversation with the voice, work with the agent.
 * The generated speech itself is checked by `liveSmallTalk.smoke.test.ts` against the real service.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { characterName, DEFAULT_VOICE, VOICE_CHARACTERS } from '../src/voice/characters.js';
import { liveInstructions } from '../src/voice/live/instructions.js';

/** Half the relay's 16 KiB limit (`maxInstructionBytes`), so the list can grow. */
const MAX_BYTES = 8 << 10;

test('every voice is introduced by its own name, and no other voice name appears', () => {
  const names = Object.values(VOICE_CHARACTERS).map((character) => character.name);
  assert.equal(new Set(names).size, names.length);
  for (const [voice, { name }] of Object.entries(VOICE_CHARACTERS)) {
    const text = liveInstructions(voice);
    assert.ok(text.startsWith(`You are ${name},`), voice);
    assert.ok(text.includes(`If asked your name, say ${name}.`), voice);
    for (const other of names.filter((candidate) => candidate !== name)) {
      assert.ok(!text.includes(other), `${voice} must not mention ${other}`);
    }
  }
});

test('a voice with no character of ours, or none chosen, is given no name instead of a wrong one', () => {
  for (const voice of ['not-a-voice', '', null, '__proto__', 'constructor']) {
    const text = liveInstructions(voice);
    assert.ok(text.startsWith("You are Exec's AI voice companion"), String(voice));
    assert.doesNotMatch(text, /If asked your name/);
    for (const { name } of Object.values(VOICE_CHARACTERS)) assert.ok(!text.includes(name), `${voice} mentions ${name}`);
  }
  assert.equal(characterName('__proto__'), null);
});

test('the default voice is the one the picker shows as the default', () => {
  assert.equal(characterName(DEFAULT_VOICE), 'Baymax');
});

test('no voice name is written into the instructions source, so renaming a voice needs one edit', () => {
  const source = readFileSync(new URL('../src/voice/live/instructions.ts', import.meta.url), 'utf8');
  for (const { name } of Object.values(VOICE_CHARACTERS)) {
    assert.ok(!new RegExp(`['"\`]${name}\\b`).test(source.replace(/\/\*[\s\S]*?\*\//, '')), `${name} is hardcoded`);
  }
});

test('conversation is answered by the voice and never handed over, while work still is', () => {
  const text = liveInstructions(DEFAULT_VOICE);
  assert.match(text, /Conversation is yours, and you answer it at once in your own voice, with no hand-off and no waiting phrase/);
  for (const topic of [/greetings/, /how are you/, /thanks/, /what you can do/]) assert.match(text, topic);
  assert.match(text, /Never say you will check, ask, or look into something for a greeting/);
  assert.doesNotMatch(text, /and small talk\. Never answer/, 'small talk must not be on the hand-over list');
  assert.match(text, /every request and every question that is not conversation/);
});

test('the voice is not given another assistant\'s catchphrase', () => {
  assert.doesNotMatch(liveInstructions('marin'), /satisfied with your care|Big Hero/i);
});

test('the instructions fit what the relay accepts, with room to grow', () => {
  for (const voice of [...Object.keys(VOICE_CHARACTERS), null]) {
    assert.ok(Buffer.byteLength(liveInstructions(voice)) <= MAX_BYTES, String(voice));
  }
});
