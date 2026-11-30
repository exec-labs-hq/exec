/**
 * The instructions follow the chosen voice and keep conversation with the voice, work with the agent.
 * The generated speech itself is checked by `liveSmallTalk.smoke.test.ts` against the real service.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { characterName, DEFAULT_VOICE, VOICE_CHARACTERS, VOICE_IDENTITY } from '../src/voice/characters.js';
import { liveInstructions } from '../src/voice/live/instructions.js';
import { LIVE_TOOLS, START_TASK } from '../src/voice/live/tools.js';

/** Under two thirds of the relay's 16 KiB limit (`maxInstructionBytes`), so the list can grow. Was 8 KiB until the general-knowledge tier was added. */
const MAX_BYTES = 10 << 10;

test('every voice speaks as Exec and never as its preset name, while using its chosen vocal character', () => {
  for (const [voice, { trait }] of Object.entries(VOICE_CHARACTERS)) {
    const text = liveInstructions(voice);
    assert.ok(text.startsWith('You are Exec,'), voice);
    assert.ok(text.includes(`If asked your name, say ${VOICE_IDENTITY}.`), voice);
    assert.ok(text.includes(trait.toLowerCase()), voice);
    assert.doesNotMatch(text, /Baymax/i, voice);
    for (const { name } of Object.values(VOICE_CHARACTERS)) assert.ok(!text.includes(name), `${voice} mentions ${name}`);
  }
});

test('an unknown explicit voice gets the generic Exec voice interface instead of a wrong one', () => {
  for (const voice of ['not-a-voice', '', '__proto__', 'constructor']) {
    const text = liveInstructions(voice);
    assert.ok(text.startsWith("You are Exec's voice interface"), String(voice));
    assert.doesNotMatch(text, /If asked your name/);
    for (const { name } of Object.values(VOICE_CHARACTERS)) assert.ok(!text.includes(name), `${voice} mentions ${name}`);
  }
  assert.equal(characterName('__proto__'), null);
});

test('the default voice is the one the picker shows as the default', () => {
  assert.equal(characterName(DEFAULT_VOICE), VOICE_IDENTITY);
  const text = liveInstructions(null);
  assert.ok(text.startsWith('You are Exec,'));
  assert.ok(text.includes(VOICE_CHARACTERS[DEFAULT_VOICE]!.trait.toLowerCase()));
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
  assert.match(text, /every request, and every question that needs their computer or current information/);
});

test('general knowledge is answered by the voice, while project-specific and current questions are handed over', () => {
  const text = liveInstructions(DEFAULT_VOICE);
  assert.match(text, /General knowledge is yours too, and you answer it at once in your own voice[^.]*no hand-off and no waiting phrase/);
  assert.match(text, /what a word, holiday, or idea means/);
  assert.match(text, /If you are not sure of an answer, or it could have changed recently, hand it over instead of guessing/);
  assert.match(text, /says "my", "our", or "this" about their work, is never general knowledge: hand it over/);
  assert.match(text, /For requests that need their computer or current information beyond a shared image, get the answer from the coding agent/);
  assert.doesNotMatch(text, /\bfacts, current information/, 'plain facts are no longer on the hand-over list');
});

test('the voice speaks English by default and changes language only when explicitly asked', () => {
  const text = liveInstructions(DEFAULT_VOICE);
  assert.match(text, /Listen and speak in English by default, from the very first word of every call/);
  assert.match(text, /Treat unclear audio, an accent, background sound, echo, or words that merely sound foreign as English/);
  assert.match(text, /Change language only when the person explicitly asks you to[^.]*keep that language until they ask for another one or for English/);
  assert.match(text, /Speaking to you in another language is not by itself a request to change/);
  assert.doesNotMatch(text, /unless the person clearly speaks a full sentence in another language/, 'speech alone no longer switches the language');
});

test('a hand-over is never only a waiting phrase', () => {
  const text = liveInstructions(DEFAULT_VOICE);
  assert.match(text, /always call the function, and say at most one short natural sentence with it that carries real content/);
  assert.match(text, /Never say only a waiting phrase such as "let me check"/);
});

test('the voice is not given another assistant\'s catchphrase', () => {
  assert.doesNotMatch(liveInstructions(DEFAULT_VOICE), /satisfied with your care|Big Hero/i);
});

test('the instructions fit what the relay accepts, with room to grow', () => {
  for (const voice of [...Object.keys(VOICE_CHARACTERS), null]) {
    assert.ok(Buffer.byteLength(liveInstructions(voice)) <= MAX_BYTES, String(voice));
  }
});

test('START_TASK schema and live instructions agree on answering shared current-turn screen images directly while delegating unshared screen or coding requests', () => {
  const startTask = LIVE_TOOLS.find((tool) => tool.name === START_TASK);
  assert.ok(startTask, 'start_task tool exists');
  const desc = startTask.description;
  const text = liveInstructions(DEFAULT_VOICE);

  assert.doesNotMatch(
    desc,
    /the agent can look at the screen, you cannot/i,
    'START_TASK must not contradict instructions by claiming the voice can never see a shared image',
  );
  assert.match(desc, /Magic Pencil|Select Area|included an image in this turn/i);
  assert.match(desc, /without calling start_task/i);
  assert.match(desc, /without a current-turn image|no new image/i);
  assert.match(text, /Answer from a current drawing or selected crop yourself/);
  assert.match(text, /question about their screen, a window, an image, or the UI with no current image/);
});
