import { expect, test, vi } from 'vitest';
import type { TaskBrowserOpen } from '../../../platform/tauri/browser-task.js';
import { createPersonalResourceResolver } from '../runtime/personal-resource-resolver.js';

const id = 'browser:00000000-0000-4000-8000-000000000001';
const source = { threadId: 'thread', taskId: 'chat', sourceConversationId: 'chat', runId: null, workerId: null, generation: null };
const resource = { resourceId: id, kind: 'browser' as const, title: 'Example', state: 'live' as const, url: 'https://example.com/', source };
const opened: TaskBrowserOpen = { type: 'opened', resource,
  tab: { id, kind: 'browser', title: 'Example', webviewLabel: id.replace(':', '-'), url: resource.url, agentOwned: true } };
const request = { conversationId: 'chat', ref: { kind: 'browser' as const, resourceId: id, workerId: null }, claim: null };

test('a Browser result uses native Task admission and preserves the live page identity', async () => {
  const browserOpen = vi.fn(async () => opened);
  const open = vi.fn();
  const resolver = createPersonalResourceResolver({ open, browserOpen }, () => 'thread');
  expect(await resolver.resolve(request)).toEqual({ status: 'ready', title: 'Example', tab: opened.tab });
  expect(browserOpen).toHaveBeenCalledExactlyOnceWith('thread', id, false);
  expect(open).not.toHaveBeenCalled();
});

test('a lost page offers an explicit reopen; restoration never recreates it', async () => {
  const browserOpen = vi.fn(async (): Promise<TaskBrowserOpen> => ({ type: 'unavailable', resourceId: id, message: 'Closed', reopenUrl: resource.url }));
  const resolver = createPersonalResourceResolver({ open: vi.fn(), browserOpen }, () => 'thread');
  expect(await resolver.resolve(request)).toEqual({ status: 'unavailable', reason: 'browser_closed', canReopen: true });
  expect(browserOpen).toHaveBeenLastCalledWith('thread', id, false);
  browserOpen.mockResolvedValue(opened);
  expect((await resolver.resolve({ ...request, reopen: true })).status).toBe('ready');
  expect(browserOpen).toHaveBeenLastCalledWith('thread', id, true);
});

test('an answer for another Task, thread or resource cannot enter the viewer', async () => {
  for (const wrong of [
    { ...resource, resourceId: 'browser:other' },
    { ...resource, source: { ...source, taskId: 'other' } },
    { ...resource, source: { ...source, threadId: 'other' } },
  ]) {
    const browserOpen = vi.fn(async (): Promise<TaskBrowserOpen> => ({ ...opened, resource: wrong }));
    const resolver = createPersonalResourceResolver({ open: vi.fn(), browserOpen }, () => 'thread');
    expect(await resolver.resolve(request)).toEqual({ status: 'unavailable' });
  }
});
