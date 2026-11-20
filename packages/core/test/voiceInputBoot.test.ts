/**
 * Booting Voice Input Host must not open a microphone.
 *
 * RCA 2026-07-31. Symptoms the user reported from `make dev`:
 *
 * - "Voice is always turned on -- not by voice hot-key"
 * - hundreds of `persist realtime session start failed: ... FOREIGN KEY constraint failed`
 *
 * One cause. The retired coding runtime boot sequence opened a live realtime voice
 * session against a synthetic id that had no row in `conversations`, so:
 *
 * - the microphone went live before the user opened a chat or pressed a key, and
 * - every realtime persist failed its foreign key, once per streamed event.
 *
 * Voice must bind only after the desktop supplies a real Harness Host
 * conversation id.
 *
 * This is a source-level assertion rather than a process test on purpose. Booting
 * the real Voice Input Host needs the audio engine, provider credentials, and a live
 * websocket; a test that needs those is a test nobody runs. The invariant is
 * structural, so it is checked structurally.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { VoiceCaptureGate } from '../src/voice-input/captureGate.js';
import { EngineSubstrate } from '../src/voice/realtime/engineSubstrate.js';

const MAIN = readFileSync(
  join(import.meta.dirname, '../src/voice-input/main.ts'),
  'utf8',
);

const DICTATION = readFileSync(
  join(import.meta.dirname, '../src/voice-input/dictationSession.ts'),
  'utf8',
);

const strip = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const COMMANDS = readFileSync(new URL('../src/voice-input/hostCommands.ts', import.meta.url), 'utf8');
const BOOT = readFileSync(new URL('../src/voice-input/bootRuntime.ts', import.meta.url), 'utf8');
const commandCode = strip(COMMANDS);
const CODE = strip(MAIN) + '\n' + commandCode.slice(commandCode.indexOf('export function dispatchVoiceCommand'));
const BOOT_CODE = strip(BOOT);

/**
 * Index of every *call* to `bindConversation`.
 *
 * The `(?<!function )` guard excludes the declaration itself, which otherwise
 * counts as an unguarded call site and fails this test for the wrong reason.
 */
function callSiteIndexes(): number[] {
  const indexes: number[] = [];
  const pattern = /(?<!function\s)bindConversation\s*\(/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(CODE)) !== null) indexes.push(match.index);
  return indexes;
}

/**
 * The `[start, end)` span of one `case '<name>':` arm.
 *
 * Call sites are classified by index rather than by a text window: the
 * `bind_conversation` call lives inside a `.then()` callback, so any fixed window
 * short enough to be meaningful no longer reaches its `case` label.
 */
function caseSpan(name: string): [number, number] {
  const start = CODE.indexOf(`case '${name}'`);
  assert.ok(start > 0, `case '${name}' is no longer handled`);
  const next = CODE.indexOf('case ', start + 20);
  return [start, next > 0 ? next : CODE.length];
}

