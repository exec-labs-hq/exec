// Real owner, session, replica and bundled Host; only typed platform calls/events are adapted.
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createProjectSession } from '../runtime/project-session.js';
import { createWorkspaceOwner, type WorkspaceOwner } from '../runtime/workspace-owner.js';
import { createNativeHostFixture } from './support/native-host-port.js';
import { prepareProjects } from './support/restore-projects.js';
import { renderSeed } from './support/native-render-seed.js';

const native = vi.hoisted(() => ({ open: vi.fn(), close: vi.fn(), push: vi.fn(), discard: vi.fn() }));
const events = vi.hoisted(() => new Map<string, Set<(payload: unknown) => void>>());
vi.mock('../../../platform/tauri/studio/projects.js', () => ({
  studioProjectOpen: native.open, studioProjectClose: native.close, studioProjectDiscardDraft: native.discard,
  studioProjectEdit: vi.fn(), studioProjectPublishDraft: vi.fn(), studioProjectResolveConflict: vi.fn(),
}));
vi.mock('../../../platform/tauri/studio/sync.js', () => ({
  studioSyncPush: native.push, studioUndo: vi.fn(), studioRedo: vi.fn(),
  studioViewportReport: vi.fn(), studioSelectionReport: vi.fn(),
}));
vi.mock('../../../platform/tauri/events.js', () => ({
  on: async (name: string, callback: (payload: unknown) => void) => {
    const subscribers = events.get(name) ?? new Set();
    subscribers.add(callback);
    events.set(name, subscribers);
    return () => { subscribers.delete(callback); };
  },
}));

let owner: WorkspaceOwner | null = null;
let unmount: (() => void) | null = null;
beforeEach(() => {
  vi.clearAllMocks();
  for (const command of Object.values(native)) command.mockReset();
  events.clear();
});
afterEach(() => { unmount?.(); owner = null; unmount = null; });

const emit = (name: string, payload: unknown) => {
  for (const callback of [...(events.get(name) ?? [])]) callback(payload);
};

test.each(['sync', 'host'] as const)('Discard releases an unsaved canvas after %s failure without recovering unwanted edits', async (failure) => {
  const fixture = await createNativeHostFixture();
  const seed = await renderSeed(fixture);
  const projects = await prepareProjects(fixture, ['a']);
  const tab = { ...projects.tab('a', 'thread-a'), draft: true as const };
  native.open.mockImplementation(args => projects.open(args));
  native.close.mockImplementation(args => projects.close(args));
  native.push.mockImplementation(args => projects.push(args));
  native.discard.mockResolvedValue({});
  owner = createWorkspaceOwner({ lifetimeKey: 'account/thread-a', getTabs: () => [tab],
    createSession: createProjectSession, onTabChange: vi.fn(), installFonts: () => () => {} });
  unmount = owner.mount();
  await owner.ready;
  const admitted = owner.admit(tab);
  if (typeof admitted === 'string') throw new Error(admitted);
  await admitted.start();
  const ready = admitted.getSnapshot();
  expect(ready.state).toBe('ready');
  const releaseInput = vi.fn();
  const settleInput = vi.fn();
  admitted.registerInput({ settleInteractions: settleInput } as never, releaseInput,
    () => ({ width: 800, height: 600 }));
  const hostCallbacks = [...(events.get('studio://host') ?? [])];

  if (failure === 'host') emit('studio://host', { state: 'failed' });
  else {
    native.push.mockRejectedValue(new Error('Sync failed'));
    const editor = ready.editor!;
    editor.updateNodeWithUndo(seed.id, { x: 80 }, 'Move layer');
    await vi.waitFor(() => expect(admitted.getSnapshot().state).toBe('failed'));
    expect(native.push).toHaveBeenCalledOnce();
  }
  native.open.mockRejectedValue(new Error('Recovery unavailable'));
  native.push.mockClear();
  expect(await owner.discardDraft(tab.id)).toBe(true);
  expect(native.open).toHaveBeenCalledOnce();
  expect(native.push).not.toHaveBeenCalled();
  expect(native.close).toHaveBeenCalledExactlyOnceWith({ project_id: tab.projectId, client_id: ready.clientId });
  expect(native.discard).toHaveBeenCalledExactlyOnceWith({ thread_id: tab.threadId, project_id: tab.projectId, slug: tab.slug });
  expect(owner.lookup(tab)).toBeNull();
  expect(admitted.getSnapshot().editor).toBeNull();
  expect(admitted.getSnapshot().project).toBeNull();
  expect(admitted.getCanEdit()).toBe(false);
  expect(releaseInput).toHaveBeenCalledOnce();
  expect(settleInput).not.toHaveBeenCalled();
  for (const [name, subscribers] of events) {
    if (name !== 'studio://retired') expect(subscribers.size).toBe(0);
  }
  for (const callback of hostCallbacks) callback({ state: 'ready' });
  await Promise.resolve();
  expect(native.open).toHaveBeenCalledOnce();
  unmount();
  unmount = null;
  for (const subscribers of events.values()) expect(subscribers.size).toBe(0);
});
