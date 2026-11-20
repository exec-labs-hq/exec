// A canvas that cannot open must always leave the person a way out (closing its tab).
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { CanvasViewStatus } from '../components/CanvasViewStatus.js';
import type { CanvasPaneState, StudioProjectView } from '../model/project-view.js';

let root: Root;
let container: HTMLDivElement;
const retry = vi.fn();
const close = vi.fn();

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  retry.mockClear();
  close.mockClear();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

async function render(state: CanvasPaneState, failure = false, opening = false) {
  const view: StudioProjectView = {
    state, project: null, editor: null, clientId: 'client', canEdit: false,
    saveError: null, diskConflict: null,
    history: { revision: 0, canUndo: false, canRedo: false, undoLabel: null, redoLabel: null },
    retry: async () => {}, resolveConflict: async () => {},
  };
  await act(async () => root.render(<CanvasViewStatus
    view={view} opening={opening} failure={failure}
    retry={retry} onClose={close} />));
}
const buttons = () => [...container.querySelectorAll('button')].map((button) => button.textContent);

test.each([['loading', false], ['ready', true]] as const)(
  'opening Canvas shows one named spinner and no visible text (%s)',
  async (state, opening) => {
    await render(state, false, opening);
    expect(container.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(container.querySelector('[role="status"]')?.getAttribute('aria-label')).toBe('Loading canvas');
    expect(container.textContent).toBe('');
  },
);

test('a canvas that failed to open offers both another try and closing it', async () => {
  await render('failed');
  expect(container.textContent).toContain("This canvas couldn't open.");
  expect(buttons()).toEqual(['Try again', 'Close canvas']);
  await act(async () => [...container.querySelectorAll('button')][1]?.click());
  expect(close).toHaveBeenCalledOnce();
  expect(retry).not.toHaveBeenCalled();
});

test('a canvas that is gone says so and offers only closing it, never a retry that cannot succeed', async () => {
  await render('missing');
  expect(container.textContent).toContain('This canvas is no longer here.');
  expect(container.textContent).not.toContain("couldn't open");
  expect(buttons()).toEqual(['Close canvas']);
  await act(async () => container.querySelector('button')?.click());
  expect(close).toHaveBeenCalledOnce();
  expect(retry).not.toHaveBeenCalled();
});

test('an authoritative missing canvas outranks the local failure set when its retry rejects', async () => {
  await render('missing', true);
  expect(container.textContent).toContain('This canvas is no longer here.');
  expect(buttons()).toEqual(['Close canvas']);
});
