import { ErrorNotice } from '../../../components/ErrorNotice.js';
import type { ResourceCreateActions } from '../../../components/menu/ResourceCreateRows.js';
import { PANEL_COPY } from '../model/resource-panel-copy.js';
import type { PanelEntry } from '../model/resource-panel-types.js';
import type { TaskResourcePanelController } from '../runtime/useTaskResourcePanel.js';
import type { PanelInventoryItem } from '../model/resource-panel-ports.js';
import type { ResourceInventory } from '../runtime/useResourceInventory.js';
import { EMPTY_OVERVIEW, type PersonalOverview } from '../model/personal-overview.js';
import { ResourceTabStrip } from './ResourceTabStrip.js';
import { TaskOverview } from './TaskOverview.js';

export interface ResourceViewerContext {
  readonly patchTab: TaskResourcePanelController['patchTab'];
  readonly closeResource: () => void;
}

export interface TaskResourcePanelProps {
  controller: TaskResourcePanelController;
  mode: 'docked' | 'replace';
  keepOverviewOpenOnBack?: boolean;
  /** Renders the real viewer for a ready entry through the shared resource adapter. */
  renderViewer: (entry: PanelEntry, context: ResourceViewerContext) => React.ReactNode;
  inventory?: ResourceInventory;
  overview?: PersonalOverview;
  /** Brings a worker's row into view in the chat. */
  onFocusWork?: (workerId: string) => void;
  /** A lifecycle failure such as a window that would not open. */
  message?: string | null;
  createActions?: ResourceCreateActions;
  onOpenInventoryItem?: (item: PanelInventoryItem) => void;
  /** Returns undefined for entries that cannot open in their own window. */
  getDetach?: (entry: PanelEntry) => (() => void) | undefined;
  /** Brings a detached resource home; used instead of closing it while its window is open. */
  onReturnDetached?: (key: string) => void;
}

/** Escape hides the panel only when nothing inside it (menu, dialog, editor, field) consumes it. */
function escapeHides(event: React.KeyboardEvent): boolean {
  if (event.key !== 'Escape' || event.defaultPrevented) return false;
  const target = event.target as HTMLElement | null;
  return !target?.closest?.('[role="menu"],[role="dialog"],[role="alertdialog"],input,textarea,select,[contenteditable="true"],.cm-editor');
}

/** Owner-scoped viewer pane: one tab row and the active viewer, like the Projects workspace. Never a dialog or overlay. */
export function TaskResourcePanel({ controller, mode, keepOverviewOpenOnBack, renderViewer, inventory, overview = EMPTY_OVERVIEW, onFocusWork, onOpenInventoryItem, createActions, message, getDetach, onReturnDetached }: TaskResourcePanelProps): React.JSX.Element {
  const { state } = controller;
  const active = state.entries.find((entry) => entry.key === state.activeKey) ?? null;
  const close = async (key: string) => {
    const detached = state.entries.find((entry) => entry.key === key)?.tab?.detachedWindow;
    if (detached && onReturnDetached) { onReturnDetached(detached); return; }
    await controller.closeResource(key);
  };

  return (
    <aside aria-label="Bot viewer" data-mode={mode}
      onKeyDown={(event) => { if (escapeHides(event)) { event.stopPropagation(); controller.hide(); } }}
      className={'flex h-full min-h-0 min-w-0 flex-1 flex-col ' + (active ? 'bg-background' : 'p-2 pl-0')}>
      {!active && <TaskOverview overview={overview} inventory={inventory} mode={mode} onFocusWork={(id) => { onFocusWork?.(id); if (mode === 'replace') controller.hide(); }}
        createActions={createActions} onOpenInventoryItem={onOpenInventoryItem} onHide={controller.hide} />}
      {active && <ResourceTabStrip entries={state.entries} activeKey={state.activeKey} mode={mode} onSelect={controller.select}
        createActions={createActions} getDetach={getDetach} onClose={(key) => void close(key)} onHide={() => { controller.showOverview(); if (mode === 'replace' && !keepOverviewOpenOnBack) controller.hide(); }} />}
      {state.notice === 'limit' && <p role="status" className="px-3 py-2 type-caption text-muted-foreground">{PANEL_COPY.limit}</p>}
      {message && <ErrorNotice title={message} />}
      {controller.closeFailure && <ErrorNotice title={PANEL_COPY.closeFailed} />}
      {active && <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden" data-resource-viewer={active.key}>
        {active.status === 'checking' && <p role="status" className="px-4 py-6 type-caption text-muted-foreground">{PANEL_COPY.checking}</p>}
        {active.status === 'unavailable' && (
          <div className="flex flex-col items-start gap-2 px-4 py-6">
            <p className="type-caption text-muted-foreground">{active.reason === 'unsupported' ? PANEL_COPY.unsupported : active.reason === 'read_only' ? PANEL_COPY.readOnly : active.reason === 'browser_closed' ? PANEL_COPY.browserClosed : PANEL_COPY.unavailable}</p>
            <div className="flex gap-2">
              {active.canReopen && <button type="button" onClick={() => controller.reopenBrowser(active.key)}
                className="rounded-sm px-2 py-1 type-caption interactive-surface focus-visible:ring-2 focus-visible:ring-ring">Open saved address</button>}
              <button type="button" onClick={() => controller.retry(active.key)} className="rounded-sm px-2 py-1 type-caption interactive-surface focus-visible:ring-2 focus-visible:ring-ring">Try again</button>
              <button type="button" onClick={() => void close(active.key)} className="rounded-sm px-2 py-1 type-caption interactive-surface focus-visible:ring-2 focus-visible:ring-ring">Close</button>
            </div>
          </div>
        )}
        {active.status === 'ready' && active.tab && (
          <div key={active.key} className="h-full min-h-0 min-w-0">
            {renderViewer(active, { patchTab: controller.patchTab, closeResource: () => void close(active.key) })}
          </div>
        )}
      </div>}
    </aside>
  );
}
