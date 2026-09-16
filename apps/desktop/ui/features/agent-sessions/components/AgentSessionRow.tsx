import type { JSX, ReactNode } from 'react';
import { Icon } from '@astryxdesign/core/Icon';

import type {
  AgentSessionReason,
  AgentSessionSummary,
} from '../../../entities/agent-session/model/contracts.js';
import { MoreGlyph } from '../../../components/icons/index.js';
import {
  AGENT_SESSIONS_COPY as COPY,
  actionFailureCopy,
  resumeStatusCopy,
  resumeUnavailableCopy,
} from '../model/copy.js';
import { updatedLabel } from '../model/dates.js';

export interface AgentSessionRowProps {
  session: AgentSessionSummary;
  selected: boolean;
  busy: boolean;
  failure: AgentSessionReason | null;
  onActivate: () => void;
  onContinue: () => void;
  onOpenMenu: (at: { x: number; y: number }, element: HTMLElement) => void;
  renderAgentMark: (agentId: string) => ReactNode;
}

/** Presents one compact catalog row without owning catalog or action state. */
export function AgentSessionRow({
  session,
  selected,
  busy,
  failure,
  onActivate,
  onContinue,
  onOpenMenu,
  renderAgentMark,
}: AgentSessionRowProps): JSX.Element {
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
          {renderAgentMark(session.agentId)}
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

/** A quiet inline marker for the few facts that differ between sessions. */
function Chip({ children }: { children: ReactNode }): JSX.Element {
  return (
    <span
      aria-hidden="true"
      className="max-w-[88px] shrink-0 truncate rounded-sm bg-muted px-1 py-px text-[10.5px] text-muted-foreground"
    >
      {children}
    </span>
  );
}
