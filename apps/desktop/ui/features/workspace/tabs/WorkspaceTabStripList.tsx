import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import type { KeyboardEvent, MutableRefObject, MouseEvent } from 'react';

import type { WorkspaceTab } from '../../../entities/workspace-tab/model/state.js';
import { EndGlyph, PinGlyph } from '../../../components/icons/index.js';
import type { IconManifest } from '../files/model/material-icons.js';
import { WorkspaceTabStripIcon } from './WorkspaceTabStripIcon.js';

interface WorkspaceTabStripListProps {
  tabs: WorkspaceTab[];
  activeId: string;
  editingTabId: string | null;
  agentOwnedTabId: string | null;
  /** Tabs whose agent is currently working, drawn as a living underline. */
  workingTabIds: ReadonlySet<string>;
  manifest: IconManifest | null;
  tabRefs: MutableRefObject<Map<string, HTMLButtonElement>>;
  tabContainerRefs: MutableRefObject<Map<string, HTMLDivElement>>;
  onActivate: (id: string) => void;
  onKeyDown: (event: KeyboardEvent, index: number) => void;
  onOpenContextMenu: (tab: WorkspaceTab, event: MouseEvent) => void;
  onClose: (id: string) => void;
  /** Per-tab chrome owned by another feature, such as the worker badge. */
  renderTabAccessory?: (tab: WorkspaceTab) => React.ReactNode;
}

