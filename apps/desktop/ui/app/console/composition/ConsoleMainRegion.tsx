import { SystemStatusBanners } from '../shell/SystemStatusBanners.js';
import { ConsoleComposerRegion } from './ConsoleComposerRegion.js';
import { ConsoleFeatureRoutes } from './ConsoleFeatureRoutes.js';
import { ConsoleHomeRegion } from './ConsoleHomeRegion.js';
import { ConsoleOverlayRegion } from './ConsoleOverlayRegion.js';
import { ConsoleWorkspaceCanvasRegion } from './ConsoleWorkspaceCanvasRegion.js';
import { ConsoleWorkspaceChromeRegion } from './ConsoleWorkspaceChromeRegion.js';
import type { ConsoleCompositionPorts } from './model/ports.js';

/** The center column stays mounted while route overlays select their surface. */
export function ConsoleMainRegion({ ports }: { ports: ConsoleCompositionPorts }): React.JSX.Element {
  return (
    <main id="content" className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-background min-w-[min(100%,540px)]">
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
      <ConsoleComposerRegion ports={ports} />
    </main>
  );
}
