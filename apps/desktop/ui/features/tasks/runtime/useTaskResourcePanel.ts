import { useCallback, useEffect, useReducer, useRef, useState } from 'react';

import type { WorkspaceTab } from '../../../entities/workspace-tab/model/state.js';
import type { PersonalResourceOpenRequest, PersonalResult } from '../model/personal-types.js';
import type { PanelCloseGuard, PanelResolveResult, PanelResourceResolverPort } from '../model/resource-panel-ports.js';
import { isDirtyTab } from '../model/resource-panel-dirty.js';
import { initialPanelState, resourcePanelReducer } from '../model/resource-panel-state.js';
import { resourceKey, type PanelClaim, type PanelResourceKind, type ResourcePanelAction, type ResourcePanelState } from '../model/resource-panel-types.js';
import { loadPanelState, savePanelState, serializePanelState, type PanelStoragePort } from '../model/resource-panel-storage.js';

export interface UseTaskResourcePanelInput {
  accountId: string | null;
  conversationId: string;
  storage: PanelStoragePort | null;
  resolver?: PanelResourceResolverPort;
  closeGuard?: PanelCloseGuard;
}

export interface TaskResourcePanelController {
  state: ResourcePanelState;
  /** True when this chat's panel came back from saved state, so the person's own choice already exists. */
  restored: boolean;
  openResource: (request: PersonalResourceOpenRequest) => void;
  show: () => void;
  hide: () => void;
  select: (key: string) => void;
  /** Back to the task overview. Keeps every open resource. */
  showOverview: () => void;
  retry: (key: string) => void;
  reopenBrowser: (key: string) => void;
  /** Resolves false, leaving the owning tab in place, when the viewer refuses to close. */
  closeResource: (key: string, options?: { returnToChat: 'chat' | 'overview' }) => Promise<boolean>;
  /** A native close failed. Cancel and an already-pending close remain quiet. */
  closeFailure: string | null;
  patchTab: (key: string, patch: (tab: WorkspaceTab) => WorkspaceTab) => void;
  setWidth: (width: number) => void;
  /** Adds an already-admitted viewer tab, returning false if the panel cannot retain it. */
  adoptTab: (tab: WorkspaceTab, kind: PanelResourceKind, resourceId: string, options?: { sessionOnly?: true }) => boolean;
  /** Quiet metadata sync for already-open resources. Never reveals, selects or reorders. */
  observeResults: (results: readonly PersonalResult[]) => void;
}

/**
 * Owner-scoped panel state for one (account, conversation). The caller keys the host by that pair, so a
 * different account or chat is a new instance and `alive` fences every late native reply from the old one.
 */
