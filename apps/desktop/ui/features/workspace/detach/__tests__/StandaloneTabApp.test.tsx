import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const native = vi.hoisted(() => ({ ret: vi.fn(), handlers: new Map<string, () => void>() }));
vi.mock('../../../../platform/tauri/studio/popout.js', () => ({ studioPopoutReturn: native.ret }));
vi.mock('../../../../platform/tauri/events.js', () => ({
  on: vi.fn(async (name: string, handler: () => void) => { native.handlers.set(name, handler); return () => native.handlers.delete(name); }),
}));
vi.mock('../../../../platform/tauri/files/content.js', () => ({ writeWorkspaceFile: vi.fn() }));
vi.mock('../../../../platform/tauri/harness/sessions.js', () => ({
  resumeHarnessSession: vi.fn(), sendHarnessText: vi.fn(), interruptHarnessSession: vi.fn(),
}));
vi.mock('../../documents/hooks/useDocumentWriteRuntime.js', () => ({ useDocumentWriteRuntime: () => ({ saveMarkdownDocument: vi.fn() }) }));
vi.mock('../../../../components/standalone-window/StandaloneWindowFrame.js', () => ({
  StandaloneWindowFrame: (p: { title: string; onReturn: () => void; children: React.ReactNode }) => (
    <div><button data-testid="back" onClick={p.onReturn}>{p.title}</button>{p.children}</div>
  ),
}));
const adapter = vi.hoisted(() => ({ props: null as null | Record<string, unknown> }));
vi.mock('../../components/WorkspaceTabContentAdapter.js', () => ({
  WorkspaceTabContentAdapter: (props: Record<string, unknown>) => { adapter.props = props; return <div data-testid="content" />; },
}));
const artifacts = vi.hoisted(() => ({ rename: vi.fn(), restore: vi.fn(), saveDraft: vi.fn() }));
vi.mock('../../../../platform/tauri/artifacts.js', () => ({
  artifactProjectRename: artifacts.rename, artifactProjectRestore: artifacts.restore,
}));
vi.mock('../../../artifacts/public.js', () => ({
  useArtifactDraftCommands: () => ({ saveArtifactDraft: artifacts.saveDraft, closeArtifactDraft: vi.fn(), duplicateArtifactTab: vi.fn() }),
}));
vi.mock('../../../orchestration/public.js', () => ({ OrchestrationProvider: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('../StandaloneChatComposer.js', () => ({ StandaloneChatComposer: () => <div data-testid="composer" /> }));
const terminals = vi.hoisted(() => ({ capture: vi.fn(), adopt: vi.fn() }));
vi.mock('../../../terminal/public.js', () => ({ captureTerminalHandoff: terminals.capture, adoptTerminalHandoff: terminals.adopt }));

import { onToastDispatchedForTest } from '../../../../components/toast.js';
import { readStash, writeStash } from '../model.js';
import { StandaloneTabApp } from '../StandaloneTabApp.js';

const KEY = 'tab-aaaaaaaaaaaa';
let host: HTMLDivElement;
let root: Root;
const render = async () => act(async () => root.render(<StandaloneTabApp stashKey={KEY} />));

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  vi.clearAllMocks();
  native.handlers.clear();
  native.ret.mockResolvedValue(undefined);
  host = document.createElement('div');
  root = createRoot(host);
});
afterEach(async () => act(async () => root.unmount()));

test('a window with no stash says the tab is gone and can still hand itself back', async () => {
  await render();
  expect(host.textContent).toContain('no longer available');
  await act(async () => (host.querySelector('[data-testid=back]') as HTMLButtonElement).click());
  expect(native.ret).toHaveBeenCalledOnce();
});

test('a close request writes the latest tab to the stash, then returns', async () => {
  writeStash(KEY, { tab: { id: 'e1', kind: 'edit', title: 'a.ts' } as never, worktreePath: '/w' });
  await render();
  expect(host.querySelector('[data-testid=content]')).not.toBeNull();
  await act(async () => native.handlers.get('studio://popout-close-requested')!());
  expect(readStash(KEY)?.tab.id).toBe('e1');
  expect(native.ret).toHaveBeenCalledOnce();
});

test('a hand-back that cannot be stored keeps the window open with a notice', async () => {
  writeStash(KEY, { tab: { id: 'e1', kind: 'edit', title: 'a.ts' } as never, worktreePath: '/w' });
  await render();
  const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('quota'); });
  await act(async () => native.handlers.get('studio://popout-close-requested')!());
  setItem.mockRestore();
  expect(native.ret).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.querySelector('[role="alert"]')?.textContent).toContain('could not be handed back');
});

test('a chat window shows the workspace composer under the transcript', async () => {
  writeStash(KEY, { tab: { id: 'c1', kind: 'chat', title: 'Chat', sessionId: 's1', harnessId: 'h', selectedModelId: null, threadId: 't' } as never, worktreePath: '/w' });
  await render();
  expect(host.querySelector('[data-testid=composer]')).not.toBeNull();
});

