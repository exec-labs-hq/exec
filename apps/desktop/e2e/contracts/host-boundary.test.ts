import { EventEmitter } from 'node:events';
import type { BrowserContext } from '@playwright/test';
import { expect, it, vi } from 'vitest';
import { ContextHosts } from '../fixtures/context-hosts.js';

it('serves the window scale factor while still refusing unknown plugin commands', async () => {
  const { PlaywrightTauriHost } = await import('../host/tauri-host.js');
  const host = new PlaywrightTauriHost();
  try {
    await expect(host.invoke('console', 'plugin:window|scale_factor', { label: 'console' })).resolves.toBe(1);
    await expect(host.invoke('console', 'plugin:window|unknown')).rejects.toThrow('Unknown IPC command');
  } finally { await host.dispose(); }
});

it('records contract violations even when the renderer handles the IPC rejection', async () => {
  let invoke!: (...args: unknown[]) => Promise<{ ok: boolean }>;
  const context = Object.assign(new EventEmitter(), {
    addInitScript: async () => {},
    exposeBinding: async (_name: string, callback: typeof invoke) => { invoke = callback; },
    route: async () => {}, routeWebSocket: async () => {}, pages: () => [],
  }) as unknown as BrowserContext;
  const registry = new ContextHosts('http://127.0.0.1:4173');
  const host = await registry.attach(context);
  const page = Object.assign(new EventEmitter(), { isClosed: () => false });
  host.overrideCommand('memory_overview', () => ({ version: 'incompatible' }));
  try {
    expect(await invoke({ page }, 'console', 'memory_overview', {})).toMatchObject({ ok: false });
    expect(await invoke({ page }, 'console', 'unknown_command', {})).toMatchObject({ ok: false });
    expect(registry.errors).toHaveLength(2);
    expect(registry.errors[0]).toContain('memory_overview');
    expect(registry.errors[1]).toContain('unknown_command');
  } finally { await registry.dispose(); }
});

it('cancels a held command during teardown without running its handler', async () => {
  const { PlaywrightTauriHost } = await import('../host/tauri-host.js');
  const host = new PlaywrightTauriHost();
  let called = false;
  host.overrideCommand('memory_overview', () => { called = true; return {}; });
  const hold = host.holdCommand('memory_overview');
  const result = host.invoke('console', 'memory_overview').catch(() => null);
  await hold.waitForCall;
  await host.dispose();
  await result;
  expect(called).toBe(false);
  expect(await hold.waitForSettlement).toMatchObject({ ok: false });
});

it('retains both task and child failures when teardown encounters both', async () => {
  const { PlaywrightTauriHost } = await import('../host/tauri-host.js');
  const host = new PlaywrightTauriHost();
  let started!: () => void;
  const active = new Promise<void>((resolve) => { started = resolve; });
  host.scheduleTask(0, async () => { started(); throw new Error('generation failed'); });
  await active;
  const child = vi.spyOn(host.studio, 'dispose').mockRejectedValue(new Error('child cleanup failed'));
  try {
    const error = await host.dispose().catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).errors).toHaveLength(2);
    expect((error as AggregateError).errors[0]).toMatchObject({ message: 'Test-host background work failed' });
    expect((error as AggregateError).errors[1]).toMatchObject({ message: 'child cleanup failed' });
  } finally { child.mockRestore(); }
});

it('cancels an in-flight owned command at teardown while still draining its task', async () => {
  const { PlaywrightTauriHost } = await import('../host/tauri-host.js');
  const host = new PlaywrightTauriHost();
  let started!: () => void;
  let release!: () => void;
  const active = new Promise<void>((resolve) => { started = resolve; });
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  host.scheduleTask(0, async () => {
    started();
    await waiting;
    await host.invoke('console', 'memory_overview');
  });
  await active;
  const disposal = host.dispose();
  release();
  await expect(disposal).resolves.toBeUndefined();
});

it('keeps diagnostics export Console-only and reports concurrent work as busy', async () => {
  const { PlaywrightTauriHost } = await import('../host/tauri-host.js');
  const host = new PlaywrightTauriHost();
  try {
    await expect(host.invoke('auth', 'diagnostics_export')).rejects.toMatchObject({ code: 'forbidden' });
    await expect(host.invoke('browser-child', 'diagnostics_export')).rejects.toMatchObject({ code: 'forbidden' });
    const [first, duplicate] = await Promise.allSettled([
      host.invoke('console', 'diagnostics_export'),
      host.invoke('console', 'diagnostics_export'),
    ]);
    expect(first).toMatchObject({
      status: 'fulfilled',
      value: { fileName: expect.stringMatching(/\.zip$/), issueUrl: expect.stringContaining('title=Bug+report') },
    });
    expect(duplicate).toMatchObject({ status: 'rejected', reason: { code: 'busy', retryable: true } });
  } finally { await host.dispose(); }
});
