/**
 * Agent sessions: the right-rail history of work in this repository.
 *
 * Feature: `planning/features/2026-09-07-filesystem-backed-agent-sessions.md`.
 * Design: `planning/design-prd/2026-09-07-filesystem-backed-agent-sessions.md`.
 *
 * ## Why a row is one click
 *
 * The obvious design puts the actions behind a disclosure: expand a row, read
 * three facts, then press Resume. That makes the one thing people come here to
 * do - reopen this - strictly slower than the Conversations list it replaces,
 * and turns the rail into a mode. So activating a row does the primary action,
 * exactly as it did before, and the second action lives in a per-row menu that
 * pointer and keyboard both reach.
 *
 * ## What a row may say
 *
 * The agent, the title, when it changed, and - only when it matters - which
 * working copy it belongs to. Never a path, a session file, an internal id, or
 * a parse state, because none of those are things a person asked about.
 *
 * ## Why a row is one line
 *
 * This is a narrow rail beside the work, not a page. A two-line row spent its
 * second line on a label that was the same on almost every row, which made the
 * list twice as tall while telling you almost nothing. Everything a row still
 * needs fits on one line: the agent as its mark, the title, and the time. What
 * genuinely varies - a session belonging to another working copy - earns a
 * quiet inline chip, so it reads as the exception it is.
 *
 * ## Why the time is where the menu goes
 *
 * The timestamp and the row menu occupy the same slot, and hovering or
 * focusing the row swaps one for the other. Nothing reflows, the resting state
 * stays free of controls, and the action is exactly where the eye already was.
 *
 * ## Why groups collapse, and why older ones start closed
 *
 * A repository accumulates sessions forever, so an ungrouped or fully expanded
 * list becomes a scroll with no shape. Today and Yesterday open; everything
 * older starts collapsed, which keeps the whole history legible in one screen
 * and makes reaching last month a single click rather than a long scroll. The
 * choice is remembered while the rail stays open.
 *
 * ## What a closed group still tells you
 *
 * A count, and the marks of the agents inside it. Six sessions that were all
 * Codex look different from six that were three agents, and knowing which
 * before you open anything is the difference between a summary and a lid. The
 * marks appear only while a group is closed: once it is open the rows say it
 * better, and leaving them would be decoration.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';

import { LoadingIndicator } from '../../shared/LoadingIndicator.js';
import { AgentSessionsSkeleton } from '../../shared/skeletons/index.js';
import {
  ChevronDownGlyph,
  ChevronRightGlyph,
  InfoGlyph,
  MoreGlyph,
  NewGlyph,
  RefreshGlyph,
} from '../../shared/icons.js';
import type {
  AgentSessionReason,
  AgentSessionSummary,
  IntegrationCoverage,
} from '../../shared/ipc.js';
import { HarnessIcon } from '../HarnessIcon.js';
import { WorkspacePopoverMenu, type WorkspaceMenuPosition } from '../WorkspacePopoverMenu.js';
import { coverageCopy } from '../agent-observability/coverage-copy.js';
import {
  AGENT_SESSIONS_COPY as COPY,
  actionFailureCopy,
  dateGroupLabel,
  partialNoticeCopy,
  resumeStatusCopy,
  resumeUnavailableCopy,
  updatedLabel,
} from './agent-session-copy.js';
import { ContinueAgentSession } from './ContinueAgentSession.js';
import { useAgentSessions } from './useAgentSessions.js';

/** Distance from the end of the list that pulls the next page. */
const PAGE_TRIGGER_PX = 320;

export interface AgentSessionsPaneProps {
  repositoryId: string | null;
  threadId: string | null;
  /** The conversation shown in the centre workspace, if any. */
  activeConversationId: string | null;
  /**
   * Reopen one session. Resolves to the reason it failed, or null on success.
   *
   * Failure is returned rather than thrown so the row that failed can say so
   * itself without a rail-wide error or a dialog.
   */
  onResume: (
    session: AgentSessionSummary,
    repositoryId?: string | null,
  ) => Promise<AgentSessionReason | null>;
  /** Start a new session from a previous one, in the chosen destination. */
  onContinue: (
    session: AgentSessionSummary,
    destinationAgentId: string,
    repositoryId?: string | null,
  ) => Promise<AgentSessionReason | null>;
  onNewSession: () => void;
  onManageAgents: () => void;
}

