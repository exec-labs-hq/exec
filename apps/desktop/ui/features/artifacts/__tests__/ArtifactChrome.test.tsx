import { act } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ArtifactView } from '../components/ArtifactView.js';
import { artifactNameRequests } from '../runtime/name-requests.js';
import { mocks } from './support/view-mocks.js';
import { button, byText, flush, menuItem, mount, page, setupView, snapshot, tab, teardownView } from './support/view-harness.js';

vi.mock('../../../platform/tauri/artifacts.js', async () => (await import('./support/view-mocks.js')).artifactsModule);
vi.mock('../../../platform/tauri/events.js', async () => (await import('./support/view-mocks.js')).eventsModule);

beforeEach(setupView);
afterEach(teardownView);

test('an artifact with no page yet shows one small card with a way to open another', async () => {
  mocks.open.mockResolvedValue(snapshot({ entry: null, pageToken: null, versions: [], files: [], currentVersion: 0, activeVersionId: null }));
  await mount(<ArtifactView tab={tab({ draft: true })} onOpenArtifact={vi.fn()} />);

  expect(page().querySelector('section[aria-label="Empty artifact"]')?.textContent).toContain('Nothing here yet');
  expect(mocks.pageOpen).not.toHaveBeenCalled();
  expect(byText('Open artifact')).toBeDefined();
  // No history yet, so the history chip is not drawn.
  expect(button('Version history')).toBeNull();
});

test('the chip offers Save on a draft and a disabled Saved once saved; it has no browser-style tools', async () => {
  mocks.open.mockResolvedValue(snapshot());
  const onSaveDraft = vi.fn().mockResolvedValue(undefined);
  await mount(<ArtifactView tab={tab({ draft: true })} onSaveDraft={onSaveDraft} />);
  await act(async () => button('Save artifact').click());
  expect(onSaveDraft).toHaveBeenCalledOnce();
  expect(button('Grab an element to reference in chat')).toBeNull();
  expect(page().textContent).not.toContain('Save draft');

  await mount(<ArtifactView tab={tab()} />);
  expect(button('Save artifact')).toBeNull();
  expect(button('Saved').disabled).toBe(true);
});

test('the version menu switches versions and the newest entry returns to live', async () => {
  mocks.open.mockResolvedValue(snapshot());
  const onSelectVersion = vi.fn();
  const current = tab();
  await mount(<ArtifactView tab={current} onSelectVersion={onSelectVersion} />);

  await act(async () => button('Version history').click());
  await act(async () => menuItem('Initial dashboard').click());
  expect(onSelectVersion).toHaveBeenLastCalledWith(current.id, 'v1');

  await act(async () => button('Version history').click());
  await act(async () => menuItem('Added velocity chart').click());
  expect(onSelectVersion).toHaveBeenLastCalledWith(current.id, null);
});

