import { expect, test, vi } from 'vitest';
import { newCanvasTab } from '../../../entities/workspace-tab/model/canvas-tabs.js';
import { createWorkspaceOwner } from '../runtime/workspace-owner.js';
import type { StudioSession } from '../runtime/project-session.js';

function fixture() {
  const tab = newCanvasTab({ projectId: 'cp_1', slug: 'landing', threadId: 'thread', title: 'Landing' });
  let resolve!: () => void;
  let reject!: (reason: Error) => void;
  const close = new Promise<void>((done, fail) => { resolve = done; reject = fail; });
  const session = { close: vi.fn(() => close), retire: vi.fn() } as unknown as StudioSession;
  const owner = createWorkspaceOwner({ lifetimeKey: 'account/thread', createSession: () => session,
    getTabs: () => [tab], onTabChange: vi.fn(), installFonts: () => () => {} });
  owner.admit(tab);
  return { owner, tab, session, resolve, reject };
}

test('saved Open is refused while the exact native client is still closing', async () => {
  const { owner, tab, session, resolve } = fixture();
  const pending = owner.closeTab(tab.id);
  expect(owner.refusal(tab.projectId)).toBe('Closing this canvas. One moment.');
  expect(owner.lookup(tab)).toBe(session);
  resolve();
  expect(await pending).toBe(true);
  expect(owner.refusal(tab.projectId)).toBeNull();
});

test('a failed saved close clears admission fencing and retains the existing recovery owner', async () => {
  const { owner, tab, session, reject } = fixture();
  const pending = owner.closeTab(tab.id);
  reject(new Error('Close failed'));
  expect(await pending).toBe(false);
  expect(owner.refusal(tab.projectId)).toBeNull();
  expect(owner.lookup(tab)).toBe(session);
  expect(owner.getSnapshot().recovery).toEqual([{ projectId: tab.projectId, title: tab.title, state: 'active' }]);
});
