import { useState } from 'react';
import { copyCanvasPath, duplicateCanvas, revealCanvas } from '../api/files.js';
import type { CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import { useCanvasFileOperation } from './useCanvasFileOperation.js';
import type { SaveOutcome } from './workspace-naming.js';

export const TITLE_ACTION_FAILED = 'That action could not finish. Try again.';
export const SAVE_FAILED = 'This canvas could not be saved. Try again.';

type Notice = { tone: 'info' | 'error'; text: string };

/** Native canvas actions behind the title menu. Paths never reach the UI; only fixed copy and a folder label do. */
export function useCanvasTitleActions(
  tab: CanvasWorkspaceTab,
  clientId: string,
  settle: () => Promise<void>,
  /** Saves an unsaved canvas into the worktree. `needs-name` is not a failure: the title is asking for a name. */
  publish: () => Promise<SaveOutcome>,
) {
  const files = useCanvasFileOperation(tab.projectId);
  const [local, setLocal] = useState<Notice | null>(null);
  const status = files.status;
  const fromOperation: Notice | null = status?.state === 'completed' && status.result.kind === 'duplicate_canvas'
    ? { tone: 'info', text: `Copied to ${status.result.dirLabel}` }
    : status?.state === 'failed' ? { tone: 'error', text: TITLE_ACTION_FAILED }
    : null;
  const run = async (work: () => Promise<unknown>, done?: string, failed = TITLE_ACTION_FAILED) => {
    setLocal(null);
    try {
      await work();
      if (done) setLocal({ tone: 'info', text: done });
    } catch {
      setLocal({ tone: 'error', text: failed });
    }
  };
  const identity = { thread_id: tab.threadId, slug: tab.slug };
  return {
    notice: local ?? fromOperation,
    save: () => run(async () => {
      if ((await publish()) === 'failed') throw new Error('save refused');
    }, undefined, SAVE_FAILED),
    reveal: () => run(() => revealCanvas(identity)),
    copyPath: () => run(() => copyCanvasPath(identity), 'Path copied'),
    duplicate: () => run(async () => {
      await settle();
      await files.start(() => duplicateCanvas({
        thread_id: tab.threadId,
        project_id: tab.projectId,
        client_id: clientId,
        title: `${tab.title} copy`.slice(0, 256),
      }));
    }),
  };
}
