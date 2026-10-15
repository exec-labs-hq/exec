import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { CanvasViewStatus } from '../components/CanvasViewStatus.js';
import type { CanvasPaneState, StudioProjectView } from '../model/project-view.js';
import { CLOSING_COPY, SAVING_COPY } from '../runtime/workspace-draft.js';

let root: Root;
let container: HTMLDivElement;
const retry = vi.fn();

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  retry.mockClear();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

async function render(state: CanvasPaneState, refusal?: string, failure = false) {
  const view: StudioProjectView = {
    state, project: null, editor: null, clientId: 'client', canEdit: false,
    saveError: null, diskConflict: null,
    history: { revision: 0, canUndo: false, canRedo: false, undoLabel: null, redoLabel: null },
    retry: async () => {}, resolveConflict: async () => {},
  };
  await act(async () => root.render(<CanvasViewStatus
    view={view} title="Untitled canvas" opening={false} failure={failure}
    retry={retry} refusal={refusal} />));
}

test.each(['failed', 'missing'] as const)('the sealed Save fence renders loading instead of opening failure (%s)', async state => {
  await render(state, SAVING_COPY);
  expect(container.textContent).not.toContain("This canvas couldn't open.");
  expect(container.querySelector('button')).toBeNull();
  expect(container.querySelector('[role="status"]')?.getAttribute('aria-label')).toBe(SAVING_COPY);
  expect(container.textContent).toContain(SAVING_COPY);
  expect(retry).not.toHaveBeenCalled();
});

test('ignoring a draft shows Closing, without a Saving label or recovery actions', async () => {
  await render('failed', CLOSING_COPY);
  expect(container.querySelector('[role="status"]')?.getAttribute('aria-label')).toBe(CLOSING_COPY);
  expect(container.textContent).not.toContain('Saving');
  expect(container.querySelector('button')).toBeNull();
});

test('a genuine opening failure retains its recovery copy and working retry', async () => {
  await render('failed');
  expect(container.textContent).toContain("This canvas couldn't open.");
  expect(container.textContent).toContain('Try opening it again.');
  const button = container.querySelector('button');
  expect(button?.textContent).toBe('Try again');
  await act(async () => button?.click());
  expect(retry).toHaveBeenCalledOnce();
});

test('a different refusal and explicit rendering failure keep the recovery action', async () => {
  const refusal = 'Saving failed. Try saving this canvas again.';
  await render('ready', refusal, true);
  expect(container.textContent).toContain("This canvas couldn't open.");
  expect(container.textContent).toContain(refusal);
  expect(container.querySelector('button')?.textContent).toBe('Try again');
  expect(container.querySelector('[role="status"]')).toBeNull();
});
