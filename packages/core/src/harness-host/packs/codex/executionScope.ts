/**
 * Fail-closed classification for frames on Codex's multiplexed app-server
 * stream. A thread id is not proof of parent ownership.
 */
export type RootTurnAdmission =
  | { readonly kind: 'accepted'; readonly turnId: string }
  | { readonly kind: 'duplicate' }
  | { readonly kind: 'quarantined' };

export function isRootThread(rootThreadId: string | null, threadId: unknown): boolean {
  return rootThreadId !== null && threadId === rootThreadId;
}

/**
 * Admit only the first observed start for the native turn the active Exec turn
 * already owns. The start response can arrive before its notification, hence a
 * known `activeTurnId` is allowed until the start is actually emitted once.
 */
export function classifyRootTurnStart(
  rootThreadId: string | null,
  threadId: unknown,
  candidateTurnId: unknown,
  activeTurnId: string | null,
  emittedStartTurnId: string | null,
): RootTurnAdmission {
  if (!isRootThread(rootThreadId, threadId) || !nativeTurnId(candidateTurnId)) {
    return { kind: 'quarantined' };
  }
  if (emittedStartTurnId === candidateTurnId) return { kind: 'duplicate' };
  if (emittedStartTurnId !== null) return { kind: 'quarantined' };
  if (activeTurnId !== null && activeTurnId !== candidateTurnId) {
    return { kind: 'quarantined' };
  }
  return { kind: 'accepted', turnId: candidateTurnId };
}

/** A terminal is a root fact only when it matches a known current native turn. */
export function isActiveRootTurn(
  rootThreadId: string | null,
  threadId: unknown,
  candidateTurnId: unknown,
  activeTurnId: string | null,
): candidateTurnId is string {
  return isRootThread(rootThreadId, threadId)
    && nativeTurnId(candidateTurnId)
    && activeTurnId !== null
    && activeTurnId === candidateTurnId;
}

function nativeTurnId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256;
}
