import type { OpenCodeConnection } from './opencode.js';

/** User-safe transport error. It never contains a local port, URL, or password. */
export class OpenCodeTransportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OpenCodeTransportError';
  }
}

/** Internal ownership only; no connection or failed vendor detail is serializable. */
export class OpenCodeStartupCleanupError extends OpenCodeTransportError {
  readonly cleanupConnection!: OpenCodeConnection;
  readonly cleanupAttempt!: Promise<void>;

  constructor(message: string, cleanupConnection: OpenCodeConnection, cleanupAttempt: Promise<void>) {
    super(message);
    Object.defineProperties(this, {
      cleanupConnection: { value: cleanupConnection, enumerable: false },
      cleanupAttempt: { value: cleanupAttempt, enumerable: false },
    });
  }
}
