import { useCallback, type Dispatch, type SetStateAction } from 'react';

import { openMarkdownTab } from '../../../entities/workspace-tab/model/markdown-tabs.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { getFileMetadata, readWorkspaceFile } from '../../../platform/tauri/files/content.js';
import { resolveWorkspaceFileLink } from '../../../platform/tauri/files/entries.js';

export class PlanWorkspaceOpenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlanWorkspaceOpenError';
  }
}

export interface OpenPlanInWorkspacePorts {
  captureExplicitThreadAction: () => {
    current: () => boolean;
    recordThreadUse: (threadId: string) => Promise<void>;
  };
  activeThreadIdRef: { current: string | null };
  /** The active workspace's tabs. */
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
  /** Switch to a chat's workspace, restoring its saved tabs. */
  openThreadWorkspace: (threadId: string) => void;
  setRouteDirect: (route: string) => void;
}

/**
 * A file the plan drawer opens, named the way the board knows it and never as
 * a path: a plan file by folder and name, or a review report by file name.
 */
export type PlanFileTarget =
  | { threadId: string; folder: string; file: string }
  | { threadId: string; reviewFile: string };

function relativePath(target: PlanFileTarget): string {
  return 'reviewFile' in target
    ? `.exec/reviews/${target.reviewFile}`
    : `.exec/plans/${target.folder}/${target.file}`;
}

/**
 * Opens a plan or review file as an editable document in the center pane of the chat
 * whose worktree holds it.
 *
 * The file is resolved and read first, so a failure leaves the person where
 * they were. Only then does the workspace switch: the switch restores that
 * chat's saved tabs, and the plan tab is added on top of them.
 */
export function useOpenPlanInWorkspace({
  captureExplicitThreadAction,
  activeThreadIdRef,
  setWorkspaceTabs,
  openThreadWorkspace,
  setRouteDirect,
}: OpenPlanInWorkspacePorts): {
  openPlanInWorkspace: (target: PlanFileTarget, isCurrent?: () => boolean) => Promise<void>;
} {
  const openPlanInWorkspace = useCallback(async (
    target: PlanFileTarget,
    isCurrent?: () => boolean,
  ): Promise<void> => {
    const { threadId } = target;
    const intent = captureExplicitThreadAction();
    const active = (): boolean => intent.current() && (isCurrent?.() ?? true);
    const noun = 'reviewFile' in target ? 'review' : 'plan file';
    const entry = await resolveWorkspaceFileLink(threadId, relativePath(target));
    if (entry === null) throw new PlanWorkspaceOpenError(`That ${noun} is not in this plan's workspace.`);
    const metadata = await getFileMetadata(entry.path);
    if (metadata.mode !== 'editable') throw new PlanWorkspaceOpenError(`That ${noun} cannot be edited here.`);
    const { content } = await readWorkspaceFile(entry.path);
    if (!active()) return;
    try { await intent.recordThreadUse(threadId); }
    catch (error) { if (active()) throw error; return; }
    if (!active()) return;
    if (activeThreadIdRef.current === threadId) setRouteDirect('live');
    else openThreadWorkspace(threadId);
    setWorkspaceTabs((current) => openMarkdownTab(current, {
      path: entry.path,
      threadId,
      name: entry.name,
      content,
      metadata,
    }));
  }, [activeThreadIdRef, captureExplicitThreadAction, openThreadWorkspace, setRouteDirect, setWorkspaceTabs]);

  return { openPlanInWorkspace };
}
