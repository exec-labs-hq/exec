import type { BrowserContext } from '@playwright/test';
import type { PlaywrightTauriHost } from '../host/tauri-host.js';
import { serveStudioMedia } from './media-route.js';

export interface ContextPolicy {
  baseURL: string;
  unexpectedRequests: string[];
}

export async function installNetworkPolicy(
  context: BrowserContext, host: PlaywrightTauriHost, policy: ContextPolicy,
): Promise<void> {
  const origin = new URL(policy.baseURL).origin;
  await context.route('**/*', async (route) => {
    const raw = route.request().url();
    const url = new URL(raw);
    // Recognize media only on the configured origin or its native custom scheme.
    if (url.protocol === 'exec-studio:' && url.host) {
      await serveStudioMedia(route, host, url.host + url.pathname);
    } else if (url.origin === origin && url.pathname.startsWith('/__exec_studio_media__/')) {
      await serveStudioMedia(route, host, url.pathname.slice('/__exec_studio_media__/'.length));
    } else if (url.origin === origin || ['data:', 'blob:', 'about:'].includes(url.protocol)) {
      await route.continue();
    } else {
      policy.unexpectedRequests.push(raw);
      await route.abort('blockedbyclient');
    }
  });
  // The bundled UI needs no network sockets. Block every socket before connecting.
  await context.routeWebSocket('**/*', async (socket) => {
    policy.unexpectedRequests.push(socket.url());
    await socket.close({ code: 1008, reason: 'Unexpected E2E network request' });
  });
}
