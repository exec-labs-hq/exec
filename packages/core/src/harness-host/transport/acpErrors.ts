/** Errors raised by the shared ACP transport. */

/** A user-safe error raised by the shared ACP transport. */
export class AcpTransportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AcpTransportError';
  }
}

/**
 * Canvas startup failed while its exact child exit is still unconfirmed. Carries the
 * physical close function and the already-attempted close for the owning adapter.
 * Both fields are non-enumerable, so they never serialize or reach logs.
 */
export class AcpStartupCleanupError extends AcpTransportError {
  readonly cleanupClose!: () => Promise<void>;
  readonly cleanupAttempt!: Promise<void>;

  constructor(message: string, cleanupClose: () => Promise<void>, cleanupAttempt: Promise<void>) {
    super(message);
    this.name = 'AcpStartupCleanupError';
    Object.defineProperties(this, {
      cleanupClose: { value: cleanupClose, enumerable: false },
      cleanupAttempt: { value: cleanupAttempt, enumerable: false },
    });
  }
}
