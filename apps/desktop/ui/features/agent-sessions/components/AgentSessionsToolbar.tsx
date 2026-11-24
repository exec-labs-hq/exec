import type { JSX } from 'react';
import { Icon } from '@astryxdesign/core/Icon';

import type { AgentSessionReason } from '../../../entities/agent-session/model/contracts.js';
import {
  InfoGlyph,
  NewGlyph,
  RefreshGlyph,
} from '../../../components/icons/index.js';
import {
  AGENT_SESSIONS_COPY as COPY,
  partialNoticeCopy,
} from '../model/copy.js';
import { updatedLabel } from '../model/dates.js';

const ICON_BUTTON =
  'flex h-7 w-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:text-foreground disabled:pointer-events-none disabled:opacity-40';

const TEXT_BUTTON =
  'shrink-0 rounded-sm px-1.5 py-0.5 text-[12px] text-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface';

export interface AgentSessionsToolbarProps {
  repositoryId: string | null;
  threadId: string | null;
  initialLoading: boolean;
  refreshing: boolean;
  updatedAt: number | null;
  scope: 'current' | 'all';
  stale: boolean;
  partial: AgentSessionReason | null;
  onRefresh: () => void;
  onNewSession: () => void;
  onScopeChange: (scope: 'current' | 'all') => void;
}

/** Presents Agent Sessions status, scope selection, and retry affordances. */
export function AgentSessionsToolbar({
  repositoryId,
  threadId,
  initialLoading,
  refreshing,
  updatedAt,
  scope,
  stale,
  partial,
  onRefresh,
  onNewSession,
  onScopeChange,
}: AgentSessionsToolbarProps): JSX.Element {
  const status = statusLine(initialLoading, refreshing, updatedAt);
  const notice = stale
    ? COPY.refreshFailure
    : partial
      ? partialNoticeCopy(partial)
      : null;

  return (
    <>
      {/* No title here: the rail's own tab already names this destination, and
          a second heading would be chrome competing with itself. */}
      <header className="flex h-9 shrink-0 items-center gap-2 px-3">
        <p
          className="min-w-0 flex-1 truncate text-[11.5px] text-muted-foreground"
          role="status"
          aria-live="polite"
        >
          {status}
        </p>
        <button
          type="button"
          onClick={onRefresh}
          disabled={!repositoryId || refreshing || initialLoading}
          aria-label={COPY.refresh}
          aria-busy={refreshing}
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
            onClick={() => onScopeChange('current')}
            className={`flex-1 rounded-sm py-1 px-2 text-[11px] font-medium outline-none transition-all duration-(--duration-fast) ${
              scope === 'current'
                ? 'bg-background text-foreground shadow-inset-hairline'
                : 'text-muted-foreground interactive-surface hover:text-foreground'
            }`}
          >
            Current Project
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={scope === 'all'}
            onClick={() => onScopeChange('all')}
            className={`flex-1 rounded-sm py-1 px-2 text-[11px] font-medium outline-none transition-all duration-(--duration-fast) ${
              scope === 'all'
                ? 'bg-background text-foreground shadow-inset-hairline'
                : 'text-muted-foreground interactive-surface hover:text-foreground'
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
          <button type="button" onClick={onRefresh} className={TEXT_BUTTON}>
            {COPY.tryAgain}
          </button>
        </div>
      )}
    </>
  );
}

function statusLine(initialLoading: boolean, refreshing: boolean, updatedAt: number | null): string {
  if (initialLoading) return COPY.initialLoad;
  if (refreshing) return COPY.updating;
  if (updatedAt === null) return '';
  return `Updated ${updatedLabel(updatedAt)}`;
}
