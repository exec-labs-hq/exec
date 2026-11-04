import { useCallback, useEffect, useRef, useState } from 'react';

import { orchestrationGetSwarm, orchestrationSetSwarm } from '../api/swarm.js';

const CHECKING = 'Checking this chat\'s Swarm choice.';
const UNKNOWN_WRITE = 'Your Swarm choice could not be confirmed. Try again.';
interface Scope {
  id: string | null;
  accountId: string | null;
  revision: number;
  readRevision: number;
  confirmed: boolean | null;
  active: boolean;
  blocked: boolean;
  saving: boolean;
}
interface Write { scope: Scope; revision: number; enabled: boolean }
interface View { scope: Scope; enabled: boolean; error: string | null; disabledReason: string | null }
const scopeFor = (id: string | null, accountId: string | null): Scope => ({
  id, accountId, revision: 0, readRevision: 0, confirmed: null, active: true, blocked: id !== null, saving: false,
});

/**
 * One in-flight finite write and one latest desired value; old lifetimes cannot update the UI.
 * A lifetime is one account plus one chat, and nothing carries across an account change.
 */
export function useSavedSwarm(conversationId: string | null, accountId: string | null) {
  const current = useRef(scopeFor(conversationId, accountId));
  const predecessor = useRef<Scope | null>(null);
  const writes = useRef<{ running: boolean; pending: Write | null }>({ running: false, pending: null });
  if (current.current.id !== conversationId || current.current.accountId !== accountId) {
    const sameAccount = current.current.accountId === accountId;
    current.current.active = false;
    writes.current.pending = null;
    predecessor.current = sameAccount ? current.current : null;
    current.current = scopeFor(conversationId, accountId);
  }
  const scope = current.current;
  const [view, setView] = useState<View>({ scope, enabled: false, error: null, disabledReason: conversationId ? CHECKING : null });
  const isCurrent = useCallback(() => current.current === scope && scope.active, [scope]);
  const ownsDraft = useCallback((owner: object, id: string) => current.current.active
    && (current.current === owner || (predecessor.current?.id === null
      && predecessor.current === owner && current.current.id === id
      && predecessor.current.accountId === current.current.accountId)), []);
  const ownsTarget = useCallback((id: string) => ownsDraft(scope, id), [ownsDraft, scope]);
  const update = useCallback((owner: Scope, patch: Partial<Omit<View, 'scope'>>): void => {
    if (current.current !== owner || !owner.active) return;
    setView(previous => ({
      ...(previous.scope === owner ? previous : { scope: owner, enabled: owner.confirmed ?? false, error: null, disabledReason: null }),
      ...patch,
    }));
  }, []);
  const confirmTarget = useCallback((id: string, enabled: boolean): void => {
    const target = current.current;
    if (!ownsTarget(id) || target.id !== id || target.saving || target.revision !== 0) return;
    target.readRevision += 1;
    target.confirmed = enabled; target.blocked = false;
    update(target, { enabled, disabledReason: null, error: null });
  }, [ownsTarget, update]);

  const refreshAvailability = useCallback((): void => {
    if (!scope.id || !isCurrent() || scope.saving) return;
    const readRevision = ++scope.readRevision;
    const revision = scope.revision;
    scope.blocked = true;
    update(scope, { disabledReason: CHECKING });
    const ownsRead = () => isCurrent() && scope.readRevision === readRevision && scope.revision === revision && !scope.saving;
    void orchestrationGetSwarm(scope.id).then(({ enabled }) => {
      if (!ownsRead()) return;
      scope.confirmed = enabled; scope.blocked = false;
      update(scope, { enabled, disabledReason: null, error: null });
    }, () => {
      if (ownsRead()) update(scope, { disabledReason: 'Swarm could not be checked. Try again.' });
    });
  }, [isCurrent, scope, update]);
  useEffect(() => {
    scope.active = true;
    refreshAvailability();
    return () => {
      scope.active = false; scope.readRevision += 1;
      if (writes.current.pending?.scope === scope) writes.current.pending = null;
    };
  }, [refreshAvailability, scope]);

  const flush = useCallback(async (): Promise<void> => {
    if (writes.current.running) return;
    writes.current.running = true;
    try {
      while (writes.current.pending) {
        const request = writes.current.pending;
        writes.current.pending = null;
        if (!request.scope.active || !request.scope.id) continue;
        try {
          const { enabled } = await orchestrationSetSwarm(request.scope.id, request.enabled);
          if (current.current !== request.scope || !request.scope.active) continue;
          request.scope.confirmed = enabled; request.scope.blocked = false;
          if (request.scope.revision === request.revision) update(request.scope, { enabled, error: null, disabledReason: null });
        } catch {
          if (current.current !== request.scope || !request.scope.active) continue;
          request.scope.blocked = true; request.scope.confirmed = null;
          const readRevision = ++request.scope.readRevision;
          update(request.scope, { disabledReason: UNKNOWN_WRITE, error: UNKNOWN_WRITE });
          // A failed reply can follow a committed write. Reconcile once through the finite native read.
          try {
            const { enabled } = await orchestrationGetSwarm(request.scope.id);
            if (current.current !== request.scope || !request.scope.active || request.scope.readRevision !== readRevision) continue;
            request.scope.confirmed = enabled; request.scope.blocked = false;
            update(request.scope, {
              disabledReason: null,
              ...(request.scope.revision === request.revision
                ? { enabled, error: enabled === request.enabled ? null : 'Your choice was not saved. Try again.' }
                : { error: null }),
            });
          } catch { /* Keep uncertainty visible until a person requests another read. */ }
        } finally {
          if (request.scope.revision === request.revision) request.scope.saving = false;
        }
      }
    } finally { writes.current.running = false; }
  }, [update]);
  const onChange = useCallback((enabled: boolean): void => {
    if (!scope.id || !isCurrent() || scope.blocked || scope.confirmed === null) return;
    scope.saving = true;
    writes.current.pending = { scope, revision: ++scope.revision, enabled };
    update(scope, { enabled, error: null });
    void flush();
  }, [flush, isCurrent, scope, update]);
  const clearError = useCallback(() => update(scope, { error: null }), [scope, update]);
  const visible = view.scope === scope ? view : { enabled: false, error: null, disabledReason: conversationId ? CHECKING : null };
  return { ...visible, onChange, clearError, refreshAvailability, isCurrent, ownsTarget, ownsDraft, confirmTarget, lifetime: scope };
}
