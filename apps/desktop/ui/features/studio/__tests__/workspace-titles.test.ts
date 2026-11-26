import { expect, test, vi } from 'vitest';
import type { CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import type { Entry } from '../runtime/workspace-entries.js';
import { createWorkspaceTitles, RenameBusyError } from '../runtime/workspace-titles.js';

function setup(surface: 'editor' | 'canvas') {
  const tab = { id: 'tab-1', projectId: 'cp_1', threadId: 't', slug: 'one', title: 'One', surface } as CanvasWorkspaceTab;
  let finish!: (saved: boolean) => void;
  const edit = vi.fn(() => new Promise<boolean>((done) => { finish = done; }));
  const entry = { session: { edit }, title: 'One', threadId: 't' } as unknown as Entry;
  const titles = createWorkspaceTitles({ getTab: () => tab, getEntry: () => entry, canRename: () => true, onTabChange: vi.fn() });
  return { titles, edit, finish: (saved: boolean) => finish(saved) };
}

test('a different name sent while one is saving is refused as busy, and the single write still settles', async () => {
  const { titles, edit, finish } = setup('editor');
  const first = titles.rename('tab-1', 'First');
  await Promise.resolve();
  await expect(titles.rename('tab-1', 'Second')).rejects.toBeInstanceOf(RenameBusyError);
  await expect(titles.rename('tab-1', 'Second')).rejects.toThrow('This video is still saving its previous name. Try again in a moment.');
  expect(edit).toHaveBeenCalledTimes(1);
  expect(edit).toHaveBeenCalledWith({ kind: 'title', title: 'First' });
  const same = titles.rename('tab-1', 'First');
  finish(true);
  await expect(first).resolves.toBeUndefined();
  await expect(same).resolves.toBeUndefined();
  expect(titles.getSnapshot().size).toBe(0);
});

test('a failed save names the project type and clears the pending state', async () => {
  for (const [surface, noun] of [['editor', 'video'], ['canvas', 'canvas']] as const) {
    const { titles, finish } = setup(surface);
    const pending = titles.rename('tab-1', 'Next');
    await Promise.resolve();
    finish(false);
    await expect(pending).rejects.toThrow(`This ${noun} could not be renamed. Try again.`);
    expect(titles.getSnapshot().size).toBe(0);
  }
});
