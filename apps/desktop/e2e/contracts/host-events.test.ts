import { EventEmitter } from 'node:events';
import { runInNewContext } from 'node:vm';
import type { Page } from '@playwright/test';
import { describe, expect, it } from 'vitest';
import { PlaywrightTauriHost } from '../host/tauri-host.js';
import { createTauriInitScript } from '../fixtures/init-script.js';

class FakePage extends EventEmitter {
  deliveries: unknown[] = [];
  isClosed() { return false; }
  async evaluate(_fn: unknown, args: unknown) { this.deliveries.push(args); }
  asPage() { return this as unknown as Page; }
}

describe('Tauri page and event ownership', () => {
  it('keeps one membership and close listener when the page changes labels', async () => {
    const host = new PlaywrightTauriHost();
    const page = new FakePage();
    try {
      host.attachPage('console', page.asPage());
      for (let i = 0; i < 20; i++) host.attachPage('auth', page.asPage());
      expect(page.listenerCount('close')).toBe(1);
      await host.emit('auth:refresh-required', {});
      expect(page.deliveries).toHaveLength(1);
      page.emit('close');
      await host.emit('auth:refresh-required', {});
      expect(page.deliveries).toHaveLength(1);
    } finally { await host.dispose(); }
  });

  it('delivers a targeted envelope to every page for listener-level filtering', async () => {
    const host = new PlaywrightTauriHost();
    const consolePage = new FakePage();
    const authPage = new FakePage();
    try {
      host.attachPage('console', consolePage.asPage());
      host.attachPage('auth', authPage.asPage());
      await host.emitTo('auth', 'auth:refresh-required', {});
      expect(consolePage.deliveries).toHaveLength(1);
      expect(authPage.deliveries).toHaveLength(1);
    } finally { await host.dispose(); }
  });

  it('runs Any listeners across windows and matches scoped listeners to the emission', async () => {
    const window: Record<string, any> = {
      location: { search: '', pathname: '/console.html', origin: 'http://127.0.0.1:4173' },
      fetch: async () => null,
      __exec_e2e_bridge_invoke: async () => ({ ok: true, value: null }),
    };
    runInNewContext(createTauriInitScript(), { window, URLSearchParams });
    const calls: string[] = [];
    const internals = window.__TAURI_INTERNALS__;
    for (const [name, target] of [
      ['any', { kind: 'Any' }],
      ['console', { kind: 'WebviewWindow', label: 'console' }],
      ['auth', { kind: 'Window', label: 'auth' }],
    ] as const) {
      await internals.invoke('plugin:event|listen', {
        event: 'auth:refresh-required', target,
        handler: internals.transformCallback(() => calls.push(name)),
      });
    }
    window.__exec_e2e_deliver_event('auth:refresh-required', {}, 'auth');
    expect(calls).toEqual(['any', 'auth']);
    calls.length = 0;
    window.__exec_e2e_deliver_event('auth:refresh-required', {}, null);
    expect(calls).toEqual(['any', 'console', 'auth']);
  });
});
