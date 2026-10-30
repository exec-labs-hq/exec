import { describe, expect, it } from 'vitest';

import { decodeMessagesPage, isOpenQuestion } from '../message.js';
import { digestLabel } from '../digest.js';
import { decodeThreadSessions } from '../sessions.js';

const row = (over: Record<string, unknown>) => ({
  messageId: 'm1', runId: 'r1', runSeq: 1, fromKind: 'agent', fromWorkerId: 'w1', fromPath: '/root/a',
  toWorkerId: 'w0', toPath: '/root', relation: 'child', kind: 'question', authority: 'advisory',
  reMessageId: null, interrupt: false, text: 'keep v1?', resolvedAtMs: null, createdAtMs: 1,
  deliveredAtMs: null, promptKind: 'composer', ...over,
});

describe('messages', () => {
  it('drops a row whose relation it cannot read, such as a sibling', () => {
    const page = decodeMessagesPage({ messages: [row({}), row({ messageId: 'm2', relation: 'sibling' })], hasMore: true });
    expect(page.messages.map((m) => m.messageId)).toEqual(['m1']);
    expect(page.hasMore).toBe(true);
  });

  it('knows an open question from an answered one', () => {
    const [open] = decodeMessagesPage({ messages: [row({})] }).messages;
    const [answered] = decodeMessagesPage({ messages: [row({ resolvedAtMs: 9 })] }).messages;
    expect(isOpenQuestion(open!)).toBe(true);
    expect(isOpenQuestion(answered!)).toBe(false);
  });

  it('reads an empty answer as an empty page', () => {
    expect(decodeMessagesPage(null)).toEqual({ messages: [], hasMore: false });
  });
});

describe('digest and sessions', () => {
  it('labels a digest row with its state and count', () => {
    expect(digestLabel({ state: 'done', count: 120, sample: [] })).toBe('done 120');
  });

  it('treats a count the daemon omits as zero', () => {
    expect(decodeThreadSessions({ counts: { working: 2, total: 2 }, sessions: [] }).counts).toMatchObject({
      working: 2, paused: 0, failedUnseen: 0,
    });
  });
});
