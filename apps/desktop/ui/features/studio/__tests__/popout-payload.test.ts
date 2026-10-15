import { expect, test } from 'vitest';
import { newCanvasTab } from '../../../entities/workspace-tab/model/canvas-tabs.js';
import { applyTabChange, encodePopoutPayload, parsePopoutPayload } from '../runtime/popout-payload.js';

const tab = newCanvasTab({ projectId: 'cp_1', slug: 'hero', threadId: 'thread', title: 'Hero', draft: true });

test('a payload round-trips the tab identity and account, and never carries window state', () => {
  const raw = encodePopoutPayload({ ...tab, detached: true }, 'user_1');
  expect(raw).not.toContain('detached');
  expect(parsePopoutPayload(raw)).toEqual({ accountKey: 'user_1', tab });
});

test('anything but a complete payload is rejected', () => {
  for (const raw of [null, '', 'nope', '[]', '{}', JSON.stringify({ accountKey: '', tab }),
    JSON.stringify({ accountKey: 'u', tab: { ...tab, projectId: '' } })]) {
    expect(parsePopoutPayload(raw), String(raw)).toBeNull();
  }
});

test('a saved draft and a rename update the window tab like they update the workspace tab', () => {
  const next = applyTabChange(tab, { slug: 'saved', draft: false, title: 'Saved' });
  expect(next).toMatchObject({ slug: 'saved', title: 'Saved' });
  expect(next.draft).toBeUndefined();
});
