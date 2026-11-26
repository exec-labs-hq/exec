import { useEffect, useRef } from 'react';
import { findArtifactTab } from '../../../entities/workspace-tab/model/artifact-tabs.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { on } from '../../../platform/tauri/events.js';
import type { EventPayloadMap } from '../../../platform/tauri/event-contract.js';
import type { ArtifactTabCommands } from '../model/contracts.js';
import { notifyArtifactChange } from './artifact-changes.js';

interface Options {
  activeThreadId: string | null;
  workspaceTabsRef: { current: WorkspaceTabsState };
  openArtifactTab: ArtifactTabCommands['openArtifactTab'];
  onRenamed: (event: EventPayloadMap['artifact://renamed']) => void;
}

/**
 * When an agent creates or opens an artifact via `artifact_open`, show it beside
 * the chat so the person watches the HTML dashboard being built live, and notify
 * thread subscribers whenever native reports an artifact open or content update.
 */
export function useAgentOpenedArtifact(options: Options): void {
  const latest = useRef(options);
  latest.current = options;

  useEffect(() => {
    let mounted = true;
    const stops: Array<() => void> = [];
    const register = (promise: Promise<() => void>): void => {
      void promise.then((unlisten) => {
        if (mounted) stops.push(unlisten);
        else unlisten();
      });
    };
    register(
      on('artifact://agent-opened', ({ artifactId, slug, threadId, draft }) => {
        notifyArtifactChange(threadId);
        const { activeThreadId, workspaceTabsRef, openArtifactTab } = latest.current;
        if (threadId !== activeThreadId) return;
        if (!findArtifactTab(workspaceTabsRef.current, threadId, artifactId)) {
          void openArtifactTab(slug, artifactId, draft);
        }
      }),
    );
    register(
      on('artifact://updated', ({ threadId }) => {
        notifyArtifactChange(threadId);
      }),
    );
    register(on('artifact://renamed', (event) => {
      latest.current.onRenamed(event);
      notifyArtifactChange(event.threadId);
    }));
    return () => {
      mounted = false;
      for (const stop of stops) stop();
    };
  }, []);
}
