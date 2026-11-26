import { isDirtyTab } from './resource-panel-dirty.js';
import type { PanelEntry, PanelResourceKind } from './resource-panel-types.js';

export const RESOURCE_KIND_LABEL: Record<PanelResourceKind, string> = {
  file: 'File', document: 'Document', artifact: 'Artifact', canvas: 'Canvas', browser: 'Browser page',
};

/** Accessible tab name: kind, full title and save state. */
export function resourceTabLabel(entry: PanelEntry): string {
  const state = entry.status === 'unavailable' ? ', unavailable' : isDirtyTab(entry.tab) ? ', unsaved changes' : '';
  const kind = entry.tab?.kind === 'canvas' && entry.tab.surface === 'editor' ? 'Video' : RESOURCE_KIND_LABEL[entry.kind];
  return `${kind}: ${entry.title}${state}`;
}

export const PANEL_COPY = {
  empty: 'Open a result from the conversation to view it here.',
  checking: 'Opening...',
  unavailable: 'This result is no longer available. It may have moved or been removed.',
  unsupported: 'This result cannot be shown here yet. It is still saved in the task folder.',
  readOnly: 'This task is archived. Restore it to open this result in its editor.',
  browserClosed: 'The original page is closed. You can open its saved address in a new page.',
  inventoryFailed: 'Results could not be loaded. Try again.',
  limit: 'Close a resource with unsaved changes before opening another.',
  closeFailed: 'Could not close this resource. Try again.',
} as const;
