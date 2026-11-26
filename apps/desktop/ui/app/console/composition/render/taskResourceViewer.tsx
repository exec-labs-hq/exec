import { DetachedWindowPane } from '../../../../components/standalone-window/DetachedWindowPane.js';
import { WorkspaceResourceContentAdapter, isWorkspaceResourceTab } from '../../../../features/workspace/public.js';
import { clearTimelineAudioTarget, peekTimelineAudioTarget } from '../../../../features/studio/public.js';
import type { PanelEntry, TaskViewerContext } from '../../../../features/tasks/public.js';
import type { WorkspaceTab } from '../../../../entities/workspace-tab/model/state.js';
import type { PersonalResourceSaved } from '../../../../platform/tauri/personal-resources.js';

export interface TaskResourceViewerInput {
  worktreePath: string | null;
  navigate: (target: string) => void;
  openBrowserUrl: (url: string) => void;
  /** Fills the one personal composer without replacing an unsent draft. */
  onCompose: (text: string) => void;
  /** Native explicit save: owner, claim and the expected modifiedAt travel with it. Never a workspace path write. */
  save: (args: { resourceId: string; claim: PanelEntry['claim']; content: string; expectedModifiedAt: number; expectedSha256: string }) => Promise<PersonalResourceSaved>;
}

type Patch = (apply: (tab: WorkspaceTab) => WorkspaceTab) => void;

/**
 * Renders a personal resource through the same resource catalog the workspace uses.
 * Viewer state lives in the panel entry, so edits, saves and close never touch workspace tabs.
 */
export function renderTaskResourceViewer(input: TaskResourceViewerInput) {
  return (entry: PanelEntry, context: TaskViewerContext): React.JSX.Element => {
    const tab = entry.tab;
    if (!tab || !isWorkspaceResourceTab(tab) || !['edit', 'artifact', 'canvas', 'browser'].includes(tab.kind)) {
      return <p className="px-4 py-6 type-caption text-muted-foreground">This result cannot be shown here.</p>;
    }
    const detachedKey = tab.detachedWindow;
    if (detachedKey) return <DetachedWindowPane detail={tab.title} onReturn={() => context.lifecycle.detach.returnTab(detachedKey)} />;
    const patch: Patch = (apply) => context.patchTab(entry.key, apply);
    const merge = (fields: Record<string, unknown>) => patch((current) => ({ ...current, ...fields }) as WorkspaceTab);
    const { artifact, canvas } = context.lifecycle;
    const editableVideo = tab.kind === 'canvas' && tab.surface === 'editor' && !tab.readOnly;
    const saveText = async (content: string) => {
      if (tab.kind !== 'edit' || !tab.metadata || !tab.personalSha256 || tab.readOnly) throw new Error('This result cannot be saved here.');
      const result = await input.save({ resourceId: entry.resourceId, claim: entry.claim, content, expectedModifiedAt: tab.metadata.modifiedAt, expectedSha256: tab.personalSha256 });
      patch((current) => current.kind !== 'edit' ? current : {
        ...current, dirty: current.content !== content, savedContent: content, personalSha256: result.sha256,
        metadata: current.metadata ? { ...current.metadata, modifiedAt: result.modifiedAt, size: result.size } : null,
      });
    };
    return (
      <WorkspaceResourceContentAdapter
        tab={tab}
        isVisible={context.visible}
        taskBrowserPage
        worktreePath={input.worktreePath}
        bottomInset={0}
        agentOwnedDocumentId={null}
        onCompose={(text) => {
          if (tab.kind === 'canvas') {
            if (tab.readOnly) return;
            context.focusCanvasComposer?.(tab.projectId);
          }
          input.onCompose(text);
        }}
        onNavigate={input.navigate}
        onOpenBrowserUrl={input.openBrowserUrl}
        onBrowserPageChange={(_id, page) => merge({ url: page.url, title: page.title })}
        onEditDiagnosticsChange={(_tab, hasErrors) => merge({ hasErrors })}
        onEditChange={(edit, content) => merge({ content, dirty: content !== edit.savedContent })}
        onEditSave={async (edit) => { if (edit.content !== null) await saveText(edit.content); }}
        onActivateCanvas={canvas.activate}
        onCloseCanvas={canvas.close}
        onCanvasFocusPrompt={editableVideo ? () => {
          const target = peekTimelineAudioTarget(tab.projectId);
          if (!target) return;
          clearTimelineAudioTarget(tab.projectId);
          context.focusCanvasComposer?.(tab.projectId);
          const track = target.trackId ? ` on timeline track "${target.trackName ?? target.trackId}" (ID ${target.trackId})` : ' on the timeline';
          input.onCompose(`Generate ${target.kind}${track} starting at frame ${target.startFrame}.${target.prompt ? ` ${target.prompt}` : ''}`);
        } : undefined}
        onIsCanvasFocused={canvas.isFocused}
        onPopOutCanvas={canvas.popOut}
        onReturnCanvas={canvas.returnHere}
        onOpenCanvas={context.openCanvas ? async (_slug, projectId, isCurrent, draft, surface) => {
          if (!projectId || !isCurrent || !context.openCanvas) return null;
          return context.openCanvas(projectId, isCurrent, Boolean(draft), surface);
        } : undefined}
        onOpenArtifact={async (_slug, artifactId) => { if (!artifactId) return null; context.openLinked('artifact', artifactId, 'Artifact'); return artifactId; }}
        onRenameArtifact={artifact.rename}
        onSaveArtifactDraft={artifact.saveDraft}
        onDuplicateArtifact={artifact.duplicate}
        onSelectArtifactVersion={artifact.selectVersion}
        onRestoreArtifactVersion={artifact.restoreVersion}
      />
    );
  };
}
