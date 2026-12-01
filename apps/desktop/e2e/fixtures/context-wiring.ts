import type { BrowserContext, Page } from '@playwright/test';
import type { PlaywrightTauriHost } from '../host/tauri-host.js';
import { HostContractFault } from '../host/contract-fault.js';
import { createTauriInitScript } from './init-script.js';
import { windowLabelForURL } from './window-label.js';
import { installNetworkPolicy, type ContextPolicy } from './network-policy.js';

export async function wireContextToTauriHost(
  context: BrowserContext,
  host: PlaywrightTauriHost,
  uncaughtErrors: string[],
  policy: ContextPolicy = { baseURL: `http://127.0.0.1:${process.env.EXEC_E2E_PORT || 4173}`, unexpectedRequests: [] },
): Promise<void> {
  await context.addInitScript({
    content: createTauriInitScript({
      onboardingUserId: host.state.onboardingCompleted
        ? (host.state.ossMode ? 'user_osslocal' : host.state.fapi.userId)
        : null,
    }),
  });

  await context.exposeBinding(
    '__exec_e2e_bridge_invoke',
    async ({ page }, webviewLabel: string, command: string, args: Record<string, unknown>) => {
      host.attachPage(String(webviewLabel || 'console'), page);
      try {
        const value = await host.invoke(String(webviewLabel || 'console'), String(command), args ?? {});
        return { ok: true, value };
      } catch (error) {
        if (error instanceof HostContractFault) uncaughtErrors.push(error.message);
        const wireError = error instanceof Error ? { ...error, message: error.message } : error;
        return { ok: false, error: wireError };
      }
    },
  );

  const attachPageListeners = (page: Page) => {
    page.on('pageerror', (err) => {
      uncaughtErrors.push(err.message || String(err));
    });
    page.on('console', (msg) => {
      const text = msg.text();
      if (text.includes('[console-fault]') || text.includes('[pane-fault]')) {
        uncaughtErrors.push(text);
      }
    });
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) {
        host.attachPage(windowLabelForURL(frame.url()), page);
      }
    });
  };

  for (const existingPage of context.pages()) {
    attachPageListeners(existingPage);
    host.attachPage(windowLabelForURL(existingPage.url()), existingPage);
  }
  context.on('page', (newPage) => {
    attachPageListeners(newPage);
    host.attachPage(windowLabelForURL(newPage.url()), newPage);
  });

  await installNetworkPolicy(context, host, policy);
}