test('a terminal takes over the running process before its view mounts, and hands it back on return', async () => {
  const terminal = { id: 'x1', kind: 'terminal', title: 'sh', threadId: 'th', slotId: 'sl' } as never;
  writeStash(KEY, { tab: terminal, worktreePath: '/w', terminal: { wireId: 'pty-1', screen: 'hi', offset: 2 } });
  await render();
  expect(terminals.adopt).toHaveBeenCalledWith('th', 'sl', { wireId: 'pty-1', screen: 'hi', offset: 2 });
  expect(host.querySelector('[data-testid=content]')).not.toBeNull();

  terminals.capture.mockResolvedValue({ wireId: 'pty-1', screen: 'later', offset: 9 });
  await act(async () => native.handlers.get('studio://popout-close-requested')!());
  expect(readStash(KEY)?.terminal).toEqual({ wireId: 'pty-1', screen: 'later', offset: 9 });
  expect(native.ret).toHaveBeenCalledOnce();
});

test('two return requests at once return the tab once', async () => {
  writeStash(KEY, { tab: { id: 'e1', kind: 'edit', title: 'a.ts' } as never, worktreePath: '/w' });
  await render();
  await act(async () => { await Promise.all([native.handlers.get('studio://popout-close-requested')!(), native.handlers.get('studio://popout-close-requested')!()]); });
  expect(native.ret).toHaveBeenCalledOnce();
});

test('the stash follows the tab, so a window that closes without answering still hands back its latest state', async () => {
  vi.useFakeTimers();
  try {
    writeStash(KEY, { tab: { id: 'x1', kind: 'terminal', title: 'sh', threadId: 'th', slotId: 'sl' } as never, worktreePath: '/w', terminal: { wireId: 'pty-1', screen: 'stale', offset: 3 } });
    await render();
    expect(readStash(KEY)?.terminal?.screen).toBe('stale');
    await act(async () => { vi.advanceTimersByTime(600); });
    // The process id survives; a screen from before is not offered as if it were current.
    expect(readStash(KEY)?.terminal).toEqual({ wireId: 'pty-1', screen: '', offset: null });
  } finally {
    vi.useRealTimers();
  }
});

test('a corrupt stash entry shows the unavailable notice instead of crashing, and a committed return is not overwritten by the backup timer', async () => {
  localStorage.setItem(`exec.detached-tab.${KEY}`, '{"tab":{"id":123}}');
  await render();
  expect(host.textContent).toContain('no longer available');

  vi.useFakeTimers();
  try {
    const terminal = { id: 'x1', kind: 'terminal', title: 'sh', threadId: 'th', slotId: 'sl' } as never;
    writeStash(KEY, { tab: terminal, worktreePath: '/w', terminal: { wireId: 'pty-1', screen: 'hi', offset: 2 } });
    await act(async () => root.unmount());
    root = createRoot(host);
    await render();
    terminals.capture.mockResolvedValue({ wireId: 'pty-1', screen: 'final', offset: 9 });
    await act(async () => native.handlers.get('studio://popout-close-requested')!());
    await act(async () => { vi.advanceTimersByTime(600); });
    expect(readStash(KEY)?.terminal).toEqual({ wireId: 'pty-1', screen: 'final', offset: 9 });
  } finally {
    vi.useRealTimers();
  }
});

test('an artifact window wires version selection, rename, restore and draft save', async () => {
  artifacts.rename.mockResolvedValue({ title: 'Renamed' });
  artifacts.restore.mockResolvedValue(undefined);
  artifacts.saveDraft.mockResolvedValue('saved');
  writeStash(KEY, {
    tab: { id: 'a1', kind: 'artifact', title: 'Draft', artifactId: 'art-1', slug: 'draft', threadId: 'th', draft: true, versionId: null } as never,
    worktreePath: '/w',
  });
  await render();
  const call = (name: string) => adapter.props![name] as (id: string, arg: string) => Promise<void>;
  act(() => { void call('onSelectArtifactVersion')('a1', 'v2'); });
  expect((adapter.props!.tab as { versionId: string | null }).versionId).toBe('v2');
  await act(async () => { await call('onRenameArtifact')('a1', 'Renamed'); });
  expect((adapter.props!.tab as { title: string }).title).toBe('Renamed');
  await act(async () => { await call('onRestoreArtifactVersion')('a1', 'v1'); });
  expect((adapter.props!.tab as { versionId: string | null }).versionId).toBeNull();
  await act(async () => { await call('onSaveArtifactDraft')('a1', 'Saved'); });
  expect(artifacts.saveDraft).toHaveBeenCalledWith('a1', 'Saved');
});

test('a studioPopoutReturn rejection projects ErrorNotice toast without duplicate toast and allows retrying', async () => {
  const toasts: string[] = [];
  const off = onToastDispatchedForTest((event) => toasts.push(event.body));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  native.ret.mockRejectedValueOnce(new Error('popout close failed'));
  writeStash(KEY, { tab: { id: 'e1', kind: 'edit', title: 'a.ts' } as never, worktreePath: '/w' });
  await render();
  await act(async () => native.handlers.get('studio://popout-close-requested')!());
  off();

  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(toasts).toEqual([]);
  expect(document.body.querySelector('[data-exec-toast]')?.textContent).toContain("Couldn't return this tab to Exec Console");
  const retry = [...document.body.querySelectorAll('button')].find((b) => b.textContent === 'Try again')!;
  await act(async () => retry.click());
  expect(native.ret).toHaveBeenCalledTimes(2);
});
