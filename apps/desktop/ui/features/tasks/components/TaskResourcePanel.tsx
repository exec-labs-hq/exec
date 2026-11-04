import { PANEL_COPY } from '../model/resource-panel-copy.js';
import type { PanelEntry } from '../model/resource-panel-types.js';
import type { TaskResourcePanelController } from '../runtime/useTaskResourcePanel.js';
import type { PanelInventoryItem } from '../model/resource-panel-ports.js';
import type { ResourceInventory } from '../runtime/useResourceInventory.js';
import { ResourceInventoryList } from './ResourceInventoryList.js';
import { ResourceTabStrip } from './ResourceTabStrip.js';

export interface ResourceViewerContext {
  readonly patchTab: TaskResourcePanelController['patchTab'];
  readonly closeResource: () => void;
}

export interface TaskResourcePanelProps {
  controller: TaskResourcePanelController;
  mode: 'docked' | 'replace';
  /** Renders the real viewer for a ready entry through the shared resource adapter. */
  renderViewer: (entry: PanelEntry, context: ResourceViewerContext) => React.ReactNode;
  inventory?: ResourceInventory;
  /** A lifecycle failure such as a window that would not open. */
  message?: string | null;
  onOpenInventoryItem?: (item: PanelInventoryItem) => void;
}

/** Escape hides the panel only when nothing inside it (menu, dialog, editor, field) consumes it. */
function escapeHides(event: React.KeyboardEvent): boolean {
  if (event.key !== 'Escape' || event.defaultPrevented) return false;
  const target = event.target as HTMLElement | null;
  return !target?.closest?.('[role="menu"],[role="dialog"],[role="alertdialog"],input,textarea,select,[contenteditable="true"],.cm-editor');
}

/** Owner-scoped viewer pane: one tab row and the active viewer, like the Projects workspace. Never a dialog or overlay. */
export function TaskResourcePanel({ controller, mode, renderViewer, inventory, onOpenInventoryItem, message }: TaskResourcePanelProps): React.JSX.Element {
  const { state } = controller;
  const active = state.entries.find((entry) => entry.key === state.activeKey) ?? null;
  const close = async (key: string) => {
    await controller.closeResource(key);
  };

  return (
    <aside aria-label="Task viewer" data-mode={mode}
      onKeyDown={(event) => { if (escapeHides(event)) { event.stopPropagation(); controller.hide(); } }}
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background">
      <ResourceTabStrip entries={state.entries} activeKey={state.activeKey} mode={mode} onSelect={controller.select}
        onClose={(key) => void close(key)} onHide={controller.hide} />
      {state.notice === 'limit' && <p role="status" className="px-3 py-2 type-caption text-muted-foreground">{PANEL_COPY.limit}</p>}
      {message && <p role="alert" className="px-3 py-2 type-caption text-danger">{message}</p>}
      {controller.closeFailure && <p role="alert" className="px-3 py-2 type-caption text-danger">{PANEL_COPY.closeFailed}</p>}
      <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden" data-resource-viewer={active?.key}>
        {!active && (inventory && onOpenInventoryItem
          ? <ResourceInventoryList inventory={inventory} onOpen={onOpenInventoryItem} />
          : <p className="px-4 py-6 type-caption text-muted-foreground">{PANEL_COPY.empty}</p>)}
        {active?.status === 'checking' && <p role="status" className="px-4 py-6 type-caption text-muted-foreground">{PANEL_COPY.checking}</p>}
        {active?.status === 'unavailable' && (
          <div className="flex flex-col items-start gap-2 px-4 py-6">
            <p role="alert" className="type-caption text-muted-foreground">{active.reason === 'unsupported' ? PANEL_COPY.unsupported : active.reason === 'read_only' ? PANEL_COPY.readOnly : active.reason === 'browser_closed' ? PANEL_COPY.browserClosed : PANEL_COPY.unavailable}</p>
            <div className="flex gap-2">
              {active.canReopen && <button type="button" onClick={() => controller.reopenBrowser(active.key)}
                className="rounded-sm px-2 py-1 type-caption interactive-surface focus-visible:ring-2 focus-visible:ring-ring">Open saved address</button>}
              <button type="button" onClick={() => controller.retry(active.key)} className="rounded-sm px-2 py-1 type-caption interactive-surface focus-visible:ring-2 focus-visible:ring-ring">Try again</button>
              <button type="button" onClick={() => void close(active.key)} className="rounded-sm px-2 py-1 type-caption interactive-surface focus-visible:ring-2 focus-visible:ring-ring">Close</button>
            </div>
          </div>
        )}
        {active?.status === 'ready' && active.tab && (
          <div key={active.key} className="h-full min-h-0 min-w-0">
            {renderViewer(active, { patchTab: controller.patchTab, closeResource: () => void close(active.key) })}
          </div>
        )}
      </div>
    </aside>
  );
}
