import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { ReportProblemRow } from '../ReportProblemRow.js';

const mocks = vi.hoisted(() => ({
  exportDiagnostics: vi.fn(),
  openExternalUrl: vi.fn(),
  showErrorToast: vi.fn(),
  showInfoToast: vi.fn(),
}));
vi.mock('../../../../platform/tauri/diagnostics.js', () => ({ exportDiagnostics: mocks.exportDiagnostics }));
vi.mock('../../../../platform/tauri/window.js', () => ({ openExternalUrl: mocks.openExternalUrl }));
vi.mock('../../../../components/toast.js', () => ({
  showErrorToast: mocks.showErrorToast,
  showInfoToast: mocks.showInfoToast,
}));

const saved = { fileName: 'Exec-diagnostics-1.zip', issueUrl: 'https://github.com/example/exec/issues/new?title=Bug+report' };
let host: HTMLDivElement;
let root: Root;

const button = (): HTMLButtonElement => {
  const found = host.querySelector('button');
  if (!found) throw new Error('The report button is missing.');
  return found;
};
const click = (): Promise<void> => act(async () => { button().click(); });

beforeEach(async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  vi.resetAllMocks();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<ReportProblemRow />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('one click saves the file, opens the prepared issue, and says what to do next', async () => {
  mocks.exportDiagnostics.mockResolvedValueOnce(saved);
  mocks.openExternalUrl.mockResolvedValueOnce(undefined);
  await click();
  expect(mocks.openExternalUrl).toHaveBeenCalledWith(saved.issueUrl);
  expect(mocks.showInfoToast.mock.calls[0]?.[0]).toContain('Exec-diagnostics-1.zip');
  expect(mocks.showInfoToast.mock.calls[0]?.[0]).toContain('uploads the file to GitHub immediately');
  expect(host.textContent).toContain('Submit publishes the issue.');
  expect(new URL(mocks.openExternalUrl.mock.calls[0]?.[0]).search).not.toContain(saved.fileName);
  expect(mocks.showErrorToast).not.toHaveBeenCalled();
  expect(button().disabled).toBe(false);
});

test('a failed export shows one retryable error toast and opens nothing', async () => {
  mocks.exportDiagnostics.mockRejectedValueOnce(new Error('disk full'));
  await click();
  expect(mocks.openExternalUrl).not.toHaveBeenCalled();
  expect(mocks.showErrorToast).toHaveBeenCalledTimes(1);
  expect(mocks.showErrorToast.mock.calls[0]?.[1]).toMatchObject({ action: { label: 'Try again' } });
  expect(button().disabled).toBe(false);
});

test('when GitHub cannot open the saved file is still named so nothing is lost', async () => {
  mocks.exportDiagnostics.mockResolvedValueOnce(saved);
  mocks.openExternalUrl.mockRejectedValueOnce(new Error('no browser'));
  await click();
  expect(mocks.showErrorToast.mock.calls[0]?.[1]).toMatchObject({
    description: expect.stringContaining('Exec-diagnostics-1.zip'),
  });
  expect(mocks.showInfoToast).not.toHaveBeenCalled();
});

test('a second click while preparing does not start a second export', async () => {
  let finish: (value: typeof saved) => void = () => undefined;
  mocks.exportDiagnostics.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  mocks.openExternalUrl.mockResolvedValue(undefined);
  await click();
  await click();
  expect(mocks.exportDiagnostics).toHaveBeenCalledTimes(1);
  await act(async () => finish(saved));
  expect(mocks.openExternalUrl).toHaveBeenCalledTimes(1);
});

test('a browser retry opens the existing draft without saving another zip', async () => {
  mocks.exportDiagnostics.mockResolvedValueOnce(saved);
  mocks.openExternalUrl.mockRejectedValueOnce(new Error('no browser')).mockResolvedValueOnce(undefined);
  await click();
  const retry = mocks.showErrorToast.mock.calls[0]?.[1]?.action;
  expect(retry?.label).toBe('Try again');
  await act(async () => { await retry?.onClick(); });
  expect(mocks.exportDiagnostics).toHaveBeenCalledTimes(1);
  expect(mocks.openExternalUrl.mock.calls).toEqual([[saved.issueUrl], [saved.issueUrl]]);
});

test('a toast retry from an unmounted row does nothing', async () => {
  mocks.exportDiagnostics.mockRejectedValueOnce(new Error('write failed')).mockResolvedValueOnce(saved);
  await click();
  const retry = mocks.showErrorToast.mock.calls[0]?.[1]?.action;
  await act(async () => root.render(null));
  await act(async () => { await retry.onClick(); });
  expect(mocks.exportDiagnostics).toHaveBeenCalledTimes(1);
  expect(mocks.openExternalUrl).not.toHaveBeenCalled();
});

test.each([
  ['busy', 'A report is already being prepared.'],
  ['downloads_unavailable', "Exec couldn't find Downloads."],
  ['prepare_failed', "Exec couldn't prepare the report."],
  ['save_failed', "Exec couldn't save the diagnostics file."],
])('the %s failure has its own recovery message', async (code, title) => {
  mocks.exportDiagnostics.mockRejectedValueOnce({ code, message: 'raw detail', retryable: true });
  await click();
  expect(mocks.showErrorToast.mock.calls[0]?.[0]).toBe(title);
  expect(JSON.stringify(mocks.showErrorToast.mock.calls)).not.toContain('raw detail');
  expect(mocks.openExternalUrl).not.toHaveBeenCalled();
});

test('leaving Settings while an export runs never opens its browser tab', async () => {
  let finish: (value: typeof saved) => void = () => undefined;
  mocks.exportDiagnostics.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  await click();
  await act(async () => root.render(null));
  await act(async () => finish(saved));
  expect(mocks.openExternalUrl).not.toHaveBeenCalled();
});
