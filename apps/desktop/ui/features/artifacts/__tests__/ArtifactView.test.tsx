import { act } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { ArtifactOpenSnapshot } from '../../../platform/tauri/artifacts.js';
import { ArtifactView } from '../components/ArtifactView.js';
import { listeners, mocks } from './support/view-mocks.js';
import { ID, button, byText, flush, menuItem, mount, page, setupView, snapshot, tab, teardownView } from './support/view-harness.js';

vi.mock('../../../platform/tauri/artifacts.js', async () => (await import('./support/view-mocks.js')).artifactsModule);
vi.mock('../../../platform/tauri/events.js', async () => (await import('./support/view-mocks.js')).eventsModule);

beforeEach(setupView);
afterEach(teardownView);

test('the page runs in its own native page opened from the view token, never inside the Console', async () => {
  mocks.open.mockResolvedValue(snapshot());
  await mount(<ArtifactView tab={tab()} />);

  expect(mocks.pageOpen).toHaveBeenCalledTimes(1);
  expect(mocks.pageOpen).toHaveBeenCalledWith('tok1', expect.objectContaining({ width: expect.any(Number) }));
  expect(page().querySelector('iframe')).toBeNull();
});

test('a new version loads into the same page, and closing the view releases it', async () => {
  mocks.open.mockResolvedValueOnce(snapshot()).mockResolvedValueOnce(snapshot({ currentVersion: 3, activeVersionId: 'v3' }));
  await mount(<ArtifactView tab={tab()} />);
  expect(mocks.pageLoad).not.toHaveBeenCalled();

  await act(async () => listeners.get('artifact://updated')!({ threadId: 'thread-1', artifactId: ID, slug: 'sprint-metrics', draft: false, versionId: 'v3' }));
  await flush();
  expect(mocks.pageLoad).toHaveBeenCalledWith('artifact-page-0', 'tok1');
  expect(mocks.pageOpen).toHaveBeenCalledTimes(1);

  await mount(<div />);
  expect(mocks.pageRelease).toHaveBeenCalledWith('artifact-page-0');
});

test('a page that finishes opening after its view is gone is released, not shown', async () => {
  let finishOpen: (label: string) => void = () => undefined;
  mocks.pageOpen.mockImplementationOnce(() => new Promise((resolve) => { finishOpen = resolve; }));
  mocks.open.mockResolvedValue(snapshot());
  await mount(<ArtifactView tab={tab()} />);

  await mount(<div />);
  await act(async () => finishOpen('artifact-page-late'));
  expect(mocks.pageRelease).toHaveBeenCalledWith('artifact-page-late');
});

test('web links go to the browser and finished downloads are reported, for this page only', async () => {
  mocks.open.mockResolvedValue(snapshot());
  const onOpenLink = vi.fn();
  await mount(<ArtifactView tab={tab()} onOpenLink={onOpenLink} />);

  await act(async () => listeners.get('artifact://open-link')!({ label: 'artifact-page-9', url: 'https://other.example' }));
  await act(async () => listeners.get('artifact://open-link')!({ label: 'artifact-page-0', url: 'https://example.com/docs' }));
  expect(onOpenLink).toHaveBeenCalledTimes(1);
  expect(onOpenLink).toHaveBeenCalledWith('https://example.com/docs');

  await act(async () => listeners.get('artifact://download')!({ label: 'artifact-page-0', fileName: 'report.csv', ok: true }));
  expect(page().textContent).toContain('Saved report.csv to Downloads.');
});

test('an earlier version is read-only with a Restore action; a failed restore is reported', async () => {
  mocks.open.mockResolvedValue(snapshot({ servedVersionId: 'v1', activeVersionId: 'v2' }));
  const onRestore = vi.fn().mockRejectedValueOnce(new Error('nope')).mockResolvedValue(undefined);
  const onSelectVersion = vi.fn();
  const current = tab({ versionId: 'v1' });
  await mount(<ArtifactView tab={current} onRestoreVersion={onRestore} onSelectVersion={onSelectVersion} />);

  expect(page().textContent).toContain('Viewing v1, an earlier version.');
  expect(mocks.pageOpen).toHaveBeenCalledWith('tok1', expect.anything());
  await act(async () => byText('Restore this version').click());
  await flush();
  expect(onRestore).toHaveBeenCalledWith(current.id, 'v1');
  expect(page().querySelector('[role="alert"]')).toBeNull();
  expect(document.body.querySelector('[role="alert"]')?.textContent).toContain('Could not restore this version.');

  await act(async () => document.body.querySelector<HTMLButtonElement>('button[title="Dismiss notification"]')!.click());
  await act(async () => byText('Back to latest').click());
  expect(onSelectVersion).toHaveBeenLastCalledWith(current.id, null);
});

test('source files are read on demand, and a read failure is shown', async () => {
  mocks.open.mockResolvedValue(snapshot());
  mocks.readFile.mockResolvedValueOnce({ path: 'scripts/charts.js', content: 'console.log("chart");' });
  await mount(<ArtifactView tab={tab()} />);

  expect(mocks.readFile).not.toHaveBeenCalled();
  await act(async () => button('Source files').click());
  await act(async () => menuItem('scripts/charts.js').click());
  await flush();
  expect(mocks.readFile).toHaveBeenCalledWith(expect.objectContaining({ slug: 'sprint-metrics', path: 'scripts/charts.js' }));
  expect(page().textContent).toContain('console.log("chart");');
  // The source viewer takes the page's place, so the native page goes away with it.
  expect(mocks.pageRelease).toHaveBeenCalledWith('artifact-page-0');

  await act(async () => byText('Back to preview').click());
  await flush();
  expect(mocks.pageOpen).toHaveBeenCalledTimes(2);

  mocks.readFile.mockRejectedValueOnce(new Error('gone'));
  await act(async () => button('Source files').click());
  await act(async () => menuItem('index.html').click());
  await flush();
  expect(page().querySelector('[role="alert"]')).toBeNull();
  expect(document.body.querySelector('[role="alert"]')?.textContent).toContain('could not be read');
});

