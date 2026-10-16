import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { TurnArtifactsPort } from '../../../../../features/conversations/public.js';
import { useTurnArtifactsPort } from '../useTurnArtifactsPort.js';
import { notifyArtifactChange } from '../../../../../features/artifacts/runtime/artifact-changes.js';

const mockChanged = vi.fn();
vi.mock('../../../../../platform/tauri/artifacts.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../../platform/tauri/artifacts.js')>(),
  artifactProjectChangedSince: (...args: unknown[]) => mockChanged(...args),
}));

let host: HTMLDivElement;
let root: Root;
let port: TurnArtifactsPort | null;
const openArtifactTab = vi.fn();
const saveArtifactDraft = vi.fn();

function Harness({ threadId }: { threadId: string | null }) {
  port = useTurnArtifactsPort(threadId, { openArtifactTab, saveArtifactDraft });
  return null;
}
const mount = (threadId: string | null) => act(async () => root.render(<Harness threadId={threadId} />));

const artifact = { artifactId: 'art_1', slug: 'flow', title: 'Auth flow', draft: true };

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  for (const mock of [mockChanged, openArtifactTab, saveArtifactDraft]) mock.mockReset();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('there is no port without a thread, and the port is stable across renders', async () => {
  await mount(null);
  expect(port).toBeNull();
  await mount('thread-1');
  const first = port;
  await mount('thread-1');
  expect(port).toBe(first);
});

test('lookups send the thread and turn start, and keep only usable rows', async () => {
  await mount('thread-1');
  mockChanged.mockResolvedValue({
    artifacts: [
      { artifactId: 'art_1', slug: 'flow', title: 'Auth flow', draft: true, missing: false },
      { artifactId: null, slug: 'broken', title: 'Broken', draft: false, missing: false },
      { artifactId: 'art_2', slug: 'gone', title: 'Gone', draft: false, missing: true },
    ],
  });
  expect(await port!.changedSince(77)).toEqual([artifact]);
  expect(mockChanged).toHaveBeenCalledWith({ thread_id: 'thread-1', since: 77 });
});

test('open and save go through the tab command; a tab that cannot open is an error, never a silent save', async () => {
  await mount('thread-1');
  openArtifactTab.mockResolvedValue('tab-1');
  saveArtifactDraft.mockResolvedValue('needs-name');
  await port!.open(artifact);
  expect(openArtifactTab).toHaveBeenCalledWith('flow', 'art_1', true);
  expect(await port!.save(artifact)).toBe('needs-name');
  expect(saveArtifactDraft).toHaveBeenCalledWith('tab-1');

  saveArtifactDraft.mockClear();
  openArtifactTab.mockResolvedValue(null);
  await expect(port!.save(artifact)).rejects.toThrow();
  expect(saveArtifactDraft).not.toHaveBeenCalled();
});

test('publication invalidates only cards for the owning thread and unsubscribes cleanly', async () => {
  await mount('thread-1');
  const changed = vi.fn();
  const stop = port!.subscribe!(changed);
  notifyArtifactChange('thread-2');
  expect(changed).not.toHaveBeenCalled();
  notifyArtifactChange('thread-1');
  expect(changed).toHaveBeenCalledOnce();
  stop();
  notifyArtifactChange('thread-1');
  expect(changed).toHaveBeenCalledOnce();
});
