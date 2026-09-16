import type { JSX } from 'react';
import { Icon } from '@astryxdesign/core/Icon';

import { AgentSessionsSkeleton } from '../../../../components/skeletons/index.js';
import { LoadingIndicator } from '../../../../components/LoadingIndicator.js';
import { ChevronDownGlyph, ChevronRightGlyph } from '../../../../components/icons/index.js';
import { HarnessIcon } from '../../../agents/public.js';
import {
  AgentSessionEmptyState,
  AgentSessionGroupAgents,
  AgentSessionRow,
  AGENT_SESSIONS_COPY as COPY,
  agentSessionDateGroupId,
  useAgentSessionPaneController,
} from '../../../agent-sessions/right-panel/public.js';

type AgentSessionPaneController = ReturnType<typeof useAgentSessionPaneController>;

interface AgentSessionsListProps {
  activeConversationId: string | null;
  controller: AgentSessionPaneController;
  onManageAgents: () => void;
}

/** Scrollable session history. The parent keeps the docked coverage summary outside this viewport. */
export function AgentSessionsList({
  activeConversationId,
  controller,
  onManageAgents,
}: AgentSessionsListProps): JSX.Element {
  const {
    busyId,
    effectiveRepositoryId,
    groups,
    isCollapsed,
    onScroll,
    rowFailure,
    scrollerRef,
    scope,
    view,
  } = controller;

  return (
    <div
      ref={scrollerRef}
      onScroll={onScroll}
      className="thread-scroller min-h-0 flex-1 overflow-y-auto px-2 pb-3"
    >
      {!effectiveRepositoryId ? (
        <AgentSessionEmptyState title={COPY.noRepository} />
      ) : view.initialLoading ? (
        <AgentSessionsSkeleton />
      ) : view.failure ? (
        <div className="px-2 py-2" role="alert">
          <p className="text-[13px] text-foreground">{COPY.fullFailure}</p>
          <p className="mt-1 text-[12px] text-muted-foreground">{COPY.fullFailureDetail}</p>
          <button type="button" onClick={view.refresh} className={`${TEXT_BUTTON} mt-1.5`}>
            {COPY.tryAgain}
          </button>
        </div>
      ) : view.rows.length === 0 ? (
        <AgentSessionEmptyState
          title={scope === 'all' ? COPY.emptyAll : COPY.empty}
          detail={scope === 'all' ? COPY.emptyAllDetail : COPY.emptyDetail}
        >
          <button type="button" onClick={onManageAgents} className={TEXT_BUTTON}>
            {COPY.manageAgents}
          </button>
        </AgentSessionEmptyState>
      ) : (
        <div>
          {groups.map((group) => {
            const collapsed = isCollapsed(group);
            const listId = agentSessionDateGroupId(group.label);
            return (
              <section key={group.label} className="pb-1">
                <h3 className="sticky top-0 z-10">
                  <button
                    type="button"
                    onClick={() => controller.toggle(group)}
                    aria-expanded={!collapsed}
                    aria-controls={listId}
                    className="flex w-full items-center gap-1 rounded-sm bg-background/85 px-1.5 py-1.5 text-left outline-none backdrop-blur-md transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted"
                  >
                    <span
                      aria-hidden="true"
                      className="flex h-3.5 w-3.5 shrink-0 items-center justify-center text-muted-foreground"
                    >
                      <Icon icon={collapsed ? ChevronRightGlyph : ChevronDownGlyph} size="xsm" color="inherit" />
                    </span>
                    <span className="min-w-0 shrink-0 truncate text-[11px] font-medium text-muted-foreground">
                      {group.label}
                    </span>
                    <span aria-hidden="true" className="h-px min-w-2 flex-1 bg-border" />
                    {collapsed && (
                      <AgentSessionGroupAgents
                        rows={group.rows}
                        renderAgentMark={renderAgentMark}
                      />
                    )}
                    <span className="shrink-0 tabular-nums text-[11px] text-muted-foreground/70">
                      {group.rows.length}
                    </span>
                  </button>
                </h3>
                {!collapsed && (
                  <div id={listId} role="list">
                    {group.rows.map((row) => (
                      <AgentSessionRow
                        key={row.id}
                        session={row}
                        selected={row.id === activeConversationId}
                        busy={busyId === row.id}
                        failure={rowFailure?.id === row.id ? rowFailure.reason : null}
                        onActivate={() => void controller.resume(row)}
                        onContinue={() => controller.openContinuation(row)}
                        onOpenMenu={(at, element) => controller.openMenu(row, at, element)}
                        renderAgentMark={renderAgentMark}
                      />
                    ))}
                  </div>
                )}
              </section>
            );
          })}
          {view.total > view.rows.length && !view.hasMore && (
            <p className="px-2 py-2 text-[11.5px] text-muted-foreground">
              Showing {view.rows.length} of {view.total}.
            </p>
          )}
        </div>
      )}

      {view.loadingMore && (
        <LoadingIndicator
          label="Loading more sessions"
          className="px-2 py-1.5 text-[12px] text-muted-foreground"
        />
      )}
    </div>
  );
}

/** Agent marks are rendered locally so final row and coverage components remain presentation-only. */
export function renderAgentMark(agentId: string): JSX.Element {
  return <HarnessIcon key={agentId} harnessId={agentId} label="" />;
}

const TEXT_BUTTON =
  'shrink-0 rounded-sm px-1.5 py-0.5 text-[12px] text-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted';
