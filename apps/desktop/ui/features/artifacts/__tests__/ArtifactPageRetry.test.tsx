import { act } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ArtifactView } from '../components/ArtifactView.js';
import { listeners, mocks } from './support/view-mocks.js';
import { button, flush, mount, setupView, snapshot, tab, teardownView } from './support/view-harness.js';
import type { ArtifactOpenSnapshot } from '../../../platform/tauri/artifacts.js';

vi.mock('../../../platform/tauri/artifacts.js', async () => (await import('./support/view-mocks.js')).artifactsModule);
vi.mock('../../../platform/tauri/events.js', async () => (await import('./support/view-mocks.js')).eventsModule);

beforeEach(setupView);
afterEach(teardownView);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

// Native page commands currently return String errors, normalized by invokeFinite to internal.
const missingPage = { code: 'internal', message: 'Something went wrong. Please try again.', retryable: false };

test('Refresh retries a failed native page open using the refreshed snapshot token', async () => {
  mocks.open.mockResolvedValueOnce(snapshot({ pageToken: 'expired' })).mockResolvedValue(snapshot({ pageToken: 'fresh' }));
  mocks.pageOpen.mockRejectedValueOnce(new Error('token expired')).mockResolvedValue('artifact-retry');
  await mount(<ArtifactView tab={tab()} />);
  expect(document.body.textContent).toContain('Could not show this artifact. Try Refresh.');

  await act(async () => button('Refresh').click());
  await flush();
  expect(mocks.pageOpen).toHaveBeenCalledTimes(2);
  expect(mocks.pageOpen).toHaveBeenLastCalledWith('fresh', expect.anything());
  expect(document.body.textContent).not.toContain('Could not show this artifact. Try Refresh.');
  await mount(<div />);
  expect(mocks.pageRelease).toHaveBeenCalledWith('artifact-retry');
});

test('a failed explicit retry waits for another Refresh instead of looping', async () => {
  mocks.open.mockResolvedValue(snapshot());
  mocks.pageOpen.mockRejectedValue(new Error('unavailable'));
  await mount(<ArtifactView tab={tab()} />);
  expect(mocks.pageOpen).toHaveBeenCalledTimes(1);
  await act(async () => button('Refresh').click());
  await flush();
  expect(mocks.pageOpen).toHaveBeenCalledTimes(2);
  await flush();
  expect(mocks.pageOpen).toHaveBeenCalledTimes(2);
});

test('Refresh reopens a missing native page once using its newly authorized token', async () => {
  mocks.open.mockResolvedValueOnce(snapshot()).mockResolvedValue(snapshot({ pageToken: 'fresh' }));
  mocks.pageReload.mockRejectedValueOnce(missingPage);
  mocks.pageOpen.mockResolvedValueOnce('gone-page').mockResolvedValue('recovered-page');
  await mount(<ArtifactView tab={tab()} />);

  await act(async () => button('Refresh').click());
  await flush();
  expect(mocks.pageReload).toHaveBeenCalledExactlyOnceWith('gone-page');
  expect(mocks.pageOpen).toHaveBeenCalledTimes(2);
  expect(mocks.pageOpen).toHaveBeenLastCalledWith('fresh', expect.anything());
  expect(mocks.pageRelease).toHaveBeenCalledWith('gone-page');
});

test('successful native recovery clears the obsolete version-load failure', async () => {
  const pending = deferred<null>();
  mocks.open.mockResolvedValueOnce(snapshot()).mockResolvedValue(snapshot({ pageToken: 'fresh' }));
  mocks.pageReload.mockReturnValueOnce(pending.promise);
  mocks.pageLoad.mockRejectedValueOnce(missingPage);
  await mount(<ArtifactView tab={tab()} />);
  await act(async () => button('Refresh').click());
  await flush();
  expect(document.body.textContent).toContain('Could not show this version. Try Refresh.');
  await act(async () => pending.reject(missingPage));
  await flush();
  expect(mocks.pageOpen).toHaveBeenCalledTimes(2);
  expect(document.body.textContent).not.toContain('Could not show this version. Try Refresh.');
});

