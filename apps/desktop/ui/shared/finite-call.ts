/**
 * Client-side deadline and error normalization for finite host commands.
 *
 * Why this is separate from `ipc.ts`: `ipc.ts` is the Tauri seam and cannot be
 * imported outside a webview, while this policy is pure logic that must be
 * unit-tested. Dependencies are injected, so tests drive it with fake hosts and
 * fake clocks instead of a running app.
 *
 * How it fits: `ipc.ts` binds these helpers to the real `invoke` plus the
 * service-health publisher, and every finite command wrapper calls through it.
 */
import type { ServiceError } from './operations.js';

/**
 * Client-side deadline for a finite Tauri command.
 *
 * Every finite command is already bounded in the host (filesystem and Git reads
 * 30 s, SQLite 10 s), so this is deliberately a *secondary* net, sized above the
 * largest backend policy. It exists for the one failure the backend cannot
 * report itself: the IPC round trip never completing (wedged host thread,
 * serialization fault, lost response). Without it the caller's loading state
 * would hang forever, which is the original folder-picker defect class.
 */
export const FINITE_COMMAND_TIMEOUT_MS = 45_000;

export const HOST_UNRESPONSIVE_CODE = 'host_unresponsive';

/**
 * The terminal error a finite call reports when the host never answers.
 *
 * The copy deliberately does NOT claim the work was cancelled or rolled back:
 * the backend owns mutation lifecycles and may still be completing the request.
 * Claiming cancellation here is the exact frontend-watchdog lie the reliability
 * contract forbids.
 */
export const hostUnresponsiveError = (): ServiceError => ({
  code: HOST_UNRESPONSIVE_CODE,
  message: 'Exec stopped responding to this request. Reopen or retry to resync.',
  retryable: true,
  suggestedAction: { kind: 'retry', label: 'Try again' },
});

/** True when a value already satisfies the shared ServiceError contract. */
export const isServiceError = (value: unknown): value is ServiceError =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as ServiceError).code === 'string' &&
  typeof (value as ServiceError).message === 'string' &&
  typeof (value as ServiceError).retryable === 'boolean';

/**
 * Normalize any rejection into the ServiceError contract.
 *
 * Hosts that already return a reviewed `ServiceError` pass through untouched, so
 * this never replaces safe backend copy with generic text.
 */
export const normalizeCommandError = (reason: unknown): ServiceError => {
  if (isServiceError(reason)) return reason;
  const message = reason instanceof Error ? reason.message : String(reason ?? '');
  return {
    code: 'internal',
    message: message || 'The request could not be completed.',
    retryable: false,
  };
};

export interface FiniteCallHost {
  invoke: <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
  /** Reports that the host missed its deadline, for health/recovery surfaces. */
  onUnresponsive: (command: string) => void;
  timeoutMs?: number;
}

/**
 * Invoke a finite host command under a bounded deadline with normalized errors.
 *
 * Interactive commands (native pickers, permission prompts, OAuth) must NOT use
 * this: they legitimately wait on a human and have no wall-clock deadline.
 *
 * Resolves or rejects exactly once; a late host reply after the deadline is
 * discarded rather than resurfacing as a second settlement.
 */
export function callFinite<T>(
  host: FiniteCallHost,
  command: string,
  args?: Record<string, unknown>,
): Promise<T> {
  const timeoutMs = host.timeoutMs ?? FINITE_COMMAND_TIMEOUT_MS;
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const watchdog = setTimeout(() => {
      if (settled) return;
      settled = true;
      host.onUnresponsive(command);
      reject(hostUnresponsiveError());
    }, timeoutMs);
    host.invoke<T>(command, args).then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(watchdog);
        resolve(value);
      },
      (reason: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(watchdog);
        reject(normalizeCommandError(reason));
      },
    );
  });
}
