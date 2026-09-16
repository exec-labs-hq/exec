import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeAppend, mergeRefresh, updatedLabel } from '../ui/features/conversations/model/list.js';
import type { ConversationListItem, ConversationListPage } from '../ui/entities/harness/model/conversation.js';

/** A page one that still has history beneath it, as a live list normally does. */
function page(items: ConversationListItem[]): ConversationListPage {
  return { items, nextCursor: 'v1:next' };
}

function row(id: string, updatedAt = 0): ConversationListItem {
  return {
    conversationId: id,
    title: id,
    agentId: 'codex',
    agentDisplayName: 'Codex',
    modelId: null,
    modelDisplayName: null,
    activity: 'idle',
    updatedAt,
    isActive: false,
  };
}

test('a next page never duplicates a row an invalidation refresh already merged in', () => {
  const loaded = [row('a'), row('b'), row('c')];
  const merged = mergeAppend(loaded, [row('c'), row('d')]);

  assert.deepEqual(merged.map((item) => item.conversationId), ['a', 'b', 'c', 'd']);
  assert.equal(mergeAppend(loaded, [row('a')]), loaded, 'an all-known page changes nothing');
});

test('an invalidation refresh finds a row that moved above an older cursor', () => {
  // `c` was on page two and has just been updated, so page one now returns it.
  const loaded = [row('a', 40), row('b', 30), row('c', 20), row('deep', 10)];
  const merged = mergeRefresh(loaded, page([row('c', 50), row('a', 40), row('b', 30)]));

  assert.deepEqual(merged.map((item) => item.conversationId), ['c', 'a', 'b', 'deep']);
  assert.equal(
    new Set(merged.map((item) => item.conversationId)).size,
    merged.length,
    'no conversation may appear twice',
  );
});

test('a refresh keeps deeper pages so a person does not lose their place', () => {
  const loaded = [row('a', 30), row('b', 20), row('deep', 10)];
  const merged = mergeRefresh(loaded, page([row('a', 30), row('b', 20)]));

  assert.deepEqual(merged.map((item) => item.conversationId), ['a', 'b', 'deep']);
});

test('a refresh drops a conversation deleted inside the range page one covers', () => {
  const loaded = [row('a', 30), row('gone', 25), row('b', 20), row('deep', 10)];
  const merged = mergeRefresh(loaded, page([row('a', 30), row('b', 20)]));

  assert.deepEqual(
    merged.map((item) => item.conversationId),
    ['a', 'b', 'deep'],
    'a row page one no longer returns is gone, not retained forever',
  );
});

test('a refresh keeps the list in durable order after a row moves down', () => {
  const loaded = [row('a', 30), row('b', 20), row('deep', 10)];
  // `a` was touched by a background job and now sorts below `b`.
  const merged = mergeRefresh(loaded, page([row('b', 20), row('a', 15)]));

  assert.deepEqual(merged.map((item) => item.conversationId), ['b', 'a', 'deep']);
  for (let index = 1; index < merged.length; index += 1) {
    const previous = merged[index - 1]!;
    const next = merged[index]!;
    assert.ok(
      previous.updatedAt > next.updatedAt ||
        (previous.updatedAt === next.updatedAt && previous.conversationId > next.conversationId),
      'rows must stay in (updatedAt DESC, conversationId DESC) order',
    );
  }
});

test('a complete page one replaces the whole list', () => {
  const loaded = [row('a', 30), row('stale', 20)];
  const merged = mergeRefresh(loaded, { items: [row('a', 30)], nextCursor: null });

  assert.deepEqual(merged.map((item) => item.conversationId), ['a']);
  assert.deepEqual(mergeRefresh(loaded, { items: [], nextCursor: null }), []);
});

test('the update time reads as a relative age near now and a date beyond a week', () => {
  const now = Math.floor(Date.UTC(2026, 7, 13, 12, 0, 0) / 1000);
  assert.equal(updatedLabel(now, now), 'Updated just now');
  assert.equal(updatedLabel(now - 120, now), 'Updated 2m ago');
  assert.equal(updatedLabel(now - 5 * 3600, now), 'Updated 5h ago');
  assert.equal(updatedLabel(now - 3 * 86400, now), 'Updated 3d ago');
  assert.match(updatedLabel(now - 30 * 86400, now), /^Updated \w+ \d+$/);
  assert.equal(updatedLabel(now + 60, now), 'Updated just now', 'clock skew never reads as the future');
});
