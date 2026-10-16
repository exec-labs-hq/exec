import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { newArtifactTab } from '../../../entities/workspace-tab/model/artifact-tabs.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import type { ArtifactWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import { artifactDraftClose, type DraftCloseChoice } from '../runtime/draft-close-prompt.js';
import { artifactNameRequests } from '../runtime/name-requests.js';
import { useArtifactDraftCommands } from '../runtime/useArtifactDraftCommands.js';

const mockPublish = vi.fn();
const mockDiscard = vi.fn();
const mockDuplicate = vi.fn();
const mockList = vi.fn();

vi.mock('../../../platform/tauri/artifacts.js', () => ({
  artifactProjectPublishDraft: (...args: unknown[]) => mockPublish(...args),
  artifactProjectDiscardDraft: (...args: unknown[]) => mockDiscard(...args),
  artifactProjectDuplicate: (...args: unknown[]) => mockDuplicate(...args),
  artifactProjectList: (...args: unknown[]) => mockList(...args),
}));

const ID = 'art_11111111-2222-3333-4444-555555555555';
let host: HTMLDivElement;
let root: Root;
let state: WorkspaceTabsState;
let commands: ReturnType<typeof useArtifactDraftCommands>;
const place = vi.fn((tab: ArtifactWorkspaceTab) => tab.id);

const draftTab = (title: string, draft = true) =>
  newArtifactTab({ artifactId: ID, slug: 'flow', threadId: 'thread-1', title, draft });

async function mount(tab: ArtifactWorkspaceTab): Promise<ArtifactWorkspaceTab> {
  state = { tabs: [tab], activeId: tab.id };
  const latest = {
    current: {
      workspaceTabsRef: { get current() { return state; } },
      setWorkspaceTabs: (update: WorkspaceTabsState | ((s: WorkspaceTabsState) => WorkspaceTabsState)) => {
        state = typeof update === 'function' ? update(state) : update;
      },
    },
  };
  function Harness() {
    commands = useArtifactDraftCommands(latest, place);
    return null;
  }
  await act(async () => root.render(<Harness />));
  return tab;
}

const current = () => state.tabs[0] as ArtifactWorkspaceTab;
const tick = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

/** Starts a close, waits for the question, answers it, and returns the outcome. */
async function close(tabId: string, choice: DraftCloseChoice) {
  let outcome!: Promise<'closed' | 'cancelled' | 'failed'>;
  await act(async () => { outcome = commands.closeArtifactDraft(tabId); });
  await tick();
  expect(artifactDraftClose.get()).not.toBeNull();
  await act(async () => artifactDraftClose.answer(choice));
  return outcome;
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  for (const mock of [mockPublish, mockDiscard, mockDuplicate, mockList, place]) mock.mockClear();
  mockList.mockResolvedValue({ artifacts: [{ artifactId: ID, currentVersion: 2 }] });
  mockDiscard.mockResolvedValue(null);
  mockPublish.mockResolvedValue({ artifactId: ID, slug: 'flow-2', title: 'Auth flow', draft: false });
});

afterEach(async () => {
  artifactDraftClose.answer('cancel');
  await act(async () => root.unmount());
  host.remove();
});

test('a placeholder name is never saved: nothing is published and the title is asked for a name', async () => {
  const tab = await mount(draftTab('Untitled artifact'));
  await act(async () => expect(await commands.saveArtifactDraft(tab.id)).toBe('needs-name'));
  expect(mockPublish).not.toHaveBeenCalled();
  expect(artifactNameRequests.get(tab.id)).toBeGreaterThan(0);
  expect(current().draft).toBe(true);
  artifactNameRequests.clear(tab.id);
});

test('a real name publishes the draft, retargets the tab to the saved artifact, and clears the request', async () => {
  const tab = await mount(draftTab('Auth flow'));
  artifactNameRequests.raise(tab.id);
  await act(async () => expect(await commands.saveArtifactDraft(tab.id)).toBe('saved'));
  expect(mockPublish).toHaveBeenCalledWith({ thread_id: 'thread-1', slug: 'flow', title: 'Auth flow' });
  expect(current()).toMatchObject({ slug: 'flow-2', title: 'Auth flow' });
  expect(current().draft).toBeFalsy();
  expect(artifactNameRequests.get(tab.id)).toBe(0);
});

test('a publish failure rejects so the caller can report it, and the tab stays a draft', async () => {
  const tab = await mount(draftTab('Auth flow'));
  mockPublish.mockRejectedValue(new Error('disk'));
  await act(async () => { await expect(commands.saveArtifactDraft(tab.id)).rejects.toThrow('disk'); });
  expect(current().draft).toBe(true);
});

test('closing a saved artifact asks nothing', async () => {
  const tab = await mount(draftTab('Auth flow', false));
  await act(async () => expect(await commands.closeArtifactDraft(tab.id)).toBe('closed'));
  expect(artifactDraftClose.get()).toBeNull();
});

test('Cancel leaves everything alone; Keep as draft closes without touching the draft', async () => {
  const tab = await mount(draftTab('Auth flow'));
  expect(await close(tab.id, 'cancel')).toBe('cancelled');
  expect(await close(tab.id, 'keep')).toBe('closed');
  expect(mockDiscard).not.toHaveBeenCalled();
  expect(mockPublish).not.toHaveBeenCalled();
});

