import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { showErrorToast } from '../../../components/toast.js';
import type {
  AgentSessionReason,
  AgentSessionSummary,
} from '../../../entities/agent-session/model/contracts.js';
import { actionFailureCopy, reasonOf } from '../model/copy.js';
import {
  groupAgentSessionsByDate,
  isAgentSessionDateGroupCollapsedByDefault,
  type AgentSessionDateGroup,
} from '../model/date-groups.js';
import { useAgentSessions } from './useAgentSessions.js';

/** Distance from the end of the list that pulls the next page. */
const PAGE_TRIGGER_PX = 320;

export interface AgentSessionMenuPosition {
  x: number;
  y: number;
}

interface AgentSessionPaneControllerOptions {
  repositoryId: string | null;
  threadId: string | null;
  onResume: (
    session: AgentSessionSummary,
    repositoryId?: string | null,
  ) => Promise<AgentSessionReason | null>;
  onContinue: (
    session: AgentSessionSummary,
    destinationAgentId: string,
    repositoryId?: string | null,
  ) => Promise<AgentSessionReason | null>;
}

/**
 * Owns Agent Sessions pane state and native-action coordination.
 *
 * The console surface only renders this state, keeping paging, row failures,
 * and continuation single-flight behavior together at the feature boundary.
 */
export function useAgentSessionPaneController({
  repositoryId,
  threadId,
  onResume,
  onContinue,
}: AgentSessionPaneControllerOptions) {
  const [scope, setScope] = useState<'current' | 'all'>('current');
  const effectiveRepositoryId = scope === 'all' ? 'all' : repositoryId;
  const view = useAgentSessions(effectiveRepositoryId, threadId);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rowFailure, setRowFailure] = useState<{ id: string; reason: AgentSessionReason | null } | null>(null);
  const [menu, setMenu] = useState<{ session: AgentSessionSummary; at: AgentSessionMenuPosition } | null>(null);
  const [continuing, setContinuing] = useState<AgentSessionSummary | null>(null);
  const [showAllCoverage, setShowAllCoverage] = useState(false);
  const [coverageExpanded, setCoverageExpanded] = useState(false);
  // Only the groups a person has actually toggled. Everything absent falls back
  // to the default for its age, so a group that appears later - "Today", at
  // midnight - opens without anybody having decided anything about it.
  const [collapseOverrides, setCollapseOverrides] = useState<Record<string, boolean>>({});
  const scrollerRef = useRef<HTMLDivElement>(null);
  const triggerRefs = useRef(new Map<string, HTMLElement>());
  const continuationInFlight = useRef(false);

  // A row that leaves the list must not leave its error behind on whichever
  // row inherits its position.
  useEffect(() => {
    if (rowFailure && !view.rows.some((row) => row.id === rowFailure.id)) setRowFailure(null);
  }, [view.rows, rowFailure]);

  useEffect(() => {
    setShowAllCoverage(false);
  }, [effectiveRepositoryId]);

  const resume = useCallback(
    async (session: AgentSessionSummary): Promise<void> => {
      if (busyId) return;
      setBusyId(session.id);
      setRowFailure(null);
      try {
        const reason = await onResume(session, effectiveRepositoryId);
        if (reason) {
          setRowFailure({ id: session.id, reason });
          showErrorToast(actionFailureCopy(reason), `session:${session.id}`);
        }
      } catch (error) {
        const reason = reasonOf(error);
        setRowFailure({ id: session.id, reason });
        showErrorToast(actionFailureCopy(reason), `session:${session.id}`);
      } finally {
        setBusyId(null);
      }
    },
    [busyId, onResume, effectiveRepositoryId],
  );

  // Collapsed groups can leave the list shorter than the rail, and a list that
  // does not overflow can never fire a scroll event - so paging would stall
  // with more history still unread and no way for anyone to ask for it. Pull
  // the next page directly whenever the content cannot fill the scroller.
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || !view.hasMore || view.loadingMore || view.initialLoading) return;
    if (scroller.scrollHeight <= scroller.clientHeight) view.loadMore();
  }, [view, collapseOverrides]);

  const onScroll = useCallback((): void => {
    const scroller = scrollerRef.current;
    if (!scroller || !view.hasMore || view.loadingMore) return;
    if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= PAGE_TRIGGER_PX) {
      view.loadMore();
    }
  }, [view]);

  const groups = useMemo(() => groupAgentSessionsByDate(view.rows), [view.rows]);
  const isCollapsed = useCallback(
    (group: AgentSessionDateGroup): boolean =>
      collapseOverrides[group.label] ?? isAgentSessionDateGroupCollapsedByDefault(group),
    [collapseOverrides],
  );
  const toggle = useCallback((group: AgentSessionDateGroup): void => {
    setCollapseOverrides((current) => ({
      ...current,
      [group.label]: !(current[group.label] ?? isAgentSessionDateGroupCollapsedByDefault(group)),
    }));
  }, []);

  const openMenu = useCallback(
    (session: AgentSessionSummary, at: AgentSessionMenuPosition, element: HTMLElement): void => {
      triggerRefs.current.set(session.id, element);
      setMenu({ session, at });
    },
    [],
  );
  const dismissMenu = useCallback(() => setMenu(null), []);
  const resumeFromMenu = useCallback((): void => {
    if (!menu) return;
    const session = menu.session;
    setMenu(null);
    void resume(session);
  }, [menu, resume]);
  const continueFromMenu = useCallback((): void => {
    if (!menu) return;
    const session = menu.session;
    setMenu(null);
    setContinuing(session);
  }, [menu]);
  const openContinuation = useCallback((session: AgentSessionSummary) => setContinuing(session), []);
  const cancelContinuation = useCallback(() => setContinuing(null), []);
  const confirmContinuation = useCallback(
    async (destinationAgentId: string): Promise<void> => {
      // The dialog disables its button immediately. This native-facing guard is
      // the second boundary: it also protects a programmatic repeat before
      // React can commit the dialog's removal.
      if (!continuing || continuationInFlight.current) return;
      continuationInFlight.current = true;
      const session = continuing;
      setContinuing(null);
      setBusyId(session.id);
      setRowFailure(null);
      try {
        const reason = await onContinue(session, destinationAgentId, effectiveRepositoryId);
        if (reason) {
          setRowFailure({ id: session.id, reason });
          showErrorToast(actionFailureCopy(reason), `session:${session.id}`);
        }
      } catch (error) {
        const reason = reasonOf(error);
        setRowFailure({ id: session.id, reason });
        showErrorToast(actionFailureCopy(reason), `session:${session.id}`);
      } finally {
        continuationInFlight.current = false;
        setBusyId(null);
      }
    },
    [continuing, effectiveRepositoryId, onContinue],
  );

  return {
    scope,
    setScope,
    effectiveRepositoryId,
    view,
    busyId,
    rowFailure,
    menu,
    continuing,
    showAllCoverage,
    coverageExpanded,
    scrollerRef,
    groups,
    isCollapsed,
    toggle,
    resume,
    onScroll,
    toggleCoverageExpanded: () => setCoverageExpanded((current) => !current),
    toggleShowAllCoverage: () => setShowAllCoverage((current) => !current),
    openMenu,
    dismissMenu,
    menuTrigger: () => (menu ? triggerRefs.current.get(menu.session.id) ?? null : null),
    resumeFromMenu,
    continueFromMenu,
    openContinuation,
    cancelContinuation,
    confirmContinuation,
  };
}
