/**
 * Canvas-only closure ownership for ACP packs (contract 12.7, s12-acp-closure-ports.md).
 *
 * A Canvas conversation owns one physical child. The owner stays reachable until a
 * physical close succeeds: only success clears its fields, so a manual retry reaches
 * the same connection (or the retained startup close function).
 */

import { AdapterError } from '../../adapter.js';
import type { ExecMcpServer } from '../../mcp/execMcpServer.js';

/** The existing trusted Canvas predicate. */
export function isCanvasSession(session: { readonly execMcp: ExecMcpServer | null | undefined }): boolean {
  return session.execMcp?.canvasOnly === true;
}

export interface RetainedAcpOwner {
  connection: { readonly client: { close(): void }; beforeClose?: () => Promise<void>; close(): Promise<void> } | null;
  /** Set only when startup lost its client but still owns an unconfirmed physical child. */
  retainedClose?: () => Promise<void>;
}

/** Physical ownership ended, but the caller must still report the privacy failure. */
export class AcpHistoryCleanupError extends AdapterError {
  constructor(vendor: string) {
    super('native_protocol_error', `Exec could not remove this private ${vendor} session.`, false);
  }
}
const pendingHistoryFailures = new WeakMap<RetainedAcpOwner, AcpHistoryCleanupError>();

/** Background EOF cleanup cannot acknowledge a privacy failure on the caller's behalf. */
export function takeAcpHistoryCleanupError(owner: RetainedAcpOwner): AcpHistoryCleanupError | undefined {
  const error = pendingHistoryFailures.get(owner);
  pendingHistoryFailures.delete(owner);
  return error;
}

/**
 * Close the client, then await the physical close. Owner fields are cleared only after
 * success. Failure keeps the owner and throws a safe retryable error; concurrent calls
 * share the transport's single physical attempt.
 */
export async function closeCanvasOwner(session: RetainedAcpOwner, vendor: string): Promise<void> {
  const { connection, retainedClose } = session;
  let nativeCleanupFailed = false;
  try { await connection?.beforeClose?.(); }
  catch { nativeCleanupFailed = true; }
  try {
    if (connection) {
      connection.client.close();
      await connection.close();
    } else if (retainedClose) {
      await retainedClose();
    }
  } catch {
    throw new AdapterError(
      'native_protocol_error', `Exec could not finish closing this ${vendor} conversation.`, true,
    );
  }
  session.connection = null;
  delete session.retainedClose;
  if (nativeCleanupFailed) {
    const error = new AcpHistoryCleanupError(vendor);
    pendingHistoryFailures.set(session, error);
    throw error;
  }
}

/**
 * For fire-and-forget closes after a delivery failure: an uncertain Canvas close stays
 * owned by the retained entry (manual retry) and must not become an unhandled rejection.
 * Ordinary sessions rethrow, preserving their existing behavior.
 */
export function ignoreCanvasCloseFailure(
  session: { readonly execMcp: ExecMcpServer | null | undefined },
): (error: unknown) => void {
  return (error) => {
    if (!isCanvasSession(session)) throw error;
  };
}