test('a slow answer for an older request never replaces a newer one', async () => {
  let resolveSlow: (value: ArtifactOpenSnapshot) => void = () => undefined;
  mocks.open.mockImplementationOnce(() => new Promise((resolve) => { resolveSlow = resolve; }));
  mocks.open.mockResolvedValueOnce(snapshot({ pageToken: 'fresh' }));

  await mount(<ArtifactView tab={tab()} />);
  await mount(<ArtifactView tab={tab({ versionId: 'v1' })} />);
  expect(mocks.pageOpen).toHaveBeenLastCalledWith('fresh', expect.anything());

  await act(async () => resolveSlow(snapshot({ pageToken: 'stale' })));
  await flush();
  const tokens = [...mocks.pageOpen.mock.calls, ...mocks.pageLoad.mock.calls].map((call) => call.join(' '));
  expect(tokens.some((call) => call.includes('stale'))).toBe(false);
});

test('a failed refresh keeps the last good page and says so', async () => {
  mocks.open.mockResolvedValueOnce(snapshot());
  await mount(<ArtifactView tab={tab()} />);
  expect(mocks.pageOpen).toHaveBeenCalledTimes(1);

  mocks.open.mockRejectedValueOnce(new Error('disk'));
  await act(async () => listeners.get('artifact://updated')!({ threadId: 'thread-1', artifactId: ID, slug: 'sprint-metrics', draft: false, versionId: 'v3' }));
  await flush();
  expect(mocks.pageRelease).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain('Could not refresh. Showing the last loaded version.');
  expect(document.body.textContent).not.toContain('could not be loaded');
});

test('only changes to this exact artifact refresh the view', async () => {
  mocks.open.mockResolvedValue(snapshot());
  await mount(<ArtifactView tab={tab()} />);
  expect(mocks.open).toHaveBeenCalledTimes(1);

  const base = { threadId: 'thread-1', artifactId: ID, slug: 'sprint-metrics', draft: false, versionId: 'v3' };
  const fire = (change: Record<string, unknown>) => act(async () => listeners.get('artifact://updated')!({ ...base, ...change }));
  await fire({ draft: true });
  await fire({ artifactId: 'art_99999999-2222-3333-4444-555555555555' });
  await fire({ threadId: 'thread-2' });
  expect(mocks.open).toHaveBeenCalledTimes(1);

  await fire({});
  expect(mocks.open).toHaveBeenCalledTimes(2);
});

test('the first load failing offers retry, and a vanished pinned version offers the latest', async () => {
  mocks.open.mockRejectedValue(new Error('boom'));
  const onSelectVersion = vi.fn();
  const current = tab({ versionId: 'v9' });
  await mount(<ArtifactView tab={current} onSelectVersion={onSelectVersion} />);
  expect(document.body.textContent).toContain('This artifact could not be loaded.');
  await act(async () => byText('Show latest').click());
  expect(onSelectVersion).toHaveBeenCalledWith(current.id, null);

  mocks.open.mockResolvedValue(snapshot());
  await act(async () => byText('Try again').click());
  await flush();
  expect(mocks.pageOpen).toHaveBeenCalledWith('tok1', expect.anything());
});

test('a failed historical selection never labels the last good page as the requested version', async () => {
  const current = tab();
  mocks.open.mockResolvedValueOnce(snapshot()).mockRejectedValueOnce(new Error('version missing'));
  const onRestore = vi.fn();
  await mount(<ArtifactView tab={current} onRestoreVersion={onRestore} />);
  await mount(<ArtifactView tab={{ ...current, versionId: 'v1' }} onRestoreVersion={onRestore} />);
  expect(mocks.pageLoad).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain('Could not refresh. Showing the last loaded version.');
  expect(page().textContent).not.toContain('Viewing v1');
  expect(byText('Restore this version')).toBeUndefined();
});

test('a lesson saved in the old board format says so, never an empty artifact page', async () => {
  mocks.open.mockResolvedValue(snapshot({ kind: 'explanation', pageToken: null, title: 'How loops work' }));
  await mount(<ArtifactView tab={tab()} />);
  await flush();

  expect(page().querySelector('[aria-label="Saved lesson"]')?.textContent).toContain('older format');
  expect(mocks.readFile).not.toHaveBeenCalled();
  expect(mocks.pageOpen).not.toHaveBeenCalled();
});

test('a retired explanation artifact still opens board.json in Source files and never mounts a live page', async () => {
  mocks.open.mockResolvedValue(snapshot({ kind: 'explanation', entry: null, pageToken: 'stale-tok', files: ['board.json'], title: 'How loops work' }));
  mocks.readFile.mockResolvedValue('{"steps":[]}');
  await mount(<ArtifactView tab={tab()} />);
  await flush();

  expect(mocks.pageOpen).not.toHaveBeenCalled();
  expect(page().querySelector('[aria-label="Saved lesson"]')).not.toBeNull();

  await act(async () => button('Source files').click());
  await act(async () => menuItem('board.json').click());
  await flush();

  expect(mocks.readFile).toHaveBeenCalledWith(expect.objectContaining({ path: 'board.json' }));
  expect(page().querySelector('[aria-label="Saved lesson"]')).toBeNull();
});
