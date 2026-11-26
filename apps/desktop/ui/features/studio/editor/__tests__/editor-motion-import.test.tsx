import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { tab } from '../../__tests__/support/chrome-fixture.js';
import { SAMPLE_PLAN } from './motion-import-fixtures.js';

const native = vi.hoisted(() => ({
  pickFolder: vi.fn(),
  inspectMotionFolder: vi.fn(),
  importMotionFolder: vi.fn(),
  isCurrent: vi.fn(() => true),
}));

vi.mock('../../../../platform/tauri/projects/picker.js', () => ({ pickFolder: native.pickFolder }));
vi.mock('../../../../platform/tauri/studio/motion-import.js', () => ({
  inspectMotionFolder: native.inspectMotionFolder,
  importMotionFolder: native.importMotionFolder,
}));
vi.mock('../../runtime/useLiveSession.js', () => {
  const session = { isCurrent: native.isCurrent, getCanEdit: () => true };
  return { useLiveSession: () => () => session };
});
vi.mock('../../../../components/Modal.js', async () => ({
  Modal: (await import('./motion-import-fixtures.js')).TestModal,
}));

import { EditorMotionImport } from '../components/EditorMotionImport.js';
import { onToastDispatchedForTest } from '../../../../components/toast.js';
import { useMotionImport, type MotionImportFlow } from '../../runtime/useMotionImport.js';

let host: HTMLDivElement;
let root: Root;
const openCanvas = vi.fn();
const onCompose = vi.fn();

async function renderToolbar(compose?: (prompt: string) => void) {
  await act(async () => root.render(<EditorMotionImport tab={tab} openCanvas={openCanvas} onCompose={compose} />));
}

