import { test as base, expect, type BrowserContext } from '@playwright/test';
import { ContextHosts } from './context-hosts.js';
export { wireContextToTauriHost } from './context-wiring.js';
import type { PlaywrightTauriHost } from '../host/tauri-host.js';

export interface ExecE2eFixtures {
  tauriHost: PlaywrightTauriHost;
  attachContext: (context: BrowserContext, host?: PlaywrightTauriHost) => Promise<PlaywrightTauriHost>;
}

export const test = base.extend<ExecE2eFixtures & { hostRegistry: ContextHosts }>({
  hostRegistry: [async ({ baseURL, context }, use) => {
    // This dependency keeps the browser context alive until owned hosts finish draining.
    void context;
    if (!baseURL) throw new Error('E2E baseURL must be configured');
    const registry = new ContextHosts(baseURL);
    try { await use(registry); }
    finally {
      const disposalErrors = await registry.dispose();
      expect({ disposalErrors, uncaughtErrors: registry.errors, unexpectedRequests: registry.unexpectedRequests },
        'Every attached context must finish without resource, page or network faults').toEqual({
        disposalErrors: [], uncaughtErrors: [], unexpectedRequests: [],
      });
    }
  }, { auto: true }],
  attachContext: async ({ hostRegistry }, use) => {
    await use((context, customHost) => hostRegistry.attach(context, customHost));
  },
  tauriHost: [async ({ context, hostRegistry }, use) => {
    await use(await hostRegistry.attach(context));
  }, { auto: true }],
});

export { expect };
