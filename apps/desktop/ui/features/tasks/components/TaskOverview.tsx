import type { ResourceCreateActions } from '../../../components/menu/ResourceCreateRows.js';
import { TaskResourceCreateMenu } from './TaskResourceCreateMenu.js';
import { IconAction } from '../../../components/IconAction.js';
import { ChevronLeftGlyph } from '../../../components/icons/index.js';
import { HarnessIcon } from '../../agents/public.js';
import { SemanticToken } from '../../../components/SemanticToken.js';
import type { OverviewWork, PersonalOverview } from '../model/personal-overview.js';
import type { PanelInventoryItem } from '../model/resource-panel-ports.js';
import type { ResourceInventory } from '../runtime/useResourceInventory.js';
import { OVERVIEW_ROW, OverviewSection } from './OverviewSection.js';
import { ResourceInventoryList } from './ResourceInventoryList.js';

export const OVERVIEW_EMPTY = 'Delegated work and the files it produces appear here as the task goes.';

function indent(depth: number): React.CSSProperties {
  return { paddingLeft: 10 + depth * 12 };
}

/**
 * The task's own sidebar: what needs you, what is being worked on, and what has been made.
 * It reads the same projection as the chat and only ever points back into it.
 */
export function TaskOverview({ overview, inventory, mode, onFocusWork, onOpenInventoryItem, onHide, createActions }: {
  overview: PersonalOverview;
  inventory?: ResourceInventory;
  mode: 'docked' | 'replace';
  onFocusWork: (workerId: string) => void;
  createActions?: ResourceCreateActions;
  onOpenInventoryItem?: (item: PanelInventoryItem) => void;
  /** Hides the sidebar. Only the replace layout needs it, because the title bar toggle owns it otherwise. */
  onHide: () => void;
}): React.JSX.Element {
  // A worker waiting on the person leads the sidebar, so it is not listed a second time below.
  const asking = new Set(overview.needsYou.map((row) => row.workerId));
  const rest = overview.work.filter((row) => !asking.has(row.workerId));
  const hasFiles = inventory !== undefined && (inventory.items.length > 0 || inventory.status !== 'ready');
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-1.5">
      {mode === 'replace' && (
        <div className="pointer-events-auto flex shrink-0 items-center justify-between">
          <IconAction label="Back to chat" icon={ChevronLeftGlyph} onClick={onHide} />
          {createActions && <TaskResourceCreateMenu actions={createActions} />}
        </div>
      )}
      {/* One quiet card, like the reference: rounded, hairline border, only as tall as its content. */}
      <div className="pointer-events-auto flex max-h-full min-h-0 flex-col overflow-hidden rounded-card border border-border bg-card">
        <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
          {overview.needsYou.length > 0 && (
            <OverviewSection title="Needs you" count={overview.needsYou.length}>
              {overview.needsYou.map((row) => <AskRow key={row.workerId} row={row} onOpen={onFocusWork} />)}
            </OverviewSection>
          )}
          {rest.length > 0 && (
            <OverviewSection title="Workers" aside={overview.summary}>
              {rest.map((row) => (
                <button key={row.workerId} type="button" onClick={() => onFocusWork(row.workerId)} style={indent(row.depth)}
                  className={OVERVIEW_ROW} title={row.title}>
                  <HarnessIcon harnessId={row.harnessId ?? ''} label="" />
                  <span className="min-w-0 flex-1 truncate">{row.title}</span>
                  <SemanticToken label={row.label} tone={row.tone} />
                </button>
              ))}
            </OverviewSection>
          )}
          {inventory && onOpenInventoryItem && <ResourceInventoryList inventory={inventory} onOpen={onOpenInventoryItem} />}
          {overview.work.length === 0 && !hasFiles && <p className="px-4 py-3 type-caption text-muted-foreground">{OVERVIEW_EMPTY}</p>}
        </div>
      </div>
    </div>
  );
}

function AskRow({ row, onOpen }: { row: OverviewWork; onOpen: (workerId: string) => void }): React.JSX.Element {
  return (
    <button type="button" onClick={() => onOpen(row.workerId)} aria-label={`Answer ${row.title}`}
      className={`${OVERVIEW_ROW} flex-col items-stretch gap-0.5`}>
      <span className="flex min-w-0 items-center gap-2">
        <HarnessIcon harnessId={row.harnessId ?? ''} label="" />
        <span className="min-w-0 truncate" title={row.title}>{row.title}</span>
      </span>
      {row.ask && <span className="line-clamp-2 pl-[22px] text-muted-foreground">{row.ask}</span>}
    </button>
  );
}
