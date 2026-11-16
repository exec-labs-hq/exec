import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { CompanionDragFeedback } from '../../../../platform/tauri/companion.js';
import { useCompanionDrag } from '../useCompanionDrag.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const native = vi.hoisted(() => ({
  pull: vi.fn<() => Promise<CompanionDragFeedback>>(),
  push: null as ((feedback: CompanionDragFeedback) => void) | null,
  stop: vi.fn(),
}));
vi.mock('../../../../platform/tauri/companion.js', () => ({
  companionDragFeedback: native.pull,
  onCompanionDragFeedback: async (handler: (feedback: CompanionDragFeedback) => void) => {
    native.push = handler;
    return native.stop;
  },
}));
let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;
function Probe(): React.JSX.Element { return <output>{useCompanionDrag() ? 'dragging' : 'resting'}</output>; }
beforeEach(() => {
  vi.clearAllMocks();
  native.push = null;
  native.pull.mockResolvedValue({ revision: 0, dragging: false });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

test('a late idle query cannot clear a newer native drag', async () => {
  let answer: (feedback: CompanionDragFeedback) => void = () => undefined;
  native.pull.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
  await act(async () => root.render(<Probe />));
  await act(async () => native.push?.({ revision: 3, dragging: true }));
  await act(async () => answer({ revision: 0, dragging: false }));
  expect(host.textContent).toBe('dragging');
});

test('an old drag end cannot erase a new drag and its own end restores rest', async () => {
  await act(async () => root.render(<Probe />));
  await act(async () => native.push?.({ revision: 7, dragging: true }));
  await act(async () => native.push?.({ revision: 4, dragging: false }));
  expect(host.textContent).toBe('dragging');
  await act(async () => native.push?.({ revision: 8, dragging: false }));
  expect(host.textContent).toBe('resting');
  expect(native.pull).toHaveBeenCalledTimes(1);
});

test('the initial native snapshot restores an in-progress drag', async () => {
  native.pull.mockResolvedValue({ revision: 3, dragging: true });
  await act(async () => root.render(<Probe />));
  expect(host.textContent).toBe('dragging');
});

test('unmount removes the native listener', async () => {
  await act(async () => root.render(<Probe />));
  await act(async () => root.render(null));
  expect(native.stop).toHaveBeenCalledTimes(1);
});
