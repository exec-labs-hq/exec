import { Button } from '@astryxdesign/core/Button';
import { useState } from 'react';

import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { IconAction } from '../../../components/IconAction.js';
import { useNow } from '../../../components/hooks/use-now.js';
import { OpenRefGlyph, XGlyph } from '../../../components/icons/index.js';
import { SideDrawer } from '../../../components/SideDrawer.js';
import type { PlanBoardItem } from '../model/plan-board.js';
import { OVERVIEW_TAB, REVIEWS_TAB, planEditorFile, planTabs } from '../model/plan-presentation.js';
import { usePlanFile } from '../runtime/usePlanFile.js';
import { PlanWorkspaceOpenError, type PlanFileTarget } from '../workspace/useOpenPlanInWorkspace.js';
import { PlanDrawerMeta } from './PlanDrawerMeta.js';
import { PlanDrawerNav } from './PlanDrawerNav.js';
import { PlanDrawerPane } from './PlanDrawerPane.js';

/**
 * A read-only side drawer for one plan: the plan's id and title with its actions,
 * a row of section tabs, and the scrolling section content. Nothing here edits a plan;
 * the editor action opens the file in the center pane of the chat whose
 * worktree holds it, which is how a person edits or approves a plan by hand.
 */
export function PlanDrawer({
  repositoryId,
  item,
  tab,
  onTabChange,
  onClose,
  onOpenChat,
  onOpenPlanFile,
}: {
  repositoryId: string;
  item: PlanBoardItem;
  tab: string;
  onTabChange: (tab: string) => void;
  onClose: () => void;
  onOpenChat: (threadId: string) => void;
  onOpenPlanFile: (target: PlanFileTarget) => Promise<void>;
}): React.JSX.Element {
  const tabs = planTabs(item);
  const active = tabs.some((entry) => entry.id === tab) ? tab : OVERVIEW_TAB;
  const activeFile = item.files.find((file) => file.name === active) ?? null;
  const file = usePlanFile(
    repositoryId,
    activeFile === null ? null : { folder: item.folder, file: activeFile.name, revision: activeFile.revision },
  );
  const nowMs = useNow(60_000);
  const [editor, setEditor] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });

  const workspaceThreadId = item.workspaceThreadId;
  const openInEditor = async (target: PlanFileTarget): Promise<void> => {
    setEditor({ busy: true, error: null });
    try {
      await onOpenPlanFile(target);
    } catch (error) {
      const message = error instanceof PlanWorkspaceOpenError
        ? error.message
        : "Couldn't open the file. Try again.";
      setEditor({ busy: false, error: message });
      return;
    }
    setEditor({ busy: false, error: null });
  };
  const selectTab = (id: string): void => {
    setEditor((current) => (current.error === null ? current : { ...current, error: null }));
    onTabChange(id);
  };
  const threadId = item.threadId;

  return (
    // Focus goes to the content region and is placed by the board, not restored by the drawer:
    // opening the chat or editor must not pull focus back to a card.
    <SideDrawer label={item.title} maxWidth={520} restoreFocus={false} onClose={onClose}>
      {/* The header and tabs stay put while the content scrolls, so switching tabs
          swaps the content, never the frame. */}
      {(close) => (
        <div className="flex h-full min-w-0 flex-col">
          <div className="flex shrink-0 items-start gap-4 px-6 pb-2 pt-5">
            <div className="min-w-0 flex-1">
              <PlanDrawerMeta item={item} />
              <h2 className="m-0 mt-1 line-clamp-2 text-[15px] font-medium leading-5 text-foreground" title={item.title}>{item.title}</h2>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {workspaceThreadId !== null && active !== REVIEWS_TAB && (
                <IconAction
                  label="Open in editor"
                  icon={OpenRefGlyph}
                  disabled={editor.busy}
                  onClick={() => void openInEditor({ threadId: workspaceThreadId, folder: item.folder, file: planEditorFile(item, active) })}
                />
              )}
              {threadId !== null && (
                <Button label="Open chat" variant="secondary" size="sm" onClick={() => onOpenChat(threadId)} />
              )}
              <IconAction label="Close" icon={XGlyph} onClick={close} hasTooltip={false} />
            </div>
          </div>
          <PlanDrawerNav tabs={tabs} active={active} onSelect={selectTab} />
          {editor.error !== null && (
            <ErrorNotice
              title={editor.error}
              onDismiss={() => setEditor((current) => ({ ...current, error: null }))}
            />
          )}
          <PlanDrawerPane
            repositoryId={repositoryId}
            item={item}
            active={active}
            activeFile={activeFile}
            file={file}
            nowMs={nowMs}
            editorBusy={editor.busy}
            onOpenReport={workspaceThreadId === null
              ? null
              : (report) => void openInEditor({ threadId: workspaceThreadId, reviewFile: report.file })}
          />
        </div>
      )}
    </SideDrawer>
  );
}