beforeEach(async () => {
  vi.resetAllMocks();
  native.isCurrent.mockReturnValue(true);
  native.pickFolder.mockResolvedValue('/fixtures/motion');
  openCanvas.mockResolvedValue('imported-tab');
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await renderToolbar(onCompose);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const clickImport = async () => { await act(async () => host.querySelector('button')!.click()); };
const findButton = (rootEl: ParentNode, label: string) =>
  [...rootEl.querySelectorAll('button')].find((b) => b.textContent?.trim().includes(label))!;

it('preflights into the review modal and imports with requestId and expectedSnapshotHash', async () => {
  native.inspectMotionFolder.mockResolvedValue({ kind: 'plan', plan: SAMPLE_PLAN });
  native.importMotionFolder.mockResolvedValue({ kind: 'project', slug: 'launch-reel', projectId: 'cp_imported', title: 'Launch reel' });

  await clickImport();
  expect(native.pickFolder).toHaveBeenCalledWith('Import motion folder');
  expect(native.inspectMotionFolder).toHaveBeenCalledWith(tab.threadId, '/fixtures/motion');
  expect(native.importMotionFolder).not.toHaveBeenCalled();

  const dialog = host.querySelector('[role="dialog"]')!;
  expect(dialog.getAttribute('aria-label')).toBe('Launch reel');
  expect(dialog.getAttribute('data-subtitle')).toBe('1280 x 720 - 30 fps - 1:01.0');
  expect(dialog.textContent).toContain('Hero intro');
  expect(dialog.textContent).toContain('Shared source');
  expect(dialog.textContent).toContain('15 beats');
  expect(dialog.textContent).toContain('Lower third');
  expect(dialog.textContent).toContain('Overlay');
  expect(dialog.textContent).toContain('audio/theme.mp3');
  expect(dialog.textContent).toContain('Headline');
  expect(dialog.textContent).toContain('Unbound: Brand blue');
  expect(dialog.textContent).toContain('renders/preview.mp4');

  await act(async () => findButton(dialog, 'Import project').click());
  expect(native.importMotionFolder).toHaveBeenCalledWith(tab.threadId, '/fixtures/motion', {
    requestId: expect.any(String),
    expectedSnapshotHash: 'snap-abc123',
  });
  expect(openCanvas).toHaveBeenCalledWith('launch-reel', 'cp_imported', expect.any(Function), false, 'editor', tab.threadId);
});

it('ignores late responses when cancelled during inspecting or review', async () => {
  const deferred = Promise.withResolvers<unknown>();
  native.inspectMotionFolder.mockImplementation(() => deferred.promise);

  await clickImport();
  const pendingDialog = host.querySelector('[role="dialog"]')!;
  expect(pendingDialog.textContent).toContain('Checking motion project...');

  await act(async () => findButton(pendingDialog, 'Cancel').click());
  expect(host.querySelector('[role="dialog"]')).toBeNull();

  await act(async () => {
    deferred.resolve({ kind: 'plan', plan: SAMPLE_PLAN });
    await Promise.resolve();
  });
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(native.importMotionFolder).not.toHaveBeenCalled();

  native.inspectMotionFolder.mockResolvedValueOnce({ kind: 'plan', plan: SAMPLE_PLAN });
  await clickImport();
  const reviewDialog = host.querySelector('[role="dialog"]')!;
  await act(async () => findButton(reviewDialog, 'Cancel').click());
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(openCanvas).not.toHaveBeenCalled();
});

it('shows typed toast recovery actions with sanitized copy and zero path or jargon leakage', async () => {
  native.inspectMotionFolder.mockRejectedValueOnce({
    code: 'motion_import_missing_asset', message: 'Missing /Users/alice/secret/logo.png', retryable: false,
  });
  await clickImport();
  let toast = document.querySelector('[data-exec-toast]')!;
  expect(toast.textContent).toContain('Missing project file');
  expect(toast.textContent).not.toContain('/Users/alice');
  expect(toast.textContent).toContain('Locate file');

  native.pickFolder.mockResolvedValueOnce(null);
  await act(async () => findButton(toast, 'Locate file').click());
  await act(async () => { await Promise.resolve(); });
  expect(native.pickFolder).toHaveBeenCalledTimes(2);
  expect(document.activeElement).toBe(host.querySelector('button'));

  native.pickFolder.mockResolvedValueOnce('/fixtures/motion');
  native.inspectMotionFolder.mockResolvedValueOnce({ kind: 'plan', plan: SAMPLE_PLAN });
  native.importMotionFolder.mockRejectedValueOnce({ code: 'motion_import_stale_source', message: 'stale', retryable: true });
  await clickImport();
  await act(async () => findButton(host.querySelector('[role="dialog"]')!, 'Import project').click());
  toast = document.querySelector('[data-exec-toast]')!;
  expect(toast.textContent).toContain('Folder changed during import');
  native.inspectMotionFolder.mockResolvedValueOnce({ kind: 'plan', plan: SAMPLE_PLAN });
  await act(async () => findButton(toast, 'Try again').click());
  expect(native.inspectMotionFolder).toHaveBeenLastCalledWith(tab.threadId, '/fixtures/motion');
  await act(async () => findButton(host.querySelector('[role="dialog"]')!, 'Cancel').click());

  native.pickFolder.mockResolvedValueOnce('/fixtures/cycle');
  native.inspectMotionFolder.mockRejectedValueOnce({
    code: 'motion_import_cycle', message: 'Sidecar bridge rejected cycle in /tmp/a.html', retryable: false,
  });
  await clickImport();
  toast = document.querySelector('[data-exec-toast]')!;
  expect(toast.textContent).toContain('Circular scene reference');
  expect(toast.textContent).not.toMatch(/sidecar|bridge|rejected|\/tmp/i);
  expect(toast.textContent).toContain('Choose another folder');

  native.pickFolder.mockResolvedValueOnce('/fixtures/slow');
  native.inspectMotionFolder.mockRejectedValueOnce({ code: 'timeout', message: 'timed out', retryable: true });
  await clickImport();
  toast = document.querySelector('[data-exec-toast]')!;
  expect(toast.textContent).toContain('Import took too long');
  expect([...toast.querySelectorAll('button')].map((b) => b.textContent?.trim())).toEqual(
    expect.arrayContaining(['Try again', 'Choose another folder']),
  );
});

it('renders guide Markdown inertly with plain dashes and sends a reference brief to onCompose', async () => {
  native.inspectMotionFolder.mockResolvedValue({
    kind: 'guide',
    guide: {
      markdown: '# Product motion\n\n<img src="https://example.com/guide.png">',
      width: 640, height: 360, durationSeconds: 2,
      stages: [{ start: 0, end: 2, label: 'Lead with the product', status: 'inferred' }],
      demos: [], assets: [],
    },
  });
  await clickImport();
  const dialog = host.querySelector('[role="dialog"]')!;
  expect(dialog.getAttribute('aria-label')).toBe('Product motion');
  expect(dialog.textContent).toContain('0:00.0 - 0:02.0');
  expect(dialog.textContent).not.toMatch(/[\u2013\u2014]/);
  expect(dialog.textContent).toContain('Lead with the product');
  expect(dialog.querySelector('summary')?.getAttribute('data-autofocus')).toBe('true');
  expect(dialog.querySelector('pre')?.className).toContain('focus-visible:ring-1');
  expect(dialog.querySelector('img')).toBeNull();
  expect(openCanvas).not.toHaveBeenCalled();

  await act(async () => findButton(dialog, 'Use as reference').click());
  expect(onCompose).toHaveBeenCalledTimes(1);
  const brief = onCompose.mock.calls[0]?.[0] as string;
  expect(brief).toContain('creative reference material only');
  expect(brief).toContain('640 x 360');
  expect(brief).toContain('Lead with the product');
  expect(host.querySelector('[role="dialog"]')).toBeNull();
});

const RENDERED_ERROR = {
  kind: 'error',
  error: { code: 'motion_import_unsupported', message: 'Unsupported script', retryable: false },
  renderedFallback: { relativePath: 'renders/final.mp4' },
};

it('imports the rendered clip from the plan with a separate stable request ID and no snapshot hash', async () => {
  native.inspectMotionFolder.mockResolvedValue({ kind: 'plan', plan: SAMPLE_PLAN });
  native.importMotionFolder.mockRejectedValueOnce({ code: 'timeout', message: 'slow', retryable: true });
  await clickImport();
  await act(async () => findButton(host.querySelector('[role="dialog"]')!, 'Import as rendered clip').click());
  const first = native.importMotionFolder.mock.calls[0]![2];
  expect(first).toEqual({ requestId: expect.any(String), renderedClip: 'renders/preview.mp4' });
  expect(first).not.toHaveProperty('expectedSnapshotHash');

  // Unresolved retry reuses the same native request ID.
  const toast = document.querySelector('[data-exec-toast]')!;
  await act(async () => findButton(toast, 'Try again').click());
  native.importMotionFolder.mockResolvedValueOnce({ kind: 'project', slug: 'r', projectId: 'cp_r', title: 'R' });
  await act(async () => findButton(host.querySelector('[role="dialog"]')!, 'Import project').click());
  expect(native.importMotionFolder.mock.calls[1]![2].requestId).not.toBe(first.requestId);
  expect(native.importMotionFolder.mock.calls[1]![2].expectedSnapshotHash).toBe('snap-abc123');
});

it('offers rendered import from a typed inspect failure and keeps one busy guard', async () => {
  native.inspectMotionFolder.mockResolvedValue(RENDERED_ERROR);
  const deferred = Promise.withResolvers<unknown>();
  native.importMotionFolder.mockImplementation(() => deferred.promise);
  await clickImport();
  const toast = document.querySelector('[data-exec-toast]')!;
  expect(toast.textContent).toContain('Import as rendered clip');
  await act(async () => findButton(toast, 'Import as rendered clip').click());
  expect(native.importMotionFolder).toHaveBeenCalledWith(tab.threadId, '/fixtures/motion', {
    requestId: expect.any(String), renderedClip: 'renders/final.mp4',
  });
  expect(host.querySelector('button')!.hasAttribute('disabled')).toBe(true);
  const dialog = host.querySelector('[role="dialog"]')!;
  expect(findButton(dialog, 'Cancel').hasAttribute('disabled')).toBe(true);
  await act(async () => { deferred.resolve({ kind: 'project', slug: 'r', projectId: 'cp_r', title: 'R' }); await Promise.resolve(); });
  expect(openCanvas).toHaveBeenCalledWith('r', 'cp_r', expect.any(Function), false, 'editor', tab.threadId);
  expect(host.querySelector('button')!.hasAttribute('disabled')).toBe(false);
});

it('reuses the request ID for an unresolved retry of the same plan', async () => {
  native.inspectMotionFolder.mockResolvedValue({ kind: 'plan', plan: SAMPLE_PLAN });
  native.importMotionFolder.mockRejectedValueOnce({ code: 'timeout', message: 'slow', retryable: true });
  await clickImport();
  await act(async () => findButton(host.querySelector('[role="dialog"]')!, 'Import project').click());
  native.importMotionFolder.mockResolvedValueOnce({ kind: 'project', slug: 'r', projectId: 'cp_r', title: 'R' });
  await act(async () => findButton(document.querySelector('[data-exec-toast]')!, 'Try again').click());
  await act(async () => findButton(host.querySelector('[role="dialog"]')!, 'Import project').click());
  const [a, b] = native.importMotionFolder.mock.calls.map((call) => call[2].requestId);
  expect(a).toBe(b);
});

it('settles to idle when the session guard fails during a deferred picker', async () => {
  const picker = Promise.withResolvers<string | null>();
  native.pickFolder.mockImplementation(() => picker.promise);
  await clickImport();
  expect(host.querySelector('button')!.hasAttribute('disabled')).toBe(true);
  native.isCurrent.mockReturnValue(false);
  await act(async () => { picker.resolve('/fixtures/motion'); await Promise.resolve(); });
  expect(native.inspectMotionFolder).not.toHaveBeenCalled();
  expect(host.querySelector('button')!.hasAttribute('disabled')).toBe(false);
});

it.each(['import', 'open'] as const)('reports a saved import once when the thread changes during %s', async (phase) => {
  let flow!: MotionImportFlow;
  const opening = Promise.withResolvers<string | null>();
  const openProject = vi.fn(() => opening.promise);
  function Probe() {
    flow = useMotionImport({ getThreadId: () => 'th', openProject });
    return null;
  }
  await act(async () => root.render(<Probe />));
  native.inspectMotionFolder.mockResolvedValue({ kind: 'plan', plan: SAMPLE_PLAN });
  const saved = Promise.withResolvers<unknown>();
  native.importMotionFolder.mockImplementation(() => saved.promise);
  const toasts: string[] = [];
  const unsubscribe = onToastDispatchedForTest((t) => toasts.push(t.body));
  await act(async () => flow.start());
  await act(async () => { void flow.confirmImport(); });
  const resolveSaved = async () => { await act(async () => { saved.resolve({ kind: 'project', slug: 's', projectId: 'cp_s', title: 'S' }); }); };
  if (phase === 'open') await resolveSaved();
  await act(async () => flow.cancel());
  expect(flow.phase).toBe('idle');
  if (phase === 'import') await resolveSaved();
  else await act(async () => opening.resolve(null));
  expect(openProject).toHaveBeenCalledTimes(phase === 'open' ? 1 : 0);
  unsubscribe();
  expect(toasts.filter((body) => body.includes('Saved videos'))).toHaveLength(1);
});

it('keeps a failed rendered import retryable with the same request ID', async () => {
  native.inspectMotionFolder.mockResolvedValue(RENDERED_ERROR);
  native.importMotionFolder.mockRejectedValueOnce({ code: 'timeout', message: 'slow', retryable: true });
  await clickImport();
  await act(async () => findButton(document.querySelector('[data-exec-toast]')!, 'Import as rendered clip').click());
  native.importMotionFolder.mockResolvedValueOnce({ kind: 'project', slug: 'r', projectId: 'cp_r', title: 'R' });
  await act(async () => findButton(document.querySelector('[data-exec-toast]')!, 'Import as rendered clip').click());
  const [a, b] = native.importMotionFolder.mock.calls.map((call) => call[2].requestId);
  expect(a).toBe(b);
  expect(native.importMotionFolder.mock.calls[1]![2]).not.toHaveProperty('expectedSnapshotHash');
});
