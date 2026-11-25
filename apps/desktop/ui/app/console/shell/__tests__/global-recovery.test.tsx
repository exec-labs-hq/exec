import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ExecRecovery } from '../ExecRecovery.js';
import { ConsoleFallback } from '../ConsoleFallback.js';

const native = vi.hoisted(() => ({ restartExec: vi.fn().mockResolvedValue(undefined), quitExec: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../../../../platform/tauri/app.js', () => native);
vi.mock('../pane-fault-log.js', () => ({ logPaneFault: vi.fn() }));
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.clearAllMocks(); });
const button = (label: string) => [...document.body.querySelectorAll('button')].find(item => item.textContent === label);

test('exhausted recovery restarts or quits through the supplied controlled actions', async () => {
  const restart = vi.fn(); const quit = vi.fn();
  await act(async () => root.render(<ExecRecovery state="unavailable" message="Exec could not reconnect."
    onRestart={restart} onQuit={quit} />));
  expect(host.innerHTML).toBe('');
  expect(document.body.textContent).toContain('Exec needs to restart.');
  expect(button('Try again')).toBeUndefined();
  expect(button('Retry')).toBeUndefined();
  await act(async () => button('Restart Exec')!.click());
  await act(async () => button('Quit Exec')!.click());
  expect(restart).toHaveBeenCalledOnce(); expect(quit).toHaveBeenCalledOnce();
  expect(document.body.querySelector('button[title="Dismiss notification"]')).toBeNull();
});

test('bounded reconnection does not admit duplicate restart actions', async () => {
  await act(async () => root.render(<ExecRecovery state="recovering" message="Exec is reconnecting."
    onRestart={vi.fn()} onQuit={vi.fn()} />));
  expect(button('Restart Exec')).toBeUndefined();
  expect(document.body.textContent).toContain('Exec is reconnecting.');
});

test('incompatible versions explain the update path without offering a restart that cannot fix it', async () => {
  const restart = vi.fn(); const quit = vi.fn();
  await act(async () => root.render(<ExecRecovery state="incompatible" message="Version details"
    onRestart={restart} onQuit={quit} />));
  expect(document.body.textContent).toContain('Install the latest version of Exec');
  expect(button('Restart Exec')).toBeUndefined();
  await act(async () => button('Quit Exec')!.click());
  expect(quit).toHaveBeenCalledOnce(); expect(restart).not.toHaveBeenCalled();
});

test('a render fault keeps diagnostics out of user copy and uses native lifecycle', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  function Broken(): never { throw new Error('internal secret-like diagnostic detail'); }
  try {
    await act(async () => root.render(<ConsoleFallback><Broken /></ConsoleFallback>));
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(document.body.textContent).not.toContain('internal secret-like diagnostic detail');
    expect(document.body.textContent).not.toContain('Nothing was lost');
    expect(host.querySelector('pre')).toBeNull();
    await act(async () => button('Restart Exec')!.click());
    await act(async () => button('Quit Exec')!.click());
    expect(native.restartExec).toHaveBeenCalledOnce(); expect(native.quitExec).toHaveBeenCalledOnce();
  } finally { errors.mockRestore(); }
});
