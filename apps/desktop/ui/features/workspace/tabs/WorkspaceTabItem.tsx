import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import type { KeyboardEvent, MouseEvent } from 'react';

import { DetachGlyph, EndGlyph, PinGlyph } from '../../../components/icons/index.js';
import { TopChromeRow } from '../../../components/layout/TopChromeRow.js';

export interface WorkspaceTabItemProps {
  title: string;
  active: boolean;
  /** The full accessible name, which carries kind, unsaved and error state. */
  ariaLabel: string;
  icon: React.ReactNode;
  editing?: boolean;
  hasErrors?: boolean;
  dirty?: boolean;
  agentOwned?: boolean;
  pinned?: boolean;
  contextLabel?: string | null;
  delegated?: boolean;
  working?: boolean;
  accessory?: React.ReactNode;
  containerRef?: (node: HTMLDivElement | null) => void;
  buttonRef?: (node: HTMLButtonElement | null) => void;
  onActivate: () => void;
  onKeyDown?: (event: KeyboardEvent) => void;
  onContextMenu?: (event: MouseEvent) => void;
  onClose: () => void;
  /** Moves this tab into its own window. Omitted when the tab cannot be detached. */
  onDetach?: () => void;
}

/** The workspace strip's one tab: underline selection and the shared Close tab control. Purely presentational. */
export function WorkspaceTabItem({
  title, active, ariaLabel, icon, editing = false, hasErrors = false, dirty = false, agentOwned = false, pinned = false,
  contextLabel = null, delegated = false, working = false, accessory = null, containerRef, buttonRef, onActivate, onKeyDown, onContextMenu, onClose, onDetach,
}: WorkspaceTabItemProps): React.JSX.Element {
  return (
    <div
      ref={containerRef}
      data-active={active ? 'true' : undefined}
      className={
        'group/tab relative mx-0.5 flex shrink-0 select-none items-stretch ' +
        (accessory ? 'max-w-[248px] ' : 'max-w-[204px] ') +
        (hasErrors ? 'text-destructive' : active ? 'text-foreground' : 'text-muted-foreground')
      }
    >
      <button
        ref={buttonRef}
        type="button"
        role="tab"
        aria-selected={active}
        aria-label={ariaLabel}
        tabIndex={editing ? -1 : active ? 0 : -1}
        onClick={onActivate}
        onKeyDown={onKeyDown}
        onContextMenu={onContextMenu}
        className={
          'flex min-w-0 flex-1 select-none items-center py-0 pl-2 pr-1 text-left outline-none ' +
          'focus:outline-none focus-visible:outline-none focus-visible:bg-accent ' +
          (editing ? 'pointer-events-none opacity-0' : '')
        }
      >
        <span className="flex min-w-0 flex-1 items-center gap-1 type-hint normal-case tracking-normal">
          {icon}
          {agentOwned ? (
            <span aria-hidden="true" title="An agent is editing this document" className="mr-1 h-1.5 w-1.5 shrink-0 animate-pulse rounded-pill bg-agent" />
          ) : dirty && (
            <span className="mr-1 text-primary" aria-label="Unsaved">●</span>
          )}
          <span className="min-w-0 truncate">{title}</span>
          {pinned && (
            <span aria-label="Pinned tab" className="shrink-0 text-muted-foreground">
              <Icon icon={PinGlyph} size="xsm" color="inherit" />
            </span>
          )}
          {contextLabel && <span className="shrink-0 text-muted-foreground">[{contextLabel}]</span>}
        </span>
      </button>
      {!editing && (
        <span className="flex shrink-0 items-center gap-0.5 pr-1">
          {accessory}
          {onDetach && (
            <Tooltip content="Open in new window" hasHoverIndication={false}>
              <button
                type="button"
                aria-label={`Detach ${title}`}
                onClick={(event) => {
                  event.stopPropagation();
                  onDetach();
                }}
                className={
                  'flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground outline-none ' +
                  'transition-[opacity,color,background] duration-(--duration-fast) ' +
                  // Unlike Close, never shown just because the tab is active: hover or keyboard focus only.
                  'opacity-0 group-hover/tab:opacity-100 group-focus-within/tab:opacity-100 interactive-surface ' +
                  'hover:text-foreground focus-visible:bg-accent focus-visible:opacity-100 focus-visible:outline-none'
                }
              >
                <Icon icon={DetachGlyph} size="xsm" color="inherit" />
              </button>
            </Tooltip>
          )}
          <Tooltip content="Close tab" hasHoverIndication={false}>
            <button
              type="button"
              aria-label={`Close ${title}`}
              onClick={(event) => {
                event.stopPropagation();
                onClose();
              }}
              className={
                'flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground outline-none ' +
                'transition-[opacity,color,background] duration-(--duration-fast) ' +
                'group-hover/tab:opacity-100 group-focus-within/tab:opacity-100 group-data-[active=true]/tab:opacity-100 interactive-surface ' +
                'hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none ' +
                (active ? 'opacity-100' : 'opacity-0')
              }
            >
              <Icon icon={EndGlyph} size="xsm" color="inherit" />
            </button>
          </Tooltip>
        </span>
      )}
      <TabUnderline active={active} delegated={delegated} working={working} />
    </div>
  );
}

/** The tablist container shared by the workspace strip and the Task viewer row. */
export function WorkspaceTabListFrame({ label, children }: { label: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <div
      role="tablist"
      aria-label={label}
      className="flex min-w-0 flex-1 items-stretch overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      {children}
    </div>
  );
}

/** The strip row (height, hairline, surface). An empty strip drops its hairline and surface. */
export function WorkspaceTabStripFrame({ empty = false, leading = false, children, onMouseDown, onDoubleClick }: {
  empty?: boolean;
  leading?: boolean;
  children: React.ReactNode;
  /** Window drag on the strip background when it doubles as the title row. */
  onMouseDown?: React.MouseEventHandler<HTMLElement>;
  onDoubleClick?: React.MouseEventHandler<HTMLElement>;
}): React.JSX.Element {
  return (
    <TopChromeRow
      leading={leading}
      leadingClassName="workspace-tab-strip-leading"
      unbordered={empty}
      className={`items-stretch gap-1 pl-2 pr-1.5 ${empty ? 'bg-transparent' : 'bg-sidebar/55'}`}
      onMouseDown={onMouseDown}
      onDoubleClick={onDoubleClick}
    >
      {children}
    </TopChromeRow>
  );
}

/**
 * The tab's bottom edge indicates active focus or background agent activity.
 * - working: a travelling primary beam over a static base, indicating live progress.
 * - active: a solid foreground line indicating selection.
 * - delegated: a faint agent-toned resting line.
 * Other states and non-working tabs render nothing (relying on strip baseline).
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
