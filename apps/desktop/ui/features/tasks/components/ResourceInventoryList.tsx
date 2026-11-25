import { Icon } from '@astryxdesign/core/Icon';

import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { ArtifactsGlyph, BrowserGlyph, CanvasGlyph, DocumentGlyph, FileGlyph, VideoEditorGlyph } from '../../../components/icons/index.js';
import { PANEL_COPY, RESOURCE_KIND_LABEL } from '../model/resource-panel-copy.js';
import type { PanelInventoryItem } from '../model/resource-panel-ports.js';
import type { ResourceInventory } from '../runtime/useResourceInventory.js';
import { OVERVIEW_ROW, OverviewSection } from './OverviewSection.js';

const ICON = { file: FileGlyph, document: DocumentGlyph, artifact: ArtifactsGlyph, canvas: CanvasGlyph, browser: BrowserGlyph };

const FAILED = ['failed', 'partial'];

/** Everything this task has produced, read from native. It refreshes itself, so there is nothing to press. */
export function ResourceInventoryList({ inventory, onOpen }: {
  inventory: ResourceInventory;
  onOpen: (item: PanelInventoryItem) => void;
}): React.JSX.Element | null {
  const failed = FAILED.includes(inventory.status);
  const loading = inventory.status === 'loading' || inventory.status === 'idle';
  if (inventory.items.length === 0 && !failed && !loading) return null;
  return (
    <OverviewSection title="Files" count={inventory.items.length > 0 ? inventory.items.length : undefined}>
      {inventory.items.length === 0 && loading && <p role="status" className="px-4 py-1.5 type-caption text-muted-foreground">Loading files...</p>}
      {inventory.items.map((item) => (
        <button key={`${item.kind}:${item.resourceId}`} type="button" onClick={() => onOpen(item)} title={`${item.surface === 'editor' ? 'Video' : RESOURCE_KIND_LABEL[item.kind]}: ${item.title}`}
          className={OVERVIEW_ROW}>
          <Icon icon={item.surface === 'editor' ? VideoEditorGlyph : ICON[item.kind]} size="xsm" color="inherit" />
          <span className="min-w-0 flex-1 truncate">{item.title}</span>
          {item.state === 'draft' && <span className="shrink-0 text-muted-foreground">Draft</span>}
        </button>
      ))}
      {failed && (
        <>
          <ErrorNotice
            title={PANEL_COPY.inventoryFailed}
            action={{ label: 'Try again', onClick: inventory.refresh }}
          />
          <div className="px-4 py-1.5">
            <button type="button" onClick={inventory.refresh} className="shrink-0 rounded-sm px-1.5 py-0.5 type-caption text-muted-foreground interactive-surface hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">Try again</button>
          </div>
        </>
      )}
      {inventory.truncated && <p role="status" className="px-4 py-1.5 type-caption text-muted-foreground">Showing the latest files. More may exist in this task.</p>}
    </OverviewSection>
  );
}
