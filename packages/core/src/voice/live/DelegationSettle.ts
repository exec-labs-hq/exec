/**
 * Hands a legacy delegation on once the person's last words are transcribed.
 *
 * Why: the delegation arrives while the last words are still being transcribed, so the request is
 * read after a short quiet, never later than a bound. The function-calling mode, which is how
 * Exec runs, does not use this: there the voice acts through tools and no request is built from words.
 */

import type { TranscriptLedger } from './ledger.js';
import type { Delegation } from './sessionTypes.js';

export interface SettleDeps {
  ledger: TranscriptLedger;
  settleMs: number;
  maxSettleMs: number;
  isLive(): boolean;
  /** Run `fn` after `ms`, unless the call ends first. */
  later(fn: () => void, ms: number): void;
  deliver(delegation: Delegation): void;
}

export function settleDelegation(deps: SettleDeps, id: string, offsetMs: number): void {
  const startedAt = Date.now();
  let lastHeard = deps.ledger.lastUserEndMs;
  const check = (): void => {
    if (!deps.isLive()) return;
    const heard = deps.ledger.lastUserEndMs;
    const caughtUp = heard >= offsetMs;
    const quiet = heard === lastHeard;
    lastHeard = heard;
    if ((caughtUp && quiet) || Date.now() - startedAt >= deps.maxSettleMs) {
      deps.deliver({ id, offsetMs, request: deps.ledger.takeUserRequest(), context: deps.ledger.recent() });
      return;
    }
    deps.later(check, deps.settleMs);
  };
  deps.later(check, deps.settleMs);
}
