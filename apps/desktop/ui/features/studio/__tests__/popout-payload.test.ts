import { expect, test } from 'vitest';
import { newCanvasTab } from '../../../entities/workspace-tab/model/canvas-tabs.js';
import { applyTabChange, encodePopoutPayload, parsePopoutPayload } from '../runtime/popout-payload.js';

const tab = newCanvasTab({ projectId: 'cp_1', slug: 'hero', threadId: 'thread', title: 'Hero', draft: true });

test('a payload round-trips the tab identity and account, and never carries window state', () => {
  const raw = encodePopoutPayload({ ...tab, detached: true }, 'user_1');
  expect(raw).not.toContain('detached');
  expect(parsePopoutPayload(raw)).toEqual({ accountKey: 'user_1', tab });
  const legacy = JSON.stringify({ accountKey: 'user_1', tab: { ...tab, presentation: 'sketch' } });
  expect(parsePopoutPayload(legacy)).toEqual({ accountKey: 'user_1', tab });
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

test('view-only access travels to the window, so its local session can never edit', () => {
  const viewOnly = { ...tab, readOnly: true };
  const raw = encodePopoutPayload(viewOnly, 'user_1');
  expect(parsePopoutPayload(raw)?.tab).toMatchObject({ readOnly: true });
  // An ordinary canvas stays exactly as before: no flag appears.
  expect(encodePopoutPayload(tab, 'user_1')).not.toContain('readOnly');
  expect(parsePopoutPayload(encodePopoutPayload(tab, 'user_1'))?.tab).not.toHaveProperty('readOnly');
});

test('the standalone canvas window does not accept a video editor tab', () => {
  expect(parsePopoutPayload(JSON.stringify({ accountKey: 'u', tab: { ...tab, surface: 'editor' } }))).toBeNull();
});
