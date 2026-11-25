import { describe, expect, it } from 'vitest';

import type { WorkspaceTab } from '../../../../entities/workspace-tab/model/state.js';
import {
  clearStash, encodeTabWindowPayload, isGenericDetachable, newDetachKey, parseTabWindowPayload, readStash, writeStash,
} from '../model.js';

const tab = (extra: Record<string, unknown>) => ({ id: 't1', title: 'T', ...extra }) as unknown as WorkspaceTab;

describe('tab window model', () => {
  it('detaches every kind except canvas, browser, unsaved chats and tabs already in a window', () => {
    for (const kind of ['terminal', 'markdown', 'edit', 'diff', 'output', 'artifact', 'computer', 'preview']) {
      expect(isGenericDetachable(tab({ kind }))).toBe(true);
    }
    expect(isGenericDetachable(tab({ kind: 'chat', sessionId: 's1' }))).toBe(true);
    expect(isGenericDetachable(tab({ kind: 'chat', sessionId: null }))).toBe(false);
    expect(isGenericDetachable(tab({ kind: 'canvas' }))).toBe(false);
    expect(isGenericDetachable(tab({ kind: 'browser' }))).toBe(false);
    expect(isGenericDetachable(tab({ kind: 'edit', detachedWindow: 'tab-aaaaaaaaaaaa' }))).toBe(false);
  });

  it('round trips the payload key and rejects anything else', () => {
    const key = newDetachKey();
    expect(parseTabWindowPayload(encodeTabWindowPayload(key, 'notes.md'))).toEqual({ key });
    expect(parseTabWindowPayload('{"view":"tab","key":"../x"}')).toBeNull();
    expect(parseTabWindowPayload('nope')).toBeNull();
    expect(parseTabWindowPayload(null)).toBeNull();
  });

  it('hands the tab over through the stash and forgets it', () => {
    const key = newDetachKey();
    writeStash(key, { tab: tab({ kind: 'markdown' }), worktreePath: '/w' });
    expect(readStash(key)?.worktreePath).toBe('/w');
    clearStash(key);
    expect(readStash(key)).toBeNull();
  });

  it.each([
    '{"tab":{"id":"","kind":"edit","title":"a.ts"},"worktreePath":"/w"}',
    '{"tab":{"id":"t1","kind":"","title":"a.ts"},"worktreePath":"/w"}',
    '{"tab":{"id":"t1","kind":"edit","title":123},"worktreePath":"/w"}',
    '{"tab":{"id":"t1","kind":"edit","title":"a.ts"},"worktreePath":42}',
    '{"tab":{"id":"t1","kind":"terminal","title":"sh"},"worktreePath":"/w","terminal":{"wireId":"","screen":"","offset":null}}',
    '{"tab":{"id":"t1","kind":"terminal","title":"sh"},"worktreePath":"/w","terminal":{"wireId":"p1","screen":12,"offset":null}}',
    '{"tab":{"id":"t1","kind":"terminal","title":"sh"},"worktreePath":"/w","terminal":{"wireId":"p1","screen":"","offset":"bad"}}',
  ])('rejects a corrupt stash entry: %s', (corrupt) => {
    const key = newDetachKey();
    localStorage.setItem(`exec.detached-tab.${key}`, corrupt);
    expect(readStash(key)).toBeNull();
  });
});