test('the question knows whether the draft is empty, and any doubt counts as having content', async () => {
  const tab = await mount(draftTab('Auth flow'));
  mockList.mockResolvedValue({ artifacts: [{ artifactId: ID, currentVersion: 0 }] });
  await act(async () => { void commands.closeArtifactDraft(tab.id); });
  await tick();
  expect(artifactDraftClose.get()).toMatchObject({ title: 'Auth flow', empty: true });
  await act(async () => artifactDraftClose.answer('cancel'));

  mockList.mockRejectedValue(new Error('offline'));
  await act(async () => { void commands.closeArtifactDraft(tab.id); });
  await tick();
  expect(artifactDraftClose.get()).toMatchObject({ empty: false });
});

test('Close on an empty draft discards it; a discard failure is reported, not hidden', async () => {
  const tab = await mount(draftTab('Auth flow'));
  expect(await close(tab.id, 'discard')).toBe('closed');
  expect(mockDiscard).toHaveBeenCalledWith({ thread_id: 'thread-1', slug: 'flow' });

  mockDiscard.mockRejectedValue(new Error('busy'));
  expect(await close(tab.id, 'discard')).toBe('failed');
});

test('Save in the close dialog saves and closes; with a placeholder name it keeps the tab open and shows it', async () => {
  const named = await mount(draftTab('Auth flow'));
  expect(await close(named.id, 'save')).toBe('closed');
  expect(mockPublish).toHaveBeenCalledOnce();

  const unnamed = await mount(draftTab('Untitled artifact'));
  mockPublish.mockClear();
  expect(await close(unnamed.id, 'save')).toBe('cancelled');
  expect(mockPublish).not.toHaveBeenCalled();
  expect(place).toHaveBeenCalledWith(expect.objectContaining({ id: unnamed.id }));
  artifactNameRequests.clear(unnamed.id);
});

test('a second close while one is being asked cancels without disturbing the first question', async () => {
  const tab = await mount(draftTab('Auth flow'));
  await act(async () => { void commands.closeArtifactDraft(tab.id); });
  await tick();
  let second!: Promise<'closed' | 'cancelled' | 'failed'>;
  await act(async () => { second = commands.closeArtifactDraft(tab.id); });
  await tick();
  expect(await second).toBe('cancelled');
  expect(artifactDraftClose.get()).not.toBeNull();
});

test('duplicating opens the copy as a new draft tab', async () => {
  const tab = await mount(draftTab('Auth flow', false));
  mockDuplicate.mockResolvedValue({ artifactId: 'art_99999999-2222-3333-4444-555555555555', slug: 'flow-copy', title: 'Auth flow copy' });
  await act(async () => commands.duplicateArtifactTab(tab.id));
  expect(mockDuplicate).toHaveBeenCalledWith({ thread_id: 'thread-1', slug: 'flow', draft: undefined });
  expect(place).toHaveBeenCalledWith(expect.objectContaining({ slug: 'flow-copy', title: 'Auth flow copy', draft: true }));
});

test('an empty draft cannot be retained by a Keep choice', async () => {
  const tab = await mount(draftTab('Empty draft'));
  mockList.mockResolvedValue({ artifacts: [{ artifactId: ID, currentVersion: 0 }] });
  expect(await close(tab.id, 'keep')).toBe('closed');
  expect(mockDiscard).toHaveBeenCalledExactlyOnceWith({ thread_id: 'thread-1', slug: 'flow', only_if_empty: true });
  expect(mockPublish).not.toHaveBeenCalled();
});

test('an unreadable version-zero draft is uncertain and Keep never discards it', async () => {
  const tab = await mount(draftTab('Unreadable draft'));
  mockList.mockResolvedValue({ artifacts: [{ artifactId: ID, currentVersion: 0, missing: true }] });
  let pending!: Promise<'closed' | 'cancelled' | 'failed'>;
  await act(async () => { pending = commands.closeArtifactDraft(tab.id); });
  await tick();
  expect(artifactDraftClose.get()).toMatchObject({ empty: false });
  await act(async () => artifactDraftClose.answer('keep'));
  expect(await pending).toBe('closed');
  expect(mockDiscard).not.toHaveBeenCalled();
});

test('content written while an empty close dialog is open prevents guarded deletion and keeps the tab open', async () => {
  const tab = await mount(draftTab('Initially empty'));
  mockList.mockResolvedValue({ artifacts: [{ artifactId: ID, currentVersion: 0, missing: false }] });
  let pending!: Promise<'closed' | 'cancelled' | 'failed'>;
  await act(async () => { pending = commands.closeArtifactDraft(tab.id); });
  await tick();
  expect(artifactDraftClose.get()).toMatchObject({ empty: true });
  // An agent committed content after the prompt appeared. Native deletion must recheck under its lock.
  mockDiscard.mockImplementation(({ only_if_empty }: { only_if_empty?: boolean }) =>
    only_if_empty ? Promise.reject(new Error('Draft now has content')) : Promise.resolve(null));
  await act(async () => artifactDraftClose.answer('discard'));
  expect(await pending).toBe('failed');
  expect(mockDiscard).toHaveBeenCalledExactlyOnceWith({ thread_id: 'thread-1', slug: 'flow', only_if_empty: true });
});