test('native recovery preserves unrelated action errors', async () => {
  const pending = deferred<null>();
  mocks.open.mockResolvedValueOnce(snapshot()).mockResolvedValue(snapshot({ pageToken: 'fresh' }));
  mocks.pageReload.mockReturnValueOnce(pending.promise);
  mocks.pageLoad.mockRejectedValueOnce(missingPage);
  await mount(<ArtifactView tab={tab()} />);
  await act(async () => button('Refresh').click());
  await act(async () => listeners.get('artifact://download')!({ label: 'artifact-page-0', fileName: 'report.csv', ok: false }));
  await act(async () => pending.reject(missingPage));
  await flush();
  expect(mocks.pageOpen).toHaveBeenCalledTimes(2);
  expect(document.body.textContent).toContain('Could not download report.csv.');
});

test('a failed snapshot Refresh never reloads or reopens the previous authorized view', async () => {
  mocks.open.mockResolvedValueOnce(snapshot()).mockRejectedValueOnce(new Error('unavailable'));
  await mount(<ArtifactView tab={tab()} />);

  await act(async () => button('Refresh').click());
  await flush();
  expect(mocks.pageReload).not.toHaveBeenCalled();
  expect(mocks.pageOpen).toHaveBeenCalledTimes(1);
  expect(document.body.textContent).toContain('Could not refresh. Showing the last loaded version.');
});

test.each(['version', 'unmount'] as const)('a snapshot Refresh superseded by %s cannot reload the page', async change => {
  const pending = deferred<ArtifactOpenSnapshot>();
  mocks.open.mockResolvedValueOnce(snapshot()).mockReturnValueOnce(pending.promise)
    .mockResolvedValue(snapshot({ pageToken: 'historical', servedVersionId: 'v1' }));
  const current = tab();
  await mount(<ArtifactView tab={current} />);
  await act(async () => button('Refresh').click());
  await mount(change === 'unmount' ? <div /> : <ArtifactView tab={{ ...current, versionId: 'v1' }} />);
  await act(async () => pending.resolve(snapshot({ pageToken: 'stale' })));
  await flush();

  expect(mocks.pageReload).not.toHaveBeenCalled();
  expect(mocks.pageOpen).toHaveBeenCalledTimes(1);
  if (change === 'version') {
    expect(mocks.pageLoad).toHaveBeenLastCalledWith('artifact-page-0', 'historical');
  }
});

test.each(['version', 'tab', 'unmount'] as const)('a late reload failure after %s does not recreate a native page', async change => {
  const pending = deferred<null>();
  mocks.open.mockResolvedValue(snapshot());
  mocks.pageReload.mockReturnValueOnce(pending.promise);
  const current = tab();
  await mount(<ArtifactView tab={current} />);
  await act(async () => button('Refresh').click());
  expect(mocks.pageReload).toHaveBeenCalledTimes(1);

  const next = change === 'tab' ? tab({ artifactId: 'art_other', slug: 'other' }) : { ...current, versionId: 'v1' };
  if (change === 'tab') mocks.open.mockResolvedValue(snapshot({ artifactId: next.artifactId, pageToken: 'other' }));
  await mount(change === 'unmount' ? <div /> : <ArtifactView tab={next} />);
  const opened = mocks.pageOpen.mock.calls.length;
  await act(async () => pending.reject(missingPage));
  await flush();
  expect(mocks.pageOpen).toHaveBeenCalledTimes(opened);
});

test('a successful Refresh reloads its existing page without recreating it', async () => {
  mocks.open.mockResolvedValue(snapshot());
  await mount(<ArtifactView tab={tab()} />);
  await act(async () => button('Refresh').click());
  await flush();
  expect(mocks.pageReload).toHaveBeenCalledExactlyOnceWith('artifact-page-0');
  expect(mocks.pageOpen).toHaveBeenCalledTimes(1);
  expect(mocks.pageRelease).not.toHaveBeenCalled();
});

