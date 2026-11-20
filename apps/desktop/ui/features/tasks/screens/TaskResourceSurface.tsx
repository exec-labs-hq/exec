import type { ResourceCreateActions } from '../../../components/menu/ResourceCreateRows.js';
import { useEffect, useState } from 'react';

import { TaskResourcePanel, type ResourceViewerContext } from '../components/TaskResourcePanel.js';
import type { PanelCloseGuard, PanelResourceResolverPort } from '../model/resource-panel-ports.js';
import type { PersonalOverview } from '../model/personal-overview.js';
import type { PanelEntry } from '../model/resource-panel-types.js';
import type { PanelLifecycle } from '../model/resource-panel-lifecycle.js';
import type { TaskResourcePanelController } from '../runtime/useTaskResourcePanel.js';
import type { PanelInventoryPort } from '../model/resource-panel-ports.js';
import { useResourceInventory } from '../runtime/useResourceInventory.js';
import { useTaskLeaveGuard } from '../runtime/useTaskLeaveGuard.js';
import { useTaskResourceLifecycle } from '../runtime/useTaskResourceLifecycle.js';

export type TaskViewerContext = ResourceViewerContext & {
  visible: boolean;
  lifecycle: PanelLifecycle;
  /** A viewer's linked resource (an artifact or canvas it points to) opens as an explicit panel Open. */
  openLinked: (kind: 'artifact' | 'canvas', resourceId: string, title: string) => void;
  focusCanvasComposer?: (projectId: string) => void;
  openCanvas?: (id: string, isCurrent: () => boolean, draft: boolean) => Promise<string | null>;
};

/** Inside the panel's Studio scope: wires the real close lifecycle and hands viewers their ports. */
export function TaskResourceSurface({ controller, conversationId, mode, visible, otherClose, inventoryPort, inventoryVersion, overview, onFocusWork, onMutate, onGuard, renderViewer, createActions, creationError, resolver, focusCanvasComposer }: {
  controller: TaskResourcePanelController;
  conversationId: string;
  mode: 'docked' | 'replace';
  visible: boolean;
  otherClose?: PanelCloseGuard;
  inventoryPort?: PanelInventoryPort;
  /** Changes when the chat sees a new result, which refreshes the file list. */
  inventoryVersion?: string;
  overview?: PersonalOverview;
  onFocusWork?: (workerId: string) => void;
  onMutate?: () => void;
  createActions?: ResourceCreateActions;
  creationError?: string | null;
  resolver?: PanelResourceResolverPort;
  focusCanvasComposer?: (projectId: string) => void;
  onGuard: (guard: PanelCloseGuard) => void;
  renderViewer: (entry: PanelEntry, context: TaskViewerContext) => React.ReactNode;
}): React.JSX.Element {
  const [message, setMessage] = useState<string | null>(null);
  const { lifecycle, closeGuard } = useTaskResourceLifecycle(controller, visible, otherClose, setMessage, onMutate);
  useTaskLeaveGuard(controller);
  const inventory = useResourceInventory(inventoryPort, visible, inventoryVersion);
  useEffect(() => { onGuard(closeGuard); }, [closeGuard, onGuard]);
  return (
    <TaskResourcePanel controller={controller} mode={mode} inventory={inventoryPort ? inventory : undefined} message={message ?? creationError} createActions={createActions}
      overview={overview} onFocusWork={onFocusWork}
      onOpenInventoryItem={(item) => controller.openResource({
        conversationId, workerId: item.claim?.workerId ?? null, generation: item.claim?.generation ?? null,
        reportRevision: item.claim?.reportRevision ?? null,
        resource: { resourceId: item.resourceId, kind: item.kind, title: item.title, version: item.version ?? '', state: item.state },
      })}
      renderViewer={(entry, context) => renderViewer(entry, {
        ...context, visible, lifecycle, focusCanvasComposer,
        openCanvas: async (id, isCurrent, draft) => {
          if (!isCurrent() || !resolver) return null;
          const resolved = await resolver.resolve({ conversationId, ref: { kind: 'canvas', workerId: null, resourceId: id }, claim: null });
          if (!isCurrent() || resolved.status !== 'ready' || resolved.tab.kind !== 'canvas'
            || resolved.tab.projectId !== id || (!draft && resolved.tab.draft === true)) return null;
          controller.adoptTab(resolved.tab, 'canvas', id);
          return resolved.tab.id;
        },
        openLinked: (kind, resourceId, title) => controller.openResource({
          conversationId, workerId: null, generation: null, reportRevision: null,
          resource: { resourceId, kind, title, version: '', state: 'saved' },
        }),
      })} />
  );
}