test('Escape cancels a rename without committing it; Enter commits', async () => {
  mocks.open.mockResolvedValue(snapshot());
  const onRename = vi.fn().mockResolvedValue(undefined);
  await mount(<ArtifactView tab={tab()} onRenameArtifact={onRename} />);

  const type = async (value: string) => {
    const input = page().querySelector<HTMLInputElement>('input[aria-label="Artifact title"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    return input;
  };

  await act(async () => byText('Sprint Metrics').click());
  const cancelled = await type('Discarded name');
  await act(async () => {
    cancelled.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    cancelled.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    cancelled.dispatchEvent(new FocusEvent('blur'));
  });
  expect(onRename).not.toHaveBeenCalled();

  await act(async () => byText('Sprint Metrics').click());
  const kept = await type('Release Board');
  await act(async () => {
    kept.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    kept.dispatchEvent(new FocusEvent('blur'));
  });
  expect(onRename).toHaveBeenCalledOnce();
  expect(onRename.mock.calls[0]?.[1]).toBe('Release Board');
});

test('Rename in the actions menu starts editing the title', async () => {
  mocks.open.mockResolvedValue(snapshot());
  await mount(<ArtifactView tab={tab()} onRenameArtifact={vi.fn()} />);
  await act(async () => button('Artifact actions').click());
  await act(async () => menuItem('Rename').click());
  expect(page().querySelector('input[aria-label="Artifact title"]')).not.toBeNull();
});

test('a save that needs a name focuses the title with a hint, even when asked before the view existed', async () => {
  mocks.open.mockResolvedValue(snapshot());
  const draft = tab({ draft: true, title: 'Untitled artifact' });
  artifactNameRequests.raise(draft.id);
  await mount(<ArtifactView tab={draft} />);

  const input = page().querySelector<HTMLInputElement>('input[aria-label="Artifact title"]');
  expect(input).not.toBeNull();
  expect(page().querySelector('[role="status"]')?.textContent).toContain('Name it to save');

  await act(async () => button('Dismiss').click());
  expect(page().textContent).not.toContain('Name it to save');

  // Naming the artifact answers a request that is still open.
  artifactNameRequests.raise(draft.id);
  await mount(<ArtifactView tab={{ ...draft, title: 'Auth flow' }} />);
  expect(artifactNameRequests.get(draft.id)).toBe(0);
});

test('a draft can be duplicated but has no project folder to show or copy; a saved artifact can show its folder', async () => {
  mocks.open.mockResolvedValue(snapshot());
  const onDuplicate = vi.fn().mockResolvedValue(undefined);
  const draft = tab({ draft: true });
  await mount(<ArtifactView tab={draft} onDuplicate={onDuplicate} />);
  await act(async () => button('Artifact actions').click());
  expect(menuItem('Show in Finder').disabled).toBe(true);
  expect(menuItem('Copy path').disabled).toBe(true);
  await act(async () => menuItem('Duplicate artifact').click());
  expect(onDuplicate).toHaveBeenCalledWith(draft.id);

  await mount(<ArtifactView tab={tab()} onDuplicate={onDuplicate} />);
  await act(async () => button('Artifact actions').click());
  expect(menuItem('Show in Finder').disabled).toBe(false);
  mocks.reveal.mockResolvedValue(null);
  await act(async () => menuItem('Show in Finder').click());
  expect(mocks.reveal).toHaveBeenCalledWith(expect.objectContaining({ slug: 'sprint-metrics', draft: undefined }));
});

test('a failed duplicate is reported as a toast', async () => {
  mocks.open.mockResolvedValue(snapshot());
  await mount(<ArtifactView tab={tab()} onDuplicate={vi.fn().mockRejectedValue(new Error('no'))} />);
  await act(async () => button('Artifact actions').click());
  await act(async () => menuItem('Duplicate artifact').click());
  await flush();
  expect(page().querySelector('[role="alert"]')).toBeNull();
  expect(document.body.querySelector('[role="alert"]')?.textContent).toContain('Could not duplicate this artifact.');
});


test('Refresh reloads the artifact and runs its page again, in the same page', async () => {
  mocks.open.mockResolvedValue(snapshot());
  await mount(<ArtifactView tab={tab()} onOpenArtifact={vi.fn()} />);
  const opens = mocks.open.mock.calls.length;

  await act(async () => button('Refresh').click());
  await flush();

  expect(mocks.open.mock.calls.length).toBe(opens + 1);
  expect(mocks.pageReload).toHaveBeenCalledWith('artifact-page-0');
  expect(mocks.pageOpen).toHaveBeenCalledTimes(1);
});

test('a view-only artifact offers no Rename, Save, Duplicate or Restore, but history and source stay readable', async () => {
  mocks.open.mockResolvedValue(snapshot());
  const handlers = { onRenameArtifact: vi.fn(), onSaveDraft: vi.fn(), onDuplicate: vi.fn(), onRestoreVersion: vi.fn(), onSelectVersion: vi.fn() };
  await mount(<ArtifactView tab={{ ...tab({ draft: true, versionId: 'v1' }), readOnly: true }} {...handlers} />);
  expect(button('Save artifact')).toBeNull();
  expect(button('View only')?.disabled).toBe(true);
  expect(page().querySelector('button[title="Rename"]')).toBeNull();
  await act(async () => button('Artifact actions').click());
  expect(menuItem('Rename')).toBeUndefined();
  expect(menuItem('Duplicate artifact')).toBeUndefined();
  expect(byText('Restore this version')).toBeUndefined();
  expect(button('Version history')).not.toBeNull();
  expect(button('Source files')).not.toBeNull();
  expect(Object.values(handlers).filter((fn) => fn !== handlers.onSelectVersion).every((fn) => fn.mock.calls.length === 0)).toBe(true);
});
