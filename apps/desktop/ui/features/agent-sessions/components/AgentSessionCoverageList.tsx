import type { JSX, ReactNode } from 'react';
import { Icon } from '@astryxdesign/core/Icon';

import type { IntegrationCoverage } from '../../../entities/agent-session/model/contracts.js';
import { ChevronDownGlyph } from '../../../components/icons/index.js';
import { coverageCopy } from '../model/coverage.js';

const TEXT_BUTTON =
  'shrink-0 rounded-sm px-1.5 py-0.5 text-[12px] text-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted';

export interface AgentSessionCoverageListProps {
  coverage: readonly IntegrationCoverage[];
  expanded: boolean;
  onToggleExpanded: () => void;
  showAll: boolean;
  onToggleShowAll: () => void;
  renderAgentMark: (agentId: string) => ReactNode;
}

/**
 * Presents checked-agent coverage without owning expansion or visibility state.
 *
 * The pane keeps those state transitions so coverage remains coordinated with
 * the currently selected repository.
 */
export function AgentSessionCoverageList({
  coverage,
  expanded,
  onToggleExpanded,
  showAll,
  onToggleShowAll,
  renderAgentMark,
}: AgentSessionCoverageListProps): JSX.Element {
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
              {coverage.slice(0, 3).map((item) => renderAgentMark(item.integrationId))}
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
                  {renderAgentMark(item.integrationId)}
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
