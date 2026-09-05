/**
 * What the Pi pack is allowed to assume about Pi's wire protocol.
 *
 * Every assumption below is checked against a real recording rather than
 * against a document or a hand-written fixture. The defect this guards was not
 * a coding mistake: the pack read a field that Pi had deliberately removed, and
 * the suite agreed with the pack because the fixture had been written by hand
 * to match it. Streaming was dead in production for as long as that fixture
 * existed.
 *
 * When Pi changes, this test fails and names the assumption that moved. Re-record
 * with `scripts/capture-pi-transcript.mjs` and fix the pack, in that order.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { PI_EVENT } from '../src/harness-host/packs/pi/protocol.js';

const RECORDINGS = ['stream.ndjson', 'tool-stream.ndjson'] as const;

type Frame = Record<string, unknown>;

function load(name: string): Frame[] {
  return readFileSync(join(import.meta.dirname, 'golden/pi', name), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Frame);
}

const FRAMES: Frame[] = RECORDINGS.flatMap(load);

function updates(): Frame[] {
  return FRAMES.filter((frame) => frame.type === PI_EVENT.messageUpdate);
}

function assistantEvent(frame: Frame): { type?: string; delta?: string; contentIndex?: number } {
  return (frame.assistantMessageEvent ?? {}) as { type?: string; delta?: string; contentIndex?: number };
}

test('the recordings actually exercise streaming', () => {
  const deltas = updates().filter((frame) => assistantEvent(frame).type === 'text_delta');
  assert.ok(deltas.length >= 2, 'a recording with no text deltas proves nothing');
  assert.ok(
    FRAMES.some((frame) => assistantEvent(frame).type === 'thinking_delta'),
    'reasoning has to appear, or the exclusion rule is untested',
  );
  assert.ok(
    FRAMES.some((frame) => assistantEvent(frame).type === 'toolcall_delta'),
    'tool-call deltas have to appear, or the exclusion rule is untested',
  );
});

test('a streamed update carries no assistant message, so identity cannot come from it', () => {
  for (const frame of updates()) {
    assert.equal(
      frame.message,
      undefined,
      'Pi strips the cumulative message from message_update; the pack must not read it',
    );
  }
});

test('every assistant message is announced before its first delta', () => {
  for (const name of RECORDINGS) {
    let open = false;
    for (const frame of load(name)) {
      if (frame.type === PI_EVENT.messageStart) {
        const role = (frame.message as { role?: string } | undefined)?.role;
        if (role === 'assistant') open = true;
        continue;
      }
      if (frame.type === PI_EVENT.messageEnd) {
        open = false;
        continue;
      }
      if (frame.type === PI_EVENT.messageUpdate && assistantEvent(frame).type === 'text_delta') {
        assert.ok(open, `${name}: a text delta arrived with no open assistant message`);
      }
    }
  }
});

test('assistant messages have no id, and one message keeps one timestamp', () => {
  const starts = FRAMES.filter((frame) =>
    frame.type === PI_EVENT.messageStart
    && (frame.message as { role?: string } | undefined)?.role === 'assistant');
  const ends = FRAMES.filter((frame) =>
    frame.type === PI_EVENT.messageEnd
    && (frame.message as { role?: string } | undefined)?.role === 'assistant');
  assert.equal(starts.length, ends.length);
  assert.ok(starts.length > 0);

  for (const [index, start] of starts.entries()) {
    const opened = start.message as { id?: unknown; timestamp?: unknown };
    const closed = ends[index]!.message as { id?: unknown; timestamp?: unknown };
    assert.equal(opened.id, undefined, 'no id to key on: identity must be minted by Exec');
    assert.equal(typeof opened.timestamp, 'number');
    assert.equal(
      opened.timestamp,
      closed.timestamp,
      'the timestamp is stable within one message, which is what makes replay deterministic',
    );
  }
});

test('message_start is emitted for messages that are not the assistant', () => {
  // The role filter in the pack is load-bearing, not defensive.
  const roles = new Set(
    FRAMES
      .filter((frame) => frame.type === PI_EVENT.messageStart)
      .map((frame) => (frame.message as { role?: string } | undefined)?.role),
  );
  assert.ok(roles.has('user'));
  assert.ok(roles.has('assistant'));
  assert.ok(roles.size > 1);
});

test('the committed message contains text parts only, joined with nothing', () => {
  // This is why arrival order is enough and per-content-index buffering is not
  // needed: concatenated text deltas equal the stored text.
  for (const name of RECORDINGS) {
    const frames = load(name);
    let live = '';
    for (const frame of frames) {
      if (frame.type === PI_EVENT.messageUpdate && assistantEvent(frame).type === 'text_delta') {
        live += assistantEvent(frame).delta ?? '';
      }
      if (frame.type !== PI_EVENT.messageEnd) continue;
      const message = frame.message as { role?: string; content?: unknown };
      if (message.role !== 'assistant' || !Array.isArray(message.content)) continue;
      const committed = message.content
        .filter((part): part is { type: 'text'; text: string } =>
          typeof part === 'object' && part !== null
          && (part as { type?: string }).type === 'text')
        .map((part) => part.text)
        .join('');
      assert.equal(live, committed, `${name}: streamed text must equal the stored message`);
      live = '';
    }
  }
});

test('every recorded frame type the pack switches on still exists', () => {
  const recorded = new Set(FRAMES.map((frame) => frame.type));
  for (const expected of [
    PI_EVENT.agentStart,
    PI_EVENT.agentSettled,
    PI_EVENT.messageStart,
    PI_EVENT.messageUpdate,
    PI_EVENT.messageEnd,
    PI_EVENT.turnStart,
    PI_EVENT.turnEnd,
    PI_EVENT.toolExecutionStart,
    PI_EVENT.toolExecutionEnd,
  ]) {
    assert.ok(recorded.has(expected), `Pi no longer emits ${expected}`);
  }
});