test('the boot sequence does not start a realtime voice session', () => {
  const bootStart = BOOT_CODE.indexOf('async function createHostRuntime(');
  assert.ok(bootStart > 0, 'Voice Input Host must keep an explicit boot boundary');
  const readyAt = BOOT_CODE.indexOf("t: 'ready'", bootStart);
  assert.ok(readyAt > bootStart, 'the ready frame is no longer emitted after boot');

  const bootWindow = BOOT_CODE.slice(bootStart, readyAt);

  assert.ok(
    !/(?:new VoiceInputSession|createDictationSession|createLiveBinding|activateLiveInput|micOpened|engine\.start)\s*\(/.test(bootWindow),
    'boot must not start exec-audiod or open a microphone before capture or playback is requested',
  );
});

test('voice is bound only from bind_conversation, where a real Harness Host conversation exists', () => {
  const bindConversationAt = CODE.indexOf("case 'bind_conversation'");
  assert.ok(bindConversationAt > 0, 'bind_conversation is no longer handled');
  const nextCaseAt = CODE.indexOf('case ', bindConversationAt + 20);
  const handler = CODE.slice(bindConversationAt, nextCaseAt > 0 ? nextCaseAt : undefined);

  assert.ok(
    handler.includes('bindConversation'),
    'bind_conversation must be where voice binds, or voice never starts at all',
  );
});

/**
 * The remaining call sites re-bind an existing binding. Each must be guarded by
 * `voiceBinding`, so none of them can become a second way to open a microphone
 * nobody asked for.
 */
test('every other voice call site only re-binds an existing binding', () => {
  const [bindStart, bindEnd] = caseSpan('bind_conversation');
  const sites = callSiteIndexes();
  assert.ok(sites.length >= 2, `expected several call sites, found ${sites.length}`);

  const outsideBindConversation = sites.filter((index) => index < bindStart || index >= bindEnd);
  assert.ok(
    outsideBindConversation.length >= 1,
    'expected re-bind call sites outside bind_conversation',
  );

  for (const index of outsideBindConversation) {
    const preceding = CODE.slice(Math.max(0, index - 240), index);
    assert.match(
      preceding,
      /if \((?:state\.)?voiceBinding\b|if \(binding\)/,
      'a voice call outside bind_conversation must be guarded by an existing binding, ' +
        'or it becomes a second way to open a microphone nobody asked for',
    );
  }
});

/**
 * Spoken replies must dial only when the person starts talking. A binding alone (opening a chat) must
 * never connect, or every open chat would be a billed call.
 */
test('binding spoken replies creates the conversation without dialling', () => {
  const start = CODE.indexOf('function startLive');
  assert.ok(start > 0, 'startLive is gone');
  const end = CODE.indexOf('async function stopLive', start);
  const body = CODE.slice(start, end);
  assert.match(body, /activateLiveInput\(live, captureGate\.open, state\.pttHeld\)/, 'a replacement inherits capture state without dialing when closed');
  const gate = CODE.slice(CODE.indexOf('function applyCaptureGate'), CODE.indexOf('async function bindConversation'));
  assert.match(gate, /captureGate\.apply\(active, publish\)/, 'microphone edges go through the owning capture gate');
});

test('Voice Input Host has no retired coding-loop dependency', () => {
  for (const forbidden of [
    "../kernel/",
    "../providers/",
    "../tools/",
    "../workers/",
    "../core/threadSession",
    "../sidecar/",
  ]) {
    assert.ok(!CODE.includes(forbidden), `Voice Input Host must not import ${forbidden}`);
    assert.ok(!strip(DICTATION).includes(forbidden), `Dictation must not import ${forbidden}`);
  }
});

/** The language hint must be supplied wherever the voice session is configured. */
test('the voice session is configured with a resolved transcription language', () => {
  assert.ok(
    strip(DICTATION).includes('resolveTranscriptionLanguage()'),
    'without a language hint the provider auto-detects on room noise and answers ' +
      'in the wrong language',
  );
});

test('capture gate and playback substrate start the audio engine lazily on first open or play', async () => {
  let starts = 0;
  const ensureEngineStarted = async (): Promise<boolean> => { starts += 1; return true; };
  const state = {
    voiceMuted: false, pttHeld: false, handsfreeLocked: false,
    captureWasOpen: false, shuttingDown: false, voiceBinding: { spokenReplies: true }, liveInput: null,
  };
  const gate = new VoiceCaptureGate(state, () => undefined);
  const runtime = { engine: { config: () => undefined }, ensureEngineStarted };
  gate.apply(runtime, false);
  assert.equal(starts, 0, 'closed capture gate must not start exec-audiod');
  state.pttHeld = true;
  gate.apply(runtime, false);
  assert.equal(starts, 1, 'opening capture starts exec-audiod on demand');
  gate.dispose();

  let played = 0;
  const substrate = new EngineSubstrate({
    onFrame: () => () => undefined,
    onEvent: () => () => undefined,
    flush: () => undefined,
    play: async (_id, chunks) => {
      played += 1;
      for await (const _chunk of chunks) break;
    },
  }, 'pcm24k', ensureEngineStarted);
  substrate.play(Buffer.alloc(32));
  await Promise.resolve();
  assert.equal(starts, 2, 'playback starts exec-audiod on demand');
  assert.equal(played, 1);
  substrate.flush();
});
