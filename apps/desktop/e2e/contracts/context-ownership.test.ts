import { EventEmitter } from 'node:events';
import type { BrowserContext, Page } from '@playwright/test';
import { expect, it, vi } from 'vitest';
import { ContextHosts } from '../fixtures/context-hosts.js';
import { PlaywrightTauriHost } from '../host/tauri-host.js';

function context(page?: EventEmitter): BrowserContext {
  return Object.assign(new EventEmitter(), {
    addInitScript: async () => {}, exposeBinding: async () => {},
    route: async () => {}, routeWebSocket: async () => {},
    pages: () => page ? [Object.assign(page, { url: () => 'about:blank', isClosed: () => false }) as unknown as Page] : [],
  }) as unknown as BrowserContext;
}

it('disposes every internally created host once while leaving caller-owned hosts to the caller', async () => {
  const registry = new ContextHosts('http://127.0.0.1:4173');
  const primary = await registry.attach(context());
  const secondary = await registry.attach(context());
  await registry.attach(context(), primary);
  const external = new PlaywrightTauriHost();
  await registry.attach(context(), external);
  const primaryDispose = vi.spyOn(primary, 'dispose');
  const secondaryDispose = vi.spyOn(secondary, 'dispose');
  const externalDispose = vi.spyOn(external, 'dispose');
  try {
    expect(await registry.dispose()).toEqual([]);
    expect(await registry.dispose()).toEqual([]);
    expect(primaryDispose).toHaveBeenCalledOnce();
    expect(secondaryDispose).toHaveBeenCalledOnce();
    expect(externalDispose).not.toHaveBeenCalled();
  } finally { await external.dispose(); }
});

it('records faults from secondary caller-owned contexts in the same teardown collector', async () => {
  const registry = new ContextHosts('http://127.0.0.1:4173');
  const host = await registry.attach(context());
  const page = new EventEmitter();
  await registry.attach(context(page), host);
  page.emit('pageerror', new Error('secondary auth fault'));
  page.emit('console', { text: () => '[pane-fault] canvas fault' });
  expect(registry.errors).toEqual(['secondary auth fault', '[pane-fault] canvas fault']);
  expect(await registry.dispose()).toEqual([]);
});

it('keeps nested teardown failures visible when the browser reporter serializes them', async () => {
  const registry = new ContextHosts('http://127.0.0.1:4173');
  const host = await registry.attach(context());
  const failure = vi.spyOn(host, 'dispose').mockRejectedValue(new AggregateError([new Error('owned task cause')], 'cleanup failed'));
  try {
    const errors = await registry.dispose();
    expect(JSON.stringify(errors)).toContain('owned task cause');
    expect(JSON.stringify(errors)).toContain('cleanup failed');
  } finally { failure.mockRestore(); await host.dispose(); }
});
