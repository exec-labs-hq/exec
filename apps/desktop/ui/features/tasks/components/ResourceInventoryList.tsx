import { Icon } from '@astryxdesign/core/Icon';

import { ArtifactsGlyph, BrowserGlyph, CanvasGlyph, DocumentGlyph, FileGlyph } from '../../../components/icons/index.js';
import { PANEL_COPY, RESOURCE_KIND_LABEL } from '../model/resource-panel-copy.js';
import type { PanelInventoryItem } from '../model/resource-panel-ports.js';
import type { ResourceInventory } from '../runtime/useResourceInventory.js';

const ICON = { file: FileGlyph, document: DocumentGlyph, artifact: ArtifactsGlyph, canvas: CanvasGlyph, browser: BrowserGlyph };

/** Every result this chat has, from native, shown when no resource is selected. */
export function ResourceInventoryList({ inventory, onOpen }: {
  inventory: ResourceInventory;
  onOpen: (item: PanelInventoryItem) => void;
}): React.JSX.Element {
  return (
    <div className="flex min-h-0 flex-col overflow-y-auto">
      {inventory.items.length === 0 && (
        <p role="status" className="px-4 py-6 type-caption text-muted-foreground">
          {inventory.status === 'loading' ? PANEL_COPY.checking : ['failed', 'partial'].includes(inventory.status) ? PANEL_COPY.inventoryFailed : PANEL_COPY.empty}
        </p>
      )}
      {inventory.items.map((item) => (
        <button key={`${item.kind}:${item.resourceId}`} type="button" onClick={() => onOpen(item)}
          className="flex h-9 min-w-0 items-center gap-2 border-b border-border px-3 text-left type-caption interactive-surface focus-visible:ring-2 focus-visible:ring-ring">
          <Icon icon={ICON[item.kind]} size="xsm" color="inherit" />
          <span className="min-w-0 flex-1 truncate" title={item.title}>{item.title}</span>
          <span className="shrink-0 text-muted-foreground">{RESOURCE_KIND_LABEL[item.kind]}{item.state === 'draft' ? ' - draft' : ''}</span>
        </button>
      ))}
      {['failed', 'partial'].includes(inventory.status) && inventory.items.length > 0 && (
        <p role="alert" className="px-4 py-2 type-caption text-danger">{PANEL_COPY.inventoryFailed}</p>
      )}
      {inventory.truncated && <p role="status" className="px-4 py-2 type-caption text-muted-foreground">Showing the available results. More files may exist in this task.</p>}
      <button type="button" onClick={inventory.refresh}
        className="m-2 self-start rounded-sm px-2 py-1 type-caption interactive-surface focus-visible:ring-2 focus-visible:ring-ring">Refresh</button>
    </div>
  );
}
