import type { BrowserContext } from '@playwright/test';
import { PlaywrightTauriHost } from '../host/tauri-host.js';
import { wireContextToTauriHost } from './context-wiring.js';

function failureDetails(reason: unknown): unknown {
  if (reason instanceof AggregateError) {
    return { message: reason.message, errors: reason.errors.map(failureDetails) };
  }
  return reason instanceof Error ? { name: reason.name, message: reason.message, stack: reason.stack } : reason;
}

/** One fixture owner collects faults from every context and disposes only the hosts it creates. */
export class ContextHosts {
  readonly errors: string[] = [];
  readonly unexpectedRequests: string[] = [];
  private readonly owned = new Set<PlaywrightTauriHost>();

  constructor(private readonly baseURL: string) {}

  async attach(context: BrowserContext, customHost?: PlaywrightTauriHost): Promise<PlaywrightTauriHost> {
    const host = customHost ?? new PlaywrightTauriHost();
    if (!customHost) this.owned.add(host);
    await wireContextToTauriHost(context, host, this.errors, {
      baseURL: this.baseURL, unexpectedRequests: this.unexpectedRequests,
    });
    return host;
  }

  async dispose(): Promise<unknown[]> {
    const hosts = [...this.owned];
    this.owned.clear();
    const results = await Promise.allSettled(hosts.map((host) => host.dispose()));
    return results.flatMap((result) => result.status === 'rejected' ? [failureDetails(result.reason)] : []);
  }
}
