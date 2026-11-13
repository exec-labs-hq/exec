import assert from 'node:assert/strict';
import test from 'node:test';
import { snapshotState, type SnapshotInputs } from '../src/voice-input/snapshotState.js';

const quiet: SnapshotInputs = { handsfreeLocked: false, held: false, arming: false, muted: false, speaking: false, callUp: false, thinking: false };
const state = (patch: Partial<SnapshotInputs>) => snapshotState({ ...quiet, ...patch });

test('with no call and nobody talking the voice is idle', () => {
  assert.equal(state({}), 'idle');
});

test('a held push-to-talk key is reported before anything else', () => {
  assert.equal(state({ held: true, speaking: true, thinking: true, callUp: true }), 'listening');
  assert.equal(state({ held: true, handsfreeLocked: true, speaking: true }), 'listening');
});

test('a held key with nothing said yet is arming, and speech or muting ends it', () => {
  assert.equal(state({ held: true, arming: true, callUp: true }), 'arming');
  assert.equal(state({ held: true, arming: false, callUp: true }), 'listening');
  assert.equal(state({ held: true, arming: true, muted: true, callUp: true }), 'connected');
});

test('audible speaking and pending thinking show even while the hands-free gate is open', () => {
  assert.equal(state({ handsfreeLocked: true, speaking: true, callUp: true }), 'speaking');
  assert.equal(state({ handsfreeLocked: true, thinking: true, callUp: true }), 'thinking');
  assert.equal(state({ handsfreeLocked: true, speaking: true, thinking: true }), 'speaking');
  assert.equal(state({ handsfreeLocked: true, callUp: true }), 'locked');
});

test('thinking shows on a call, and is not shown muted-held as listening', () => {
  assert.equal(state({ thinking: true, callUp: true }), 'thinking');
  assert.equal(state({ held: true, muted: true, thinking: true, callUp: true }), 'thinking');
});

test('a call that is up stays visible between turns instead of falling back to idle', () => {
  assert.equal(state({ callUp: true }), 'connected');
  assert.equal(state({ callUp: true, speaking: true }), 'speaking');
});

test('muting a held key closes the microphone but never hides the call', () => {
  assert.equal(state({ held: true, muted: true, callUp: true }), 'connected');
  assert.equal(state({ held: true, muted: true }), 'idle');
});

test('hands-free stays reported while muted, as before', () => {
  assert.equal(state({ handsfreeLocked: true, muted: true, callUp: true }), 'locked');
});