export function AgentSessionsPane({
  repositoryId,
  threadId,
  activeConversationId,
  onResume,
  onContinue,
  onNewSession,
  onManageAgents,
}: AgentSessionsPaneProps): React.JSX.Element {
  const [scope, setScope] = useState<'current' | 'all'>('current');
  const effectiveRepositoryId = scope === 'all' ? 'all' : repositoryId;
  const view = useAgentSessions(effectiveRepositoryId, threadId);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rowFailure, setRowFailure] = useState<{ id: string; reason: AgentSessionReason | null } | null>(null);
  const [menu, setMenu] = useState<{ session: AgentSessionSummary; at: WorkspaceMenuPosition } | null>(null);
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
        if (reason) setRowFailure({ id: session.id, reason });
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

  const groups = useMemo(() => groupByDate(view.rows), [view.rows]);
  const isCollapsed = (group: DateGroup): boolean =>
    collapseOverrides[group.label] ?? !group.recent;
  const toggle = (group: DateGroup): void =>
    setCollapseOverrides((current) => ({
      ...current,
      [group.label]: !(current[group.label] ?? !group.recent),
    }));
  const notice = view.stale
    ? COPY.refreshFailure
    : view.partial
      ? partialNoticeCopy(view.partial)
      : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* No title here: the rail's own tab already names this destination, and
          a second heading would be chrome competing with itself. */}
      <header className="flex h-9 shrink-0 items-center gap-2 px-3">
        <p
          className="min-w-0 flex-1 truncate text-[11.5px] text-muted-foreground"
          role="status"
          aria-live="polite"
        >
          {statusLine(view)}
        </p>
        <button
          type="button"
          onClick={view.refresh}
          disabled={!effectiveRepositoryId || view.refreshing || view.initialLoading}
          aria-label={COPY.refresh}
          aria-busy={view.refreshing}
          title={COPY.refresh}
          className={ICON_BUTTON}
        >
          <Icon icon={RefreshGlyph} size="xsm" color="inherit" />
        </button>
        <button
          type="button"
          onClick={onNewSession}
          disabled={!threadId}
          aria-label={COPY.newSession}
          title={COPY.newSession}
          className={ICON_BUTTON}
        >
          <Icon icon={NewGlyph} size="xsm" color="inherit" />
        </button>
      </header>

      {/* Scope tab bar: switch between Current Project and All Projects on device */}
      <div className="px-3 pb-2 pt-0.5">
        <div
          className="flex items-center rounded-sm bg-muted/50 p-0.5 border border-border/40"
          role="tablist"
          aria-label="Agent session scope"
        >
          <button
            type="button"
            role="tab"
            aria-selected={scope === 'current'}
            onClick={() => setScope('current')}
            className={`flex-1 rounded-sm py-1 px-2 text-[11px] font-medium outline-none transition-all duration-(--duration-fast) ${
              scope === 'current'
                ? 'bg-background text-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            Current Project
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={scope === 'all'}
            onClick={() => setScope('all')}
            className={`flex-1 rounded-sm py-1 px-2 text-[11px] font-medium outline-none transition-all duration-(--duration-fast) ${
              scope === 'all'
                ? 'bg-background text-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            All Projects
          </button>
        </div>
      </div>

      {notice && (
        <div className="flex items-start gap-2 px-3 pb-2" role="status">
          <span className="mt-px shrink-0 text-muted-foreground">
            <Icon icon={InfoGlyph} size="xsm" color="inherit" />
          </span>
          <p className="min-w-0 flex-1 text-[12px] text-muted-foreground">{notice}</p>
          <button type="button" onClick={view.refresh} className={TEXT_BUTTON}>
            {COPY.tryAgain}
          </button>
        </div>
      )}

      <div
        ref={scrollerRef}
        onScroll={onScroll}
        className="thread-scroller min-h-0 flex-1 overflow-y-auto px-2 pb-3"
      >
        {!effectiveRepositoryId ? (
          <EmptyState title={COPY.noRepository} />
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
          <EmptyState
            title={scope === 'all' ? COPY.emptyAll : COPY.empty}
            detail={scope === 'all' ? COPY.emptyAllDetail : COPY.emptyDetail}
          >
            <button type="button" onClick={onManageAgents} className={TEXT_BUTTON}>
              {COPY.manageAgents}
            </button>
          </EmptyState>
        ) : (
          <div>
            {groups.map((group) => {
              const collapsed = isCollapsed(group);
              const listId = `agent-sessions-${slug(group.label)}`;
              return (
                <section key={group.label} className="pb-1">
                  <h3 className="sticky top-0 z-10">
                    <button
                      type="button"
                      onClick={() => toggle(group)}
                      aria-expanded={!collapsed}
                      aria-controls={listId}
                      className="flex w-full items-center gap-1 rounded-sm bg-background/85 px-1.5 py-1.5 text-left outline-none backdrop-blur-md transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted"
                    >
                      <span
                        aria-hidden="true"
                        className="flex h-3.5 w-3.5 shrink-0 items-center justify-center text-muted-foreground"
                      >
                        <Icon
                          icon={collapsed ? ChevronRightGlyph : ChevronDownGlyph}
                          size="xsm"
                          color="inherit"
                        />
                      </span>
                      <span className="min-w-0 shrink-0 truncate text-[11px] font-medium text-muted-foreground">
                        {group.label}
                      </span>
                      {/* A hairline carries the eye from the label to the
                          summary, so the header reads as one line of structure
                          instead of two labels that happen to share a row. */}
                      <span aria-hidden="true" className="h-px min-w-2 flex-1 bg-border" />
                      {collapsed && <GroupAgents rows={group.rows} />}
                      <span className="shrink-0 tabular-nums text-[11px] text-muted-foreground/70">
                        {group.rows.length}
                      </span>
                    </button>
                  </h3>
                  {!collapsed && (
                    <div id={listId} role="list">
                      {group.rows.map((row) => (
                        <SessionRow
                          key={row.id}
                          session={row}
                          selected={row.id === activeConversationId}
                          busy={busyId === row.id}
                          failure={rowFailure?.id === row.id ? rowFailure.reason : null}
                          onActivate={() => void resume(row)}
                          onContinue={() => setContinuing(row)}
                          onOpenMenu={(at, element) => {
                            triggerRefs.current.set(row.id, element);
                            setMenu({ session: row, at });
                          }}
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

      {view.coverage.length > 0 && (
        <CoverageList
          coverage={view.coverage}
          expanded={coverageExpanded}
          onToggleExpanded={() => setCoverageExpanded((current) => !current)}
          showAll={showAllCoverage}
          onToggleShowAll={() => setShowAllCoverage((current) => !current)}
        />
      )}

      {menu && (
        <WorkspacePopoverMenu
          target={menu.at}
          width={200}
          ariaLabel={`Actions for ${menu.session.title}`}
          trigger={() => triggerRefs.current.get(menu.session.id) ?? null}
          onDismiss={() => setMenu(null)}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const session = menu.session;
              setMenu(null);
              void resume(session);
            }}
            disabled={menu.session.resume !== 'available'}
            className={MENU_ITEM}
          >
            {COPY.resume}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const session = menu.session;
              setMenu(null);
              setContinuing(session);
            }}
            disabled={!menu.session.canContinue}
            className={MENU_ITEM}
          >
            {COPY.continue}
          </button>
        </WorkspacePopoverMenu>
      )}

      {continuing && (
        <ContinueAgentSession
          session={continuing}
          onCancel={() => setContinuing(null)}
          onConfirm={async (destinationAgentId) => {
            // The dialog disables its button immediately. This native-facing
            // guard is the second boundary: it also protects a programmatic
            // repeat before React can commit the dialog's removal.
            if (continuationInFlight.current) return;
            continuationInFlight.current = true;
            const session = continuing;
            setContinuing(null);
            setBusyId(session.id);
            try {
              const reason = await onContinue(session, destinationAgentId, effectiveRepositoryId);
              if (reason) setRowFailure({ id: session.id, reason });
            } finally {
              continuationInFlight.current = false;
              setBusyId(null);
            }
          }}
        />
      )}
    </div>
  );
}

const ICON_BUTTON =
  'flex h-7 w-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:text-foreground disabled:pointer-events-none disabled:opacity-40';

const TEXT_BUTTON =
  'shrink-0 rounded-sm px-1.5 py-0.5 text-[12px] text-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted';

const MENU_ITEM =
  'flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[12.5px] text-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted disabled:pointer-events-none disabled:opacity-40';

function statusLine(view: ReturnType<typeof useAgentSessions>): string {
  if (view.initialLoading) return COPY.initialLoad;
  if (view.refreshing) return COPY.updating;
  if (view.updatedAt === null) return '';
  return `Updated ${updatedLabel(view.updatedAt)}`;
}

function EmptyState({
  title,
  detail,
  children,
}: {
  title: string;
  detail?: string;
  children?: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="grid min-h-40 place-items-center px-5 text-center">
      <div>
        <p className="text-[13px] text-foreground">{title}</p>
        {detail && <p className="mt-1 text-[12px] text-muted-foreground">{detail}</p>}
        {children && <div className="mt-2 flex justify-center gap-1">{children}</div>}
      </div>
    </div>
  );
}

function CoverageList({
  coverage,
  expanded,
  onToggleExpanded,
  showAll,
  onToggleShowAll,
}: {
  coverage: readonly IntegrationCoverage[];
  expanded: boolean;
  onToggleExpanded: () => void;
  showAll: boolean;
  onToggleShowAll: () => void;
}): React.JSX.Element {
  const visible = showAll ? coverage : coverage.slice(0, 4);
  return (
    <section className="shrink-0 border-t border-border bg-background" aria-labelledby="agent-session-coverage-heading">
      <button
        type="button"
        id="agent-session-coverage-heading"
        aria-expanded={expanded}
        aria-controls="agent-session-coverage-content"
        onClick={onToggleExpanded}
        className="group flex h-8 w-full items-center justify-between px-3 text-left outline-none transition-colors duration-(--duration-fast) hover:bg-muted/40 focus-visible:bg-muted/50"
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-[11px] font-medium text-muted-foreground transition-colors duration-(--duration-fast) group-hover:text-foreground">
            Checked agents
          </span>
          {!expanded && (
            <span aria-hidden="true" className="flex items-center gap-1 opacity-70">
              {coverage.slice(0, 3).map((item) => (
                <HarnessIcon key={item.integrationId} harnessId={item.integrationId} label="" />
              ))}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {!expanded && (
            <span className="tabular-nums text-[11px] text-muted-foreground/70">
              {coverage.length}
            </span>
          )}
          <span
            aria-hidden="true"
            className={`flex h-4 w-4 items-center justify-center text-muted-foreground transition-transform duration-(--duration-medium) ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none ${
              expanded ? 'rotate-0' : 'rotate-180'
            }`}
          >
            <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
          </span>
        </div>
      </button>

      <div
        id="agent-session-coverage-content"
        className="grid transition-[grid-template-rows,opacity] duration-(--duration-medium) ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none"
        style={{
          gridTemplateRows: expanded ? '1fr' : '0fr',
          opacity: expanded ? 1 : 0,
        }}
        aria-hidden={!expanded}
      >
        <div className="overflow-hidden min-h-0">
          <ul className="px-3 pb-2 pt-0.5" aria-label="Checked agent activity">
            {visible.map((item) => (
              <li key={item.integrationId} className="flex min-w-0 items-center gap-2 py-1">
                <span aria-hidden="true" className="shrink-0 opacity-70">
                  <HarnessIcon harnessId={item.integrationId} label="" />
                </span>
                <span className="min-w-0 flex-1 truncate type-caption text-foreground/90">
                  {item.displayName}
                </span>
                <span className="max-w-[132px] shrink-0 truncate text-right text-[10.5px] text-muted-foreground">
                  {coverageCopy(item.state, 'sessions')}
                </span>
              </li>
            ))}
          </ul>
          {coverage.length > 4 && (
            <div className="px-3 pb-2">
              <button type="button" onClick={onToggleShowAll} className={`${TEXT_BUTTON} ml-0.5`}>
                {showAll ? 'Show fewer' : 'Show all'}
              </button>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function SessionRow({
  session,
  selected,
  busy,
  failure,
  onActivate,
  onContinue,
  onOpenMenu,
}: {
  session: AgentSessionSummary;
  selected: boolean;
  busy: boolean;
  failure: AgentSessionReason | null;
  onActivate: () => void;
  onContinue: () => void;
  onOpenMenu: (at: WorkspaceMenuPosition, element: HTMLElement) => void;
}): React.JSX.Element {
  const resumable = session.resume === 'available';
  const continuable = !resumable && session.canContinue;
  const actionable = resumable || continuable;
  const experience = session.experience === 'managed' ? COPY.managed : COPY.terminal;
  const origin = session.origin === 'provider' ? 'External session' : 'Exec session';
  // Spoken, not shown. A screen reader has no hover state to reveal the second
  // action and no column to read a chip out of, so the label carries every
  // fact the visual row distributes across position and reveal.
  const spoken = [
    session.title,
    origin,
    experience,
    session.workingCopyLabel && `In ${session.workingCopyLabel}`,
    `Updated ${updatedLabel(session.updatedAt)}`,
    !resumable && resumeUnavailableCopy(session.resumeReason),
    continuable && `${COPY.continue} is available`,
  ]
    .filter(Boolean)
    .join('. ');

  const openMenu = (element: HTMLElement): void => {
    const bounds = element.getBoundingClientRect();
    onOpenMenu({ x: bounds.right, y: bounds.bottom }, element);
  };

  return (
    <div role="listitem" className="group/row relative">
      <button
        type="button"
        onClick={resumable ? onActivate : continuable ? onContinue : undefined}
        disabled={!actionable || busy}
        aria-current={selected ? 'true' : undefined}
        aria-busy={busy}
        aria-label={spoken}
        title={session.title}
        className={
          'relative flex h-7 w-full items-center gap-2 rounded-sm pl-2.5 pr-2 text-left outline-none transition-colors duration-(--duration-fast) ' +
          (selected ? 'bg-accent ' : 'hover:bg-muted focus-visible:bg-muted ') +
          (actionable ? '' : 'opacity-55')
        }
      >
        {selected && (
          <span
            aria-hidden="true"
            className="absolute left-0 top-1/2 h-3.5 w-0.5 -translate-y-1/2 rounded-full bg-primary"
          />
        )}
        {/* The agent's mark is the only ornament a row gets. It is what makes a
            list of similar titles scannable by who did the work. */}
        <span aria-hidden="true" className="shrink-0 opacity-80">
          <HarnessIcon harnessId={session.agentId} label="" />
        </span>
        <span className="min-w-0 flex-1 truncate type-caption text-foreground/90">
          {session.title}
        </span>
        {!resumable && (
          <span title={resumeUnavailableCopy(session.resumeReason)} className="inline-flex shrink-0">
            <Chip>{resumeStatusCopy(session.resumeReason)}</Chip>
          </span>
        )}
        {session.workingCopyLabel && (
          // Shown only when resuming this row would touch a checkout other than
          // the one on screen. That is a consequence, not a label.
          <Chip>{session.workingCopyLabel}</Chip>
        )}
        {/* The time and the row menu share this slot, and the time stays the
            time even on a row that cannot be reopened - when it last changed is
            still the fact you are scanning for. Reserving one width for both is
            what keeps the hover swap from moving a single pixel. */}
        <span className="w-[30px] shrink-0 text-right text-[11px] tabular-nums text-muted-foreground transition-opacity duration-(--duration-fast) group-hover/row:opacity-0 group-focus-within/row:opacity-0">
          {busy ? '' : updatedLabel(session.updatedAt)}
        </span>
      </button>

      {/* Outside the row button, because a button inside a button is invalid
          and a keyboard user needs to reach this one on its own. */}
      <button
        type="button"
        aria-label={`More actions for ${session.title}`}
        onClick={(event) => openMenu(event.currentTarget)}
        className="absolute right-1 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-sm text-muted-foreground opacity-0 outline-none transition-opacity duration-(--duration-fast) group-hover/row:opacity-100 group-focus-within/row:opacity-100 hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:opacity-100"
      >
        <Icon icon={MoreGlyph} size="xsm" color="inherit" />
      </button>

      {failure && (
        <p className="px-2.5 pb-1 text-[11px] text-danger" role="alert">
          {actionFailureCopy(failure)}
        </p>
      )}
    </div>
  );
}

/**
 * The distinct agents inside a closed group, in the order they last ran.
 *
 * Capped, because past a few marks this stops being a glance and becomes a
 * second list. The count beside it is always exact, so the cap costs nothing
 * that matters.
 */
function GroupAgents({ rows }: { rows: readonly AgentSessionSummary[] }): React.JSX.Element {
  const distinct: string[] = [];
  for (const row of rows) {
    if (!distinct.includes(row.agentId)) distinct.push(row.agentId);
    if (distinct.length === MAX_GROUP_AGENT_MARKS) break;
  }
  return (
    // Hidden from assistive technology: the count is the fact, and reading out
    // a list of agent names for a closed group is noise before a decision.
    <span aria-hidden="true" className="flex shrink-0 items-center gap-1 opacity-70">
      {distinct.map((agentId) => (
        <HarnessIcon key={agentId} harnessId={agentId} label="" />
      ))}
    </span>
  );
}

/** Marks shown beside a closed group before the count speaks for the rest. */
const MAX_GROUP_AGENT_MARKS = 3;

/**
 * A quiet inline marker for the one or two things that are not true of every
 * row. Deliberately not a colour: none of these are states, so none of them
 * should compete with the title for attention.
 */
function Chip({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <span
      aria-hidden="true"
      className="max-w-[88px] shrink-0 truncate rounded-sm bg-muted px-1 py-px text-[10.5px] text-muted-foreground"
    >
      {children}
    </span>
  );
}

interface DateGroup {
  label: string;
  /** Whether this group opens by default. See the note on collapsing. */
  recent: boolean;
  rows: AgentSessionSummary[];
}

/** Rows arrive newest first, so groups form in order without a second sort. */
function groupByDate(rows: readonly AgentSessionSummary[]): DateGroup[] {
  const groups: DateGroup[] = [];
  for (const row of rows) {
    const label = dateGroupLabel(row.updatedAt);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.rows.push(row);
    else groups.push({ label, recent: RECENT_GROUPS.has(label), rows: [row] });
  }
  return groups;
}

/**
 * The groups that open by default.
 *
 * Matched by label rather than by recomputing the boundary, because
 * `dateGroupLabel` already owns where a day ends and this must not disagree
 * with it by an hour.
 */
const RECENT_GROUPS: ReadonlySet<string> = new Set([COPY.today]);

/** A stable DOM id fragment for a group label. */
const slug = (label: string): string => label.toLowerCase().replace(/[^a-z0-9]+/g, '-');
