import { describe, expect, test } from 'vitest';
import { validateEventPayload } from './event-map.js';

const transcript = { messageId: 'm1', text: 'hi', createdAt: 5 };

describe('voice event payloads match the exact Rust shapes', () => {
  test.each([
    ['absent ids', transcript],
    ['null ids', { ...transcript, conversationId: null, delegationId: null }],
    ['string ids', { ...transcript, conversationId: 'c1', delegationId: 'd1' }],
  ])('accepts a transcript with %s', (_name, payload) => {
    expect(() => validateEventPayload('voice:transcript', payload)).not.toThrow();
  });

  test.each([
    { ...transcript, extra: true },
    { ...transcript, conversationId: 7 },
    { ...transcript, delegationId: false },
  ])('rejects a malformed transcript %#', (payload) => {
    expect(() => validateEventPayload('voice:transcript', payload)).toThrow();
  });

  test('accepts the on_call state', () => {
    expect(() => validateEventPayload('state:changed', {
      state: 'on_call', mode: null, session_id: 's1',
    })).not.toThrow();
  });

  test('the retired lesson events are no longer known', () => {
    expect(() => validateEventPayload('voice:lesson_aborted', { callId: 'c1' })).toThrow();
    expect(() => validateEventPayload('voice:lesson_step', { callId: 'c1', index: 0, title: null, step: '{}' })).toThrow();
  });
});
