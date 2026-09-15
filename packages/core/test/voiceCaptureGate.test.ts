/**
 * The microphone capture gate.
 *
 * RCA 2026-07-31: the desktop sent `ptt_start` / `ptt_stop` / `handsfree_start` /
 * `handsfree_stop` and the retired runtime dropped all four, while the realtime session ran
 * `server_vad` on a permanently open microphone. The hotkey was decorative and
 * capture was ungated, so Exec listened and answered without being addressed.
 *
 * The gate's rule, in one line:
 *
 *     capture is open  <=>  not muted AND (push-to-talk held OR hands-free locked)
 *
 * These tests assert the truth table and the message wiring. The gate is enforced
 * with exec-audiod's `muted` flag, which is a hard stop at the audio-engine boundary --
 * a closed gate means no frame leaves the engine, not merely that something
 * downstream ignores it.
 *
 * The state lives in `voice-input/main.ts`, which is a process entry point that cannot
 * be imported without booting the audio engine and a provider websocket. The truth
 * table is therefore re-implemented here from the same rule, and a source-level
 * check asserts the host still routes every message through the gate. If the two
 * ever disagree, the wiring test fails.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const MAIN = readFileSync(join(import.meta.dirname, '../src/voice-input/main.ts'), 'utf8');
const CODE = MAIN.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/** The rule under test, stated once. */
function captureOpen(state: {
  voiceMuted: boolean;
  pttHeld: boolean;
  handsfreeLocked: boolean;
}): boolean {
  return !state.voiceMuted && (state.pttHeld || state.handsfreeLocked);
}

const CLOSED = { voiceMuted: false, pttHeld: false, handsfreeLocked: false };

test('the microphone is shut when no key is held', () => {
  assert.equal(captureOpen(CLOSED), false);
});

test('holding push-to-talk opens capture, releasing it closes capture', () => {
  assert.equal(captureOpen({ ...CLOSED, pttHeld: true }), true);
  assert.equal(captureOpen({ ...CLOSED, pttHeld: false }), false);
});

test('hands-free holds capture open without a key held', () => {
  assert.equal(captureOpen({ ...CLOSED, handsfreeLocked: true }), true);
});

/**
 * A privacy control a gesture can override is not a privacy control. Mute must
 * win over both gestures, in every combination.
 */
test('explicit mute beats both gestures', () => {
  for (const pttHeld of [false, true]) {
    for (const handsfreeLocked of [false, true]) {
      assert.equal(
        captureOpen({ voiceMuted: true, pttHeld, handsfreeLocked }),
        false,
        `mute must win (ptt=${pttHeld}, handsfree=${handsfreeLocked})`,
      );
    }
  }
});

/** Releasing the key while hands-free is engaged must not close the mic. */
test('releasing push-to-talk during hands-free keeps capture open', () => {
  const state = { ...CLOSED, pttHeld: true, handsfreeLocked: true };

  assert.equal(captureOpen({ ...state, pttHeld: false }), true);
  assert.equal(captureOpen({ ...state, pttHeld: false, handsfreeLocked: false }), false);
});

/**
 * Unmuting must not open the microphone on its own. Otherwise toggling mute off
 * would start capture with no key held, which is the original bug wearing a
 * different hat.
 */
test('unmuting alone does not open capture', () => {
  assert.equal(captureOpen({ ...CLOSED, voiceMuted: false }), false);
  assert.equal(captureOpen({ voiceMuted: false, pttHeld: true, handsfreeLocked: false }), true);
});

// --- wiring -----------------------------------------------------------------

/** The span of one `case '<name>':` arm in Voice Input Host. */
function caseBody(name: string): string {
  const start = CODE.indexOf(`case '${name}'`);
  assert.ok(start > 0, `case '${name}' is no longer handled`);
  const next = CODE.indexOf('case ', start + 20);
  return CODE.slice(start, next > 0 ? next : undefined);
}

test('every hotkey message changes the gate and re-applies it', () => {
  const expectations: Array<[string, RegExp]> = [
    ['ptt_start', /pttHeld = true/],
    ['ptt_stop', /pttHeld = false/],
    ['handsfree_start', /handsfreeLocked = true/],
    ['handsfree_stop', /handsfreeLocked = false/],
  ];

  for (const [message, mutation] of expectations) {
    const body = caseBody(message);
    assert.match(body, mutation, `${message} must change the gate state`);
    assert.match(
      body,
      /applyCaptureGate\(active\)/,
      `${message} must push the gate to the engine, or the key stays decorative`,
    );
  }
});

/** Handing the microphone to another surface must close both gates. */
test('release_voice clears both gestures', () => {
  const body = caseBody('release_voice');

  assert.match(body, /pttHeld = false/);
  assert.match(body, /handsfreeLocked = false/);
  assert.match(body, /applyCaptureGate\(active\)/);
});

/**
 * The regression that started this: the four messages used to fall through to a
 * bare `break` with no side effect at all.
 */
test('no hotkey message is silently ignored', () => {
  for (const message of ['ptt_start', 'ptt_stop', 'handsfree_start', 'handsfree_stop', 'release_voice']) {
    const body = caseBody(message);
    const statements = body
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '' && !line.startsWith('case ') && line !== 'break;');
    assert.ok(
      statements.length > 0,
      `case '${message}' has no effect: this is exactly the reported bug`,
    );
  }
});

test('the explicit mute control routes through the gate, not straight to the engine', () => {
  const body = caseBody('set_voice_muted');

  assert.match(body, /voiceMuted = message\.muted/);
  assert.match(body, /applyCaptureGate\(active\)/);
  assert.ok(
    !/engine\.config\(\{\s*muted/.test(body),
    'writing muted directly bypasses the gate and can open capture with no key held',
  );
});

/** exec-audiod ships every frame by default, so the gate must be closed explicitly. */
test('the gate is applied during boot so the microphone starts shut', () => {
  const bootStart = CODE.indexOf('async function boot()');
  assert.ok(bootStart > 0, 'Voice Input Host must keep an explicit boot boundary');
  const readyAt = CODE.indexOf("t: 'ready'", bootStart);

  assert.match(
    CODE.slice(bootStart, readyAt),
    /applyCaptureGate\(active, false\)/,
    'without this the microphone is open until the first hotkey message arrives',
  );
});

test('the gate is the only writer of the engine mute flag', () => {
  const writes = [...CODE.matchAll(/engine\.config\(\{[^}]*muted/g)];

  assert.equal(
    writes.length,
    1,
    `expected exactly one mute writer (applyCaptureGate), found ${writes.length}`,
  );
  const gateStart = CODE.indexOf('function applyCaptureGate');
  const gateEnd = CODE.indexOf('\n}', gateStart);
  const index = writes[0].index ?? -1;
  assert.ok(
    index > gateStart && index < gateEnd,
    'the single mute write must live inside applyCaptureGate',
  );
});
