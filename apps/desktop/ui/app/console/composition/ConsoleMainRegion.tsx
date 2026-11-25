import type { MouseEvent } from 'react';
import { isWindowDragInteractiveTarget } from '../../../components/layout/useWindowDragInteractions.js';
import { startWindowDragging, toggleWindowMaximize } from '../../../platform/tauri/window.js';
import { SystemStatusBanners } from '../shell/SystemStatusBanners.js';
import { ConsoleFeatureRoutes } from './ConsoleFeatureRoutes.js';
import { ConsoleHomeRegion } from './ConsoleHomeRegion.js';
import { ConsoleOverlayRegion } from './ConsoleOverlayRegion.js';
import { ConsoleWorkspaceCanvasRegion } from './ConsoleWorkspaceCanvasRegion.js';
import { ConsoleWorkspaceChromeRegion } from './ConsoleWorkspaceChromeRegion.js';
import type { ConsoleCompositionPorts } from './model/ports.js';

function canDragMainTopStrip(event: MouseEvent<HTMLElement>): boolean {
  if (event.button !== 0 || event.clientY >= 36 || isWindowDragInteractiveTarget(event.target)) {
    return false;
  }
  return event.currentTarget.ownerDocument.getElementById('root')?.dataset.titlebar === 'sidebar';
}

/** The center column stays mounted while route overlays select their surface. */
export function ConsoleMainRegion({ ports }: { ports: ConsoleCompositionPorts }): React.JSX.Element {
  return (
    <main
      id="content"
      className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-background"
      onMouseDown={(event) => {
        if (!canDragMainTopStrip(event)) return;
        if (event.detail === 2) {
          void toggleWindowMaximize();
        } else {
          void startWindowDragging();
        }
      }}
      onDoubleClick={(event) => {
        if (!canDragMainTopStrip(event)) return;
        void toggleWindowMaximize();
      }}
    >
      <SystemStatusBanners
        storageHealth={ports.root.storageHealth}
        audioHealth={ports.root.health.audio}
        coreHealth={ports.root.health.core}
        onRetryAudio={ports.root.voice.actions.retry}
      />
      <ConsoleWorkspaceChromeRegion ports={ports} />
      <ConsoleHomeRegion ports={ports} />
      <ConsoleWorkspaceCanvasRegion ports={ports} />
      <ConsoleFeatureRoutes ports={ports} />
      <ConsoleOverlayRegion ports={ports} />
    </main>
  );
}
