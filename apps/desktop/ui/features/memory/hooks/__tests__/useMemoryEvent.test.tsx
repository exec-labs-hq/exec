import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { useMemoryEvent } from '../useMemoryEvent.js';

const mocks = vi.hoisted(() => ({ on: vi.fn() }));

vi.mock('../../../../platform/tauri/events.js', () => ({ on: mocks.on }));

let host: HTMLDivElement;
let root: Root;

function Probe(): null {
  useMemoryEvent('memory:stats', () => undefined);
  return null;
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.clearAllMocks();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('a memory listener that resolves after unmount is immediately cleaned up', async () => {
  const unlisten = vi.fn();
  let resolveSubscription: ((value: () => void) => void) | undefined;
  mocks.on.mockImplementationOnce(
    () => new Promise<() => void>((resolve) => { resolveSubscription = resolve; }),
  );

  await act(async () => root.render(<Probe />));
  await act(async () => root.unmount());
  await act(async () => {
    resolveSubscription!(unlisten);
    await Promise.resolve();
  });

  expect(mocks.on).toHaveBeenCalledWith('memory:stats', expect.any(Function));
  expect(unlisten).toHaveBeenCalledOnce();
});
