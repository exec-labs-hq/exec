/**
 * ProviderRegistry — holds brain providers by id. Only Anthropic is registered
 * today; more slot in here with no change elsewhere (impl guide §3).
 */

import type { Provider } from '../../providers/Provider.js';

export class ProviderRegistry {
  private byId = new Map<string, Provider>();

  register(p: Provider): void {
    this.byId.set(p.id, p);
  }

  get(id: string): Provider {
    const p = this.byId.get(id);
    if (!p) throw new Error(`no provider registered: ${id}`);
    return p;
  }

  has(id: string): boolean {
    return this.byId.has(id);
  }

  ids(): string[] {
    return [...this.byId.keys()];
  }
}
