import { expect, test } from 'vitest';
import { emptyWorkspaceTabs } from '../../../../../entities/workspace-tab/model/state.js';
import { openOutputTab } from '../../../../../entities/workspace-tab/model/output-tabs.js';

test('reopening a growing output refreshes its document in the same tab', () => {
  const input = { blockId: 'one-output', conversationId: 'chat', title: 'Output', body: 'partial',
    artifactId: null, mediaType: 'text/plain', byteCount: 7 };
  const first = openOutputTab(emptyWorkspaceTabs(), input);
  const parts = [{ body: 'prefix', artifactId: null }, { body: null, artifactId: 'full-result' }];
  const next = openOutputTab(first, { ...input, body: null, byteCount: 100, parts });
  expect(next.tabs).toHaveLength(1);
  expect(next.activeId).toBe(first.activeId);
  expect(next.tabs[0]).toMatchObject({ body: null, byteCount: 100, parts });
});

test('reopening an unchanged multipart output keeps its existing tab object and read progress', () => {
  const input = { blockId: 'output', conversationId: 'chat', title: 'Output', body: null,
    artifactId: null, mediaType: 'text/plain', byteCount: null,
    parts: [{ body: 'prefix', artifactId: null }, { body: null, artifactId: 'full' }] };
  const first = openOutputTab(emptyWorkspaceTabs(), input);
  const reopened = openOutputTab(first, { ...input, parts: input.parts.map((part) => ({ ...part })) });
  expect(reopened.tabs[0]).toBe(first.tabs[0]);
});