/** The tablist remains purely visual while strip actions stay in its controller. */
export function WorkspaceTabStripList({
  tabs,
  activeId,
  editingTabId,
  agentOwnedTabId,
  workingTabIds,
  manifest,
  tabRefs,
  tabContainerRefs,
  onActivate,
  onKeyDown,
  onOpenContextMenu,
  onClose,
  renderTabAccessory,
}: WorkspaceTabStripListProps): React.JSX.Element {
  return (
    <div
      role="tablist"
      aria-label="Open chats and files"
      className="flex min-w-0 flex-1 items-stretch overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      {tabs.map((tab, index) => {
        const accessory = renderTabAccessory?.(tab) ?? null;
        const active = tab.id === activeId;
        const editing = tab.id === editingTabId;
        const agentOwned = tab.id === agentOwnedTabId;
        const working = workingTabIds.has(tab.id);
        // A delegated worker tab rests as a faint agent-toned line even when
        // inactive, so the family reads at a glance without a label.
        const delegated = (tab.kind === 'chat' || tab.kind === 'terminal') && tab.delegation !== undefined;
        const hasErrors = (tab.kind === 'edit' || tab.kind === 'diff') && tab.hasErrors;
        const contextLabel = tab.kind === 'diff'
          ? tab.reviewFinding ? 'Reviewed snapshot' : 'Working Tree'
          : tab.kind === 'review-finding' ? 'AI review' : null;
        const isReviewFinding = (tab.kind === 'diff' && tab.reviewFinding !== null)
          || tab.kind === 'review-finding';
        const visibleContextLabel = isReviewFinding ? null : contextLabel;
        // A Markdown draft counts as unsaved even when it is empty: it is not
        // on disk at all, and the dot is the only thing that says so.
        const dirty = tab.kind === 'markdown'
          ? tab.path === null || tab.content !== tab.savedContent
          : tab.kind === 'edit' || tab.kind === 'diff' ? tab.dirty : false;
        const typeLabel = tab.kind === 'chat'
          ? 'chat'
          : tab.kind === 'goal'
            ? 'goal'
          : tab.kind === 'diff'
            ? 'diff'
          : tab.kind === 'review-finding'
            ? 'review finding'
          : tab.kind === 'terminal'
            ? 'terminal'
          : tab.kind === 'markdown'
            ? 'markdown document'
            : 'file';
        return (
          <div
            key={tab.id}
            ref={(node) => {
              if (node) tabContainerRefs.current.set(tab.id, node);
              else tabContainerRefs.current.delete(tab.id);
            }}
            className={
              'group/tab relative flex min-w-[112px] shrink-0 select-none items-stretch ' +
              (accessory ? 'max-w-[248px] ' : 'max-w-[204px] ') +
              (hasErrors ? 'text-destructive' : active ? 'text-foreground' : 'text-muted-foreground')
            }
          >
            <button
              ref={(node) => {
                if (node) tabRefs.current.set(tab.id, node);
                else tabRefs.current.delete(tab.id);
              }}
              type="button"
              role="tab"
              aria-selected={active}
              aria-label={`${tab.title}${contextLabel ? ` [${contextLabel}]` : ''}, ${typeLabel}${agentOwned ? ', an agent is editing this document' : ''}${hasErrors ? ', contains errors' : ''}`}
              tabIndex={editing ? -1 : active ? 0 : -1}
              onClick={() => onActivate(tab.id)}
              onKeyDown={(event) => onKeyDown(event, index)}
              onContextMenu={(event) => onOpenContextMenu(tab, event)}
              className={
                'flex min-w-0 flex-1 select-none items-center py-0 pl-2 text-left outline-none ' +
                (accessory ? 'pr-16 ' : 'pr-8 ') +
                'hover:text-foreground focus:outline-none focus-visible:outline-none ' +
                (editing ? 'pointer-events-none opacity-0' : '')
              }
            >
              <span className="flex min-w-0 flex-1 items-center gap-1 type-hint normal-case tracking-normal">
                <WorkspaceTabStripIcon tab={tab} manifest={manifest} />
                {agentOwned ? (
                  <span aria-hidden="true" title="An agent is editing this document" className="mr-1 h-1.5 w-1.5 shrink-0 animate-pulse rounded-pill bg-agent" />
                ) : dirty && (
                  <span className="mr-1 text-primary" aria-label="Unsaved">●</span>
                )}
                <span className="min-w-0 truncate">{tab.title}</span>
                {tab.pinned && (
                  <span aria-label="Pinned tab" className="shrink-0 text-muted-foreground">
                    <Icon icon={PinGlyph} size="xsm" color="inherit" />
                  </span>
                )}
                {visibleContextLabel && <span className="shrink-0 text-muted-foreground">[{visibleContextLabel}]</span>}
              </span>
            </button>
            {!editing && accessory}
            {!editing && (
              <Tooltip content="Close tab" hasHoverIndication={false}>
                <button
                  type="button"
                  aria-label={`Close ${tab.title}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    onClose(tab.id);
                  }}
                  className={
                    'absolute right-1 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-sm text-muted-foreground ' +
                    'opacity-0 outline-none transition-[opacity,color,background] duration-(--duration-fast) ' +
                    'group-hover/tab:opacity-100 group-focus-within/tab:opacity-100 hover:bg-accent ' +
                    'hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none'
                  }
                >
                  <Icon icon={EndGlyph} size="xsm" color="inherit" />
                </button>
              </Tooltip>
            )}
            <TabUnderline active={active} delegated={delegated} working={working} />
          </div>
        );
      })}
    </div>
  );
}

/**
 * The tab's bottom edge, the one surface that says what a tab is and whether it
 * is alive. Colour is identity, motion is liveness:
 *   working  -> a travelling agent-toned beam over a faint static base (which
 *               also carries the state on colour when motion is reduced);
 *   active   -> a solid foreground line (unchanged from before);
 *   worker   -> a faint agent-toned resting line, no label needed;
 *   plain    -> nothing but the strip's own hairline.
 * Motion outranks active colour outranks worker colour, so a working tab always
 * shows it is alive whatever else is true of it.
 */
function TabUnderline({
  active,
  delegated,
  working,
}: {
  active: boolean;
  delegated: boolean;
  working: boolean;
}): React.JSX.Element | null {
  if (working) {
    return (
      <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-px overflow-hidden">
        <span className="absolute inset-0 bg-agent/50" />
        <span className="tab-work-sweep absolute inset-y-0 left-0 w-1/3 bg-agent" />
      </span>
    );
  }
  if (active) {
    return <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-px bg-foreground" />;
  }
  if (delegated) {
    return <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-px bg-agent/40" />;
  }
  return null;
}
