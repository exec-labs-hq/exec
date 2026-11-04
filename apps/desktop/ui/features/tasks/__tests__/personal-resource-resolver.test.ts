import { expect, test, vi } from 'vitest';
import type { PersonalResourceOpened } from '../../../platform/tauri/personal-resources.js';
import { mapOpenedResource } from '../model/personal-open-map.js';
import { createPersonalResourceResolver } from '../runtime/personal-resource-resolver.js';

const base = { resourceId: 'file_1', kind: 'file', title: 'notes.txt', version: 'v', state: 'saved', claim: null, threadId: 'thread', access: 'edit' } as const;
const file = (over: Record<string, unknown> = {}): PersonalResourceOpened => ({
  ...base,
  admission: { type: 'file', name: 'notes.txt', relativePath: 'out/notes.txt', size: 4, modifiedAt: 7, language: 'plaintext', contentKind: 'text', mode: 'editable', content: 'text', readOnly: false, ...over },
}) as PersonalResourceOpened;

test('editable text becomes an edit tab that remembers the expected modifiedAt', () => {
  const result = mapOpenedResource(file());
  expect(result).toMatchObject({ status: 'ready', tab: { kind: 'edit', content: 'text', dirty: false, readOnly: false, metadata: { modifiedAt: 7 } } });
});

test('archived access makes the viewer read only', () => {
  expect(mapOpenedResource({ ...file(), access: 'read_only' })).toMatchObject({ tab: { readOnly: true } });
});

test('binary, large and metadata-only files open as an identity-only document, never by display path', () => {
  const claim = { workerId: 'w', generation: 2, reportRevision: 3 };
  for (const over of [{ mode: 'binary', contentKind: 'binary', content: null }, { mode: 'large-readonly', content: null }, { mode: 'metadata-only', content: null }]) {
    const result = mapOpenedResource(file(over), claim);
    expect(result).toMatchObject({ status: 'ready', tab: { kind: 'edit', content: null, personalDocument: {
      thread_id: 'thread', resource_id: 'file_1', claim: { worker_id: 'w', generation: 2, report_revision: 3 } } } });
  }
  expect(mapOpenedResource(file())).not.toHaveProperty('tab.personalDocument');
});

test('artifact and canvas admissions carry the task thread', () => {
  const art = { ...base, kind: 'artifact', resourceId: 'a1', admission: { type: 'artifact', artifactId: 'a1', slug: 's', draft: true, versionId: null } } as PersonalResourceOpened;
  expect(mapOpenedResource(art)).toMatchObject({ tab: { kind: 'artifact', threadId: 'thread', draft: true } });
  const canvas = { ...base, kind: 'canvas', resourceId: 'c1', admission: { type: 'canvas', projectId: 'c1', slug: 's', draft: false } } as PersonalResourceOpened;
  expect(mapOpenedResource(canvas)).toMatchObject({ tab: { kind: 'canvas', projectId: 'c1', threadId: 'thread' } });
});

test('the resolver sends the captured claim, refuses a foreign answer and maps failures to unavailable', async () => {
  const open = vi.fn(async (_args: unknown) => file());
  const claim = { workerId: 'w', generation: 2, reportRevision: 3 };
  const resolver = createPersonalResourceResolver({ open }, () => 'thread');
  const ref = { kind: 'file', resourceId: 'file_1', workerId: 'w' } as const;
  expect((await resolver.resolve({ conversationId: 'c', ref, claim })).status).toBe('ready');
  expect(open).toHaveBeenCalledWith({ threadId: 'thread', resourceId: 'file_1', claim });
  expect(await resolver.resolve({ conversationId: 'c', ref: { ...ref, resourceId: 'other' }, claim: null })).toEqual({ status: 'unavailable' });
  open.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'not_found' }));
  expect(await resolver.resolve({ conversationId: 'c', ref, claim: null })).toEqual({ status: 'unavailable' });
  expect(await createPersonalResourceResolver({ open }, () => null).resolve({ conversationId: 'c', ref, claim: null })).toMatchObject({ status: 'unavailable' });
});

test('two chats\' same relative path never share an editor model key', () => {
  const a = mapOpenedResource({ ...file(), threadId: 'thread-a', resourceId: 'file_a' });
  const b = mapOpenedResource({ ...file(), threadId: 'thread-b', resourceId: 'file_b' });
  const same = mapOpenedResource({ ...file(), threadId: 'thread-a', resourceId: 'file_a' });
  if (a.status !== 'ready' || b.status !== 'ready' || same.status !== 'ready' || a.tab.kind !== 'edit' || b.tab.kind !== 'edit') throw new Error('expected edit tabs');
  expect(a.tab.metadata?.path).toBe('out/notes.txt');
  expect(a.tab.path).not.toBe(b.tab.path);
  expect(a.tab.path).toBe((same.tab as typeof a.tab).path);
  expect(a.tab.path).not.toContain('out/notes.txt/..');
  expect(a.tab.path.startsWith('personal://')).toBe(true);
});

test('an archived chat opens Artifact and Canvas as view-only tabs, an active chat does not', () => {
  const art = { ...base, kind: 'artifact', access: 'read_only', resourceId: 'a1', admission: { type: 'artifact', artifactId: 'a1', slug: 's', draft: true, versionId: null } } as PersonalResourceOpened;
  expect(mapOpenedResource(art)).toMatchObject({ status: 'ready', tab: { kind: 'artifact', draft: true, readOnly: true } });
  const canvas = { ...base, kind: 'canvas', access: 'read_only', resourceId: 'c1', admission: { type: 'canvas', projectId: 'c1', slug: 's', draft: true } } as PersonalResourceOpened;
  expect(mapOpenedResource(canvas)).toMatchObject({ status: 'ready', tab: { kind: 'canvas', readOnly: true } });
  const active = mapOpenedResource({ ...art, access: 'edit' });
  expect(active).toMatchObject({ status: 'ready' });
  expect((active as { tab: object }).tab).not.toHaveProperty('readOnly');
});
