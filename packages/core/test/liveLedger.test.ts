import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TranscriptLedger } from '../src/voice/live/ledger.js';

const user = (text: string, startMs: number) => ({ role: 'user' as const, text, startMs, endMs: startMs + 200 });
const assistant = (text: string, startMs: number) => ({ role: 'assistant' as const, text, startMs, endMs: startMs + 200 });

test('a request is the words spoken since the last one, joined as the service sent them', () => {
  const ledger = new TranscriptLedger();
  for (const [i, word] of [' Hey', ', can', ' you', ' check', ' my', ' files'].entries()) ledger.add(user(word, i * 200));
  assert.equal(ledger.takeUserRequest(), 'Hey, can you check my files');
});

test('words already used in a request are not used again', () => {
  const ledger = new TranscriptLedger();
  ledger.add(user(' check files', 0));
  assert.equal(ledger.takeUserRequest(), 'check files');
  assert.equal(ledger.takeUserRequest(), '');
  ledger.add(user(' now Thursday', 1000));
  assert.equal(ledger.takeUserRequest(), 'now Thursday');
});

test('the assistant speaking is never part of what the person asked', () => {
  const ledger = new TranscriptLedger();
  ledger.add(user(' do it', 0));
  ledger.add(assistant(' Sure thing', 300));
  assert.equal(ledger.takeUserRequest(), 'do it');
});

test('a fragment that arrives late is placed in order', () => {
  const ledger = new TranscriptLedger();
  ledger.add(user(' one', 0));
  ledger.add(user(' three', 400));
  ledger.add(user(' two', 200));
  assert.equal(ledger.takeUserRequest(), 'one two three');
});

test('the last heard word marks where transcription has caught up to', () => {
  const ledger = new TranscriptLedger();
  assert.equal(ledger.lastUserEndMs, 0);
  ledger.add(user(' a', 0));
  ledger.add(assistant(' b', 5000));
  assert.equal(ledger.lastUserEndMs, 200);
});

test('recent turns merge consecutive fragments and keep the newest', () => {
  const ledger = new TranscriptLedger();
  ledger.add(user(' check', 0));
  ledger.add(user(' files', 200));
  ledger.add(assistant(' On it', 600));
  ledger.add(user(' thanks', 1000));
  assert.deepEqual(ledger.recent(), ['user: check files', 'assistant: On it', 'user: thanks']);
  assert.deepEqual(ledger.recent(2), ['assistant: On it', 'user: thanks']);
});

test('memory is bounded', () => {
  const ledger = new TranscriptLedger();
  for (let i = 0; i < 1000; i += 1) ledger.add(user(` w${i}`, i * 200));
  assert.equal(ledger.takeUserRequest().split(' ').length, 400);
});
