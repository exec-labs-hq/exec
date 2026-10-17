import type { Page } from '@playwright/test';

interface AuthEventProbe {
  bootId: string;
  any: string[];
  scoped: string[];
}

type ProbeWindow = Window & {
  __execAuthProbe: AuthEventProbe;
  __TAURI_INTERNALS__: {
    transformCallback(callback: (event: { event: string }) => void): number;
    invoke(command: string, args: Record<string, unknown>): Promise<unknown>;
  };
};

/** Observe listener delivery without changing the application's auth handlers. */
export async function installAuthEventProbe(page: Page, label: string): Promise<AuthEventProbe> {
  await page.evaluate(async (windowLabel) => {
    const runtime = window as unknown as ProbeWindow;
    runtime.__execAuthProbe = { bootId: crypto.randomUUID(), any: [], scoped: [] };
    for (const event of ['auth:session-changed', 'auth:workspace-changed', 'auth:refresh-required']) {
      for (const scope of ['any', 'scoped'] as const) {
        const handler = runtime.__TAURI_INTERNALS__.transformCallback((delivered) => {
          runtime.__execAuthProbe[scope].push(delivered.event);
        });
        await runtime.__TAURI_INTERNALS__.invoke('plugin:event|listen', {
          event,
          target: scope === 'any' ? { kind: 'Any' } : { kind: 'Webview', label: windowLabel },
          handler,
        });
      }
    }
  }, label);
  return readAuthEventProbe(page);
}

export function readAuthEventProbe(page: Page): Promise<AuthEventProbe> {
  return page.evaluate(() => (window as unknown as ProbeWindow).__execAuthProbe);
}

export function countMainFrameNavigations(page: Page): () => number {
  let count = 0;
  page.on('request', (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) count += 1;
  });
  return () => count;
}
