import { createHostRecovery } from "./host-recovery.js";
import { subscribeHostState } from "./project-subscriptions.js";
import { hostStateHandler } from "./session-events.js";

interface Ports {
  isLive: () => boolean;
  canRecover: () => boolean;
  pendingOpen: () => Promise<void> | null;
  recover: () => Promise<void>;
  reconnecting: () => void;
  failed: () => void;
}

/** Owns the session's one host-state listener and its ready coordinator. */
export function createSessionHost(ports: Ports) {
  const recovery = createHostRecovery(ports);
  let subscription: ReturnType<typeof subscribeHostState> | null = null;
  return {
    /**
     * Registered once for the whole live lifetime; a bound listener is reused. A registration that
     * definitively failed is retired and dropped, so the next open installs exactly one fresh listener
     * (a late resolution of the failed one unsubscribes itself).
     */
    ensure(): Promise<void> {
      if (!subscription) {
        const created = subscribeHostState({
          isLive: ports.isLive,
          onHost: hostStateHandler({
            reconnecting: () => { recovery.lost(); ports.reconnecting(); },
            failed: () => { recovery.lost(); ports.failed(); },
            ready: recovery.ready,
          }),
        });
        subscription = created;
        created.ready.catch(() => {
          created.retire();
          if (subscription === created) subscription = null;
        });
      }
      return subscription.ready;
    },
    /** Cleanup and retirement: drop the listener and fence any queued recovery. */
    retire(): void {
      subscription?.retire();
      recovery.fence();
    },
  };
}