export function useTaskResourcePanel({ accountId, conversationId, storage, resolver, closeGuard }: UseTaskResourcePanelInput): TaskResourcePanelController {
  const [saved] = useState(() => (accountId ? loadPanelState(storage, accountId, conversationId) : null));
  const [state, dispatch] = useReducer(resourcePanelReducer, undefined, () => saved ?? initialPanelState);
  const stateRef = useRef(state);
  stateRef.current = state;
  const alive = useRef(true);
  const inflight = useRef(new Map<string, symbol>());
  // One close question at a time: a second close never opens a dialog that could settle the first tab.
  const closing = useRef(false);
  const [closeFailure, setCloseFailure] = useState<string | null>(null);
  const written = useRef<string | null>(accountId ? serializePanelState(state) : null);
  const latest = useRef({ resolver, closeGuard });
  latest.current = { resolver, closeGuard };

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; inflight.current.clear(); };
  }, []);

  useEffect(() => {
    if (!accountId) return;
    const next = serializePanelState(state);
    if (next === written.current) return;
    written.current = next;
    // A storage failure only degrades restoration; results and the conversation are untouched.
    savePanelState(storage, accountId, conversationId, state);
  }, [state, accountId, conversationId, storage]);

  // Native revalidates every entry before a viewer may open it: the active entry resolves on open and on restore.
  const active = state.entries.find((entry) => entry.key === state.activeKey);
  const activeKey = active?.key;
  const activeStatus = active?.status;
  useEffect(() => {
    if (!state.open || !activeKey || activeStatus !== 'checking' || inflight.current.has(activeKey)) return;
    const entry = stateRef.current.entries.find((item) => item.key === activeKey);
    if (!entry) return;
    const token = Symbol(activeKey);
    inflight.current.set(activeKey, token);
    const port = latest.current.resolver;
    const settle = (result: PanelResolveResult) => {
      if (!alive.current || inflight.current.get(activeKey) !== token) {
        if (result.status === 'ready') port?.release?.(result.tab);
        return;
      }
      inflight.current.delete(activeKey);
      // Evicted while the answer was in flight: nothing owns this tab any more, so release it exactly once and never select it.
      if (!stateRef.current.entries.some((item) => item.key === activeKey)) {
        if (result.status === 'ready') port?.release?.(result.tab);
        return;
      }
      dispatch(result.status === 'ready'
        ? { type: 'resolved', key: activeKey, status: 'ready', tab: result.tab, title: result.title }
        : { type: 'resolved', key: activeKey, status: 'unavailable', tab: null, reason: result.reason, canReopen: result.canReopen });
    };
    if (!port) { settle({ status: 'unavailable' }); return; }
    port.resolve({ conversationId, claim: entry.claim, reopen: entry.reopenIntent === true,
      ref: { workerId: entry.workerId, resourceId: entry.resourceId, kind: entry.kind } })
      .then(settle, () => settle({ status: 'unavailable' }));
  }, [state.open, activeKey, activeStatus, conversationId]);

  const openResource = useCallback((request: PersonalResourceOpenRequest) => {
    // The request is bound to this host instance; another chat's request never reveals this panel.
    if (request.conversationId !== conversationId) return;
    const { resource } = request;
    const claim: PanelClaim | null = request.workerId !== null && request.generation !== null && request.reportRevision !== null
      ? { workerId: request.workerId, generation: request.generation, reportRevision: request.reportRevision } : null;
    dispatch({
      type: 'open',
      ref: { kind: resource.kind as PanelResourceKind, resourceId: resource.resourceId, workerId: request.workerId },
      title: resource.title,
      claim,
      isProtected: (key) => isDirtyTab(stateRef.current.entries.find((entry) => entry.key === key)?.tab ?? null),
    });
  }, [conversationId]);

  const closeResource = useCallback(async (key: string, options?: { returnToChat: 'chat' | 'overview' }) => {
    if (closing.current) return false;
    const entry = stateRef.current.entries.find((item) => item.key === key);
    if (!entry) return true;
    closing.current = true;
    setCloseFailure(null);
    try {
      const guard = latest.current.closeGuard;
      if (entry.tab && guard && !await guard(entry.tab)) return false;
      if (!alive.current) return false;
      inflight.current.delete(key);
      dispatch({ type: 'close', key, returnToChat: options?.returnToChat });
      return true;
    } catch {
      if (alive.current) setCloseFailure(key);
      return false;
    } finally {
      closing.current = false;
    }
  }, []);

  return {
    state,
    restored: saved !== null,
    openResource,
    show: useCallback(() => dispatch({ type: 'show' }), []),
    hide: useCallback(() => dispatch({ type: 'hide' }), []),
    select: useCallback((key: string) => dispatch({ type: 'select', key }), []),
    showOverview: useCallback(() => dispatch({ type: 'overview' }), []),
    retry: useCallback((key: string) => dispatch({ type: 'resolved', key, status: 'checking', tab: null }), []),
    reopenBrowser: useCallback((key: string) => dispatch({ type: 'reopenBrowser', key }), []),
    closeResource,
    closeFailure,
    patchTab: useCallback((key: string, patch: (tab: WorkspaceTab) => WorkspaceTab) => dispatch({ type: 'patchTab', key, patch }), []),
    observeResults: useCallback((results: readonly PersonalResult[]) => {
      for (const result of results) {
        dispatch({ type: 'metadata', key: resourceKey({ kind: result.resource.kind as PanelResourceKind, resourceId: result.resource.resourceId }), title: result.resource.title });
      }
    }, []),
    adoptTab: useCallback((tab: WorkspaceTab, kind: PanelResourceKind, resourceId: string, options?: { sessionOnly?: true }) => {
      const key = resourceKey({ kind, resourceId });
      // Same protection as an explicit open: only clean tabs make room. If every tab holds unsaved work the panel says so
      // and the generated draft stays in native inventory; it is never deleted here.
      const current = stateRef.current;
      const action: ResourcePanelAction = { type: 'open', ref: { kind, resourceId, workerId: null }, title: tab.title, claim: null,
        sessionOnly: options?.sessionOnly, isProtected: (other) => isDirtyTab(current.entries.find((entry) => entry.key === other)?.tab ?? null) };
      dispatch(action);
      if (!resourcePanelReducer(current, action).entries.some((entry) => entry.key === key)) return false;
      dispatch({ type: 'resolved', key, status: 'ready', tab });
      return true;
    }, []),
    setWidth: useCallback((width: number) => dispatch({ type: 'width', width }), []),
  };
}
