export type ReadinessState = "waiting" | "registering" | "bound" | "failed";

/**
 * The owner's one readiness slot: a pending promise that exists before mount, so a child effect
 * (which runs before its provider's effect) can wait for the exact retirement-listener
 * registration. Success and failure settle it once; failure is observed so it never surfaces as
 * an unhandled rejection. No timer and no retry: replacing a failed slot is the owner's explicit call.
 */
export interface ReadinessSlot {
  readonly promise: Promise<void>;
  state: ReadinessState;
  resolve: () => void;
  reject: (reason: unknown) => void;
}

export function createReadinessSlot(): ReadinessSlot {
  let settle!: () => void;
  let fail!: (reason: unknown) => void;
  const promise = new Promise<void>((resolve, reject) => {
    settle = resolve;
    fail = reject;
  });
  promise.catch(() => undefined); // handled observer for a failed registration
  const slot: ReadinessSlot = {
    promise,
    state: "waiting",
    resolve() {
      slot.state = "bound";
      settle();
    },
    reject(reason) {
      slot.state = "failed";
      fail(reason);
    },
  };
  return slot;
}
