import { useEffect, useRef } from 'react';
import { on } from '../../../platform/tauri/events.js';
import type { TaskResourcePanelController } from './useTaskResourcePanel.js';

interface Options {
  threadId?: string;
  conversationId: string;
  controller: Pick<TaskResourcePanelController, 'openResource' | 'state'>;
}

export function useTaskAgentCanvas({ threadId, conversationId, controller }: Options) {
  const latest = useRef({ threadId, controller });
  latest.current = { threadId, controller };
  useEffect(() => {
    if (!threadId) return;
    let live = true;
    const subscription = on('studio://agent-opened', (event) => {
      if (!live || event.threadId !== threadId || latest.current.threadId !== threadId) return;
      const panel = latest.current.controller;
      if (panel.state.entries.some((entry) => entry.kind === 'canvas' && entry.resourceId === event.projectId)) return;
      panel.openResource({
        conversationId, workerId: null, generation: null, reportRevision: null,
        resource: { resourceId: event.projectId, kind: 'canvas', title: event.surface === 'editor' ? 'Video' : 'Canvas',
          state: event.draft ? 'draft' : 'saved', version: '' },
      });
    });
    return () => { live = false; void subscription.then((unsubscribe) => unsubscribe(), () => undefined); };
  }, [conversationId, threadId]);
}
