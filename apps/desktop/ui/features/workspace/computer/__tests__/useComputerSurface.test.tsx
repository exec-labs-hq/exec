import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { onToastDispatchedForTest } from '../../../../components/toast.js';
import { useComputerSurface, type ComputerSurface } from '../runtime/useComputerSurface.js';

const mocks = vi.hoisted(() => ({
  action: null as null | ((payload: { type: 'click'; x: number; y: number }) => void),
  takeover: null as null | ((payload: { takenOver: boolean }) => void),
  resume: vi.fn(),
  take: vi.fn(),
}));
vi.mock('../../../../platform/tauri/computer.js', () => ({
  computerTakeOver: mocks.take,
  computerReturnToSandbox: mocks.resume,
  onComputerAction: (handler: typeof mocks.action) => {
    mocks.action = handler;
    return Promise.resolve(() => {});
  },
  onComputerTakenOver: (handler: typeof mocks.takeover) => {
    mocks.takeover = handler;
    return Promise.resolve(() => {});
  },
}));
let surface: ComputerSurface;
let root: Root;
function Harness() { surface = useComputerSurface(); return null; }
beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mocks.resume.mockReset().mockResolvedValue(undefined);
  mocks.take.mockReset().mockResolvedValue(undefined);
  root = createRoot(document.createElement('div'));
  await act(async () => root.render(<Harness />));
});
afterEach(async () => { await act(async () => root.unmount()); });

test('failed return keeps human control until native confirmation', async () => {
  await act(async () => surface.takeOver());
  mocks.resume.mockRejectedValueOnce(new Error('Window placement failed'));
  await act(async () => surface.returnToSandbox());
  expect(surface.takenOver).toBe(true);
  expect(surface.controlError).toBeTruthy();
});
test('late telemetry cannot revoke human takeover', async () => {
  await act(async () => {
    surface.takeOver();
    mocks.action?.({ type: 'click', x: 10, y: 20 });
  });
  expect(surface.takenOver).toBe(true);
  expect(surface.cursor.active).toBe(false);
});
test('native confirmation returns control to agent', async () => {
  await act(async () => surface.takeOver());
  await act(async () => mocks.takeover?.({ takenOver: false }));
  expect(surface.takenOver).toBe(false);
  await act(async () => mocks.action?.({ type: 'click', x: 10, y: 20 }));
  expect(surface.cursor.active).toBe(true);
});

test('failed takeover reverts takenOver, restores telemetry, and surfaces error toast', async () => {
  const toasts: string[] = [];
  const off = onToastDispatchedForTest((event) => toasts.push(event.body));
  mocks.take.mockRejectedValueOnce(new Error('Window could not be moved'));
  await act(async () => surface.takeOver());
  off();
  expect(surface.takenOver).toBe(false);
  expect(surface.controlError).toBe("Couldn't move the app to your screen. Try taking control again.");
  expect(toasts).toContain("Couldn't move the app to your screen. Try taking control again.");
  await act(async () => mocks.action?.({ type: 'click', x: 12, y: 18 }));
  expect(surface.cursor.active).toBe(true);
});