test('an unsuccessful native recovery reports the failure and waits for the next Refresh', async () => {
  mocks.open.mockResolvedValue(snapshot());
  mocks.pageReload.mockRejectedValueOnce(missingPage);
  mocks.pageOpen.mockResolvedValueOnce('gone-page').mockRejectedValue(new Error('unavailable'));
  await mount(<ArtifactView tab={tab()} />);
  await act(async () => button('Refresh').click());
  await flush();

  expect(mocks.pageOpen).toHaveBeenCalledTimes(2);
  expect(document.body.textContent).toContain('Could not show this artifact. Try Refresh.');
  await flush();
  expect(mocks.pageOpen).toHaveBeenCalledTimes(2);
});

test('Refresh recovers a failed version load even when its snapshot token is unchanged and native reload would succeed', async () => {
  const current = tab();
  const historical = snapshot({ pageToken: 'historical', servedVersionId: 'v1', entry: 'home.html', files: ['home.html'] });
  mocks.open.mockResolvedValueOnce(snapshot()).mockResolvedValue(historical);
  mocks.pageOpen.mockResolvedValueOnce('old-page').mockResolvedValue('recovered-page');
  mocks.pageLoad.mockRejectedValueOnce(new Error('navigation failed'));
  await mount(<ArtifactView tab={current} />);
  await mount(<ArtifactView tab={{ ...current, versionId: 'v1' }} />);
  expect(document.body.textContent).toContain('Could not show this version. Try Refresh.');

  await act(async () => button('Refresh').click());
  await flush();
  expect(mocks.pageOpen).toHaveBeenCalledTimes(2);
  expect(mocks.pageOpen).toHaveBeenLastCalledWith('historical', expect.anything());
  expect(mocks.pageRelease).toHaveBeenCalledExactlyOnceWith('old-page');
  expect(mocks.pageReload).not.toHaveBeenCalled();
  expect(document.body.textContent).not.toContain('Could not show this version. Try Refresh.');
});

test('loading a newer view successfully clears only the obsolete version-load error', async () => {
  const current = tab();
  mocks.open.mockResolvedValueOnce(snapshot())
    .mockResolvedValueOnce(snapshot({ pageToken: 'historical', servedVersionId: 'v1' }))
    .mockResolvedValue(snapshot({ pageToken: 'latest' }));
  mocks.pageLoad.mockRejectedValueOnce(new Error('navigation failed'));
  await mount(<ArtifactView tab={current} />);
  await mount(<ArtifactView tab={{ ...current, versionId: 'v1' }} />);
  expect(document.body.textContent).toContain('Could not show this version. Try Refresh.');

  await mount(<ArtifactView tab={current} />);
  expect(mocks.pageLoad).toHaveBeenLastCalledWith('artifact-page-0', 'latest');
  expect(document.body.textContent).not.toContain('Could not show this version. Try Refresh.');
});

test('returning to the last shown version supersedes a pending version load and ignores its late failure', async () => {
  const current = tab();
  const pending = deferred<null>();
  mocks.open.mockResolvedValueOnce(snapshot())
    .mockResolvedValueOnce(snapshot({ pageToken: 'historical', servedVersionId: 'v1' }))
    .mockResolvedValue(snapshot());
  mocks.pageLoad.mockReturnValueOnce(pending.promise);
  await mount(<ArtifactView tab={current} />);
  await mount(<ArtifactView tab={{ ...current, versionId: 'v1' }} />);
  await mount(<ArtifactView tab={current} />);
  expect(mocks.pageLoad).toHaveBeenCalledTimes(2);
  expect(mocks.pageLoad).toHaveBeenLastCalledWith('artifact-page-0', 'tok1');

  await act(async () => pending.reject(new Error('obsolete navigation failed')));
  await act(async () => button('Refresh').click());
  await flush();
  expect(mocks.pageReload).toHaveBeenCalledExactlyOnceWith('artifact-page-0');
  expect(mocks.pageOpen).toHaveBeenCalledTimes(1);
  expect(document.body.textContent).not.toContain('Could not show this version. Try Refresh.');
});
