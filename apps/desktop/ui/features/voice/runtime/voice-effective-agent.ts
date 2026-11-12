import type { AgentChoice } from '../model/destination.js';

/**
 * The agent and model the call pill shows as doing the work right now.
 *
 * Why: the pill resolves that agent from the pick, the open chat, the project's saved agent and the
 * last one used, which needs state only it has. A spoken "set effort to max" must act on exactly
 * that agent and model, so the pill publishes it here and the voice tools read it. One call exists
 * at a time, so one value is enough.
 */
export interface EffectiveAgent { agent: AgentChoice | null; fixed: boolean }

let current: EffectiveAgent = { agent: null, fixed: false };

export function publishEffectiveAgent(next: EffectiveAgent): void {
  current = next;
}

export const readEffectiveAgent = (): EffectiveAgent => current;
