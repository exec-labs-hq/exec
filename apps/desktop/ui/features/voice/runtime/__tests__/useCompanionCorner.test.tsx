import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { CompanionCorner } from '../../../../platform/tauri/companion.js';
import { useCompanionCorner } from '../useCompanionCorner.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const native = vi.hoisted(() => ({
  pull: vi.fn<() => Promise<CompanionCorner>>(),
  push: null as ((corner: CompanionCorner) => void) | null,
  stop: vi.fn(),
}));
vi.mock('../../../../platform/tauri/companion.js', () => ({
  companionCorner: native.pull,
  onCompanionCorner: async (handler: (corner: CompanionCorner) => void) => {
    native.push = handler;
    return native.stop;
  },
}));
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
function Probe(): React.JSX.Element { return <output>{useCompanionCorner() ?? 'waiting'}</output>; }
beforeEach(() => {
  vi.clearAllMocks();
  native.push = null;
  native.pull.mockResolvedValue('bottom-right');
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

test('a late first read cannot overwrite a newer native corner', async () => {
  let answer: (corner: CompanionCorner) => void = () => undefined;
  native.pull.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
  await act(async () => root.render(<Probe />));
  expect(host.textContent).toBe('waiting');
  await act(async () => native.push?.('top-left'));
  await act(async () => answer('bottom-right'));
  expect(host.textContent).toBe('top-left');
});

test('restores the native corner and follows subsequent moves without polling', async () => {
  native.pull.mockResolvedValue('bottom-left');
  await act(async () => root.render(<Probe />));
  expect(host.textContent).toBe('bottom-left');
  await act(async () => native.push?.('top-right'));
  expect(host.textContent).toBe('top-right');
  expect(native.pull).toHaveBeenCalledTimes(1);
});

test('a listener is removed when the companion view unmounts', async () => {
  await act(async () => root.render(<Probe />));
  await act(async () => root.render(null));
  expect(native.stop).toHaveBeenCalledTimes(1);
});

test('a failed initial corner read leaves a visible default rather than an invisible click target', async () => {
  native.pull.mockRejectedValueOnce(new Error('unavailable'));
  await act(async () => root.render(<Probe />));
  expect(host.textContent).toBe('bottom-right');
});
