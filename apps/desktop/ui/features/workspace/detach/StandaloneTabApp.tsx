import { useCallback, useEffect, useRef, useState, type SetStateAction } from 'react';

import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { StandaloneWindowFrame } from '../../../components/standalone-window/StandaloneWindowFrame.js';
import { showErrorToast } from '../../../components/toast.js';
import { updateArtifactTab, updateArtifactTitle } from '../../../entities/workspace-tab/model/artifact-tabs.js';
import { updateDiffTab } from '../../../entities/workspace-tab/model/diff-tabs.js';
import { updateEditTab } from '../../../entities/workspace-tab/model/file-tabs.js';
import { updateMarkdownTab } from '../../../entities/workspace-tab/model/markdown-tabs.js';
import { emptyWorkspaceTabs, type WorkspaceTab, type WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { artifactProjectRename, artifactProjectRestore } from '../../../platform/tauri/artifacts.js';
import { on } from '../../../platform/tauri/events.js';
import { writeWorkspaceFile } from '../../../platform/tauri/files/content.js';
import { useArtifactDraftCommands } from '../../artifacts/public.js';
import { MarkdownWideLayoutContext } from '../documents/markdown/public.js';
import { OrchestrationProvider } from '../../orchestration/public.js';
import { captureTerminalHandoff } from '../../terminal/public.js';
import { resumeHarnessSession } from '../../../platform/tauri/harness/sessions.js';
import { studioPopoutReturn } from '../../../platform/tauri/studio/popout.js';
import { WorkspaceTabContentAdapter } from '../components/WorkspaceTabContentAdapter.js';
import { useDocumentWriteRuntime } from '../documents/hooks/useDocumentWriteRuntime.js';
import { readStash, writeStash } from './model.js';
import { StandaloneChatComposer } from './StandaloneChatComposer.js';
import { useAdoptedTerminal } from './useAdoptedTerminal.js';

const noop = (): void => {};
const PERSIST_DELAY_MS = 500;

/**
 * A workspace tab in its own window. The tab arrives through the stash, edits stay local to this
 * window, and returning writes the latest tab back for the console to merge. Terminals and chats
 * read delegated-work state from the same provider the console wraps around them.
 */
/**
 * Terminals and documents are not helped by a very wide window: a centered column with a
 * gutter on each side reads as a page and keeps lines at a sensible length. Everything else
 * (chats, code, the rest) still fills the window.
 */
const READING_FRAME = 'absolute inset-y-0 left-1/2 w-[calc(100%-3rem)] max-w-[1120px] -translate-x-1/2 pb-4 pt-1';

export function StandaloneTabApp({ stashKey }: { stashKey: string }): React.JSX.Element {
  return (
    <OrchestrationProvider>
      {/* The window is all the document has, so a Markdown tab gets its outline beside it. */}
      <MarkdownWideLayoutContext.Provider value>
        <StandaloneTab stashKey={stashKey} />
      </MarkdownWideLayoutContext.Provider>
    </OrchestrationProvider>
  );
}

function StandaloneTab({ stashKey }: { stashKey: string }): React.JSX.Element {
  const [stash] = useState(() => readStash(stashKey));
  const [state, setState] = useState<WorkspaceTabsState>(
    () => (stash ? { tabs: [stash.tab], activeId: stash.tab.id } : emptyWorkspaceTabs()),
  );
  // The ref moves with every update, so a save that follows an edit reads the edit.
  const latest = useRef(state);
  const setTabs = useCallback((update: SetStateAction<WorkspaceTabsState>): void => {
    const next = typeof update === 'function' ? update(latest.current) : update;
    latest.current = next;
    setState(next);
  }, []);
  const threadIdRef = useRef<string | null>(stash && 'threadId' in stash.tab ? stash.tab.threadId ?? null : null);
  const documents = useDocumentWriteRuntime({
    actions: {
      activeThreadId: threadIdRef.current, activeThreadIdRef: threadIdRef, openThreadWorkspace: noop,
      setChangesVersion: noop, setFilesVersion: noop,
    },
    tabs: { current: latest, setCurrent: setTabs },
  });
  const [returnError, setReturnError] = useState<string | null>(null);
  const [chatState, setChatState] = useState('');
  const returning = useRef(false);
  const terminalReady = useAdoptedTerminal(stash);
  const [resume, setResume] = useState<'resuming' | 'failed' | undefined>();
  const draftTabs = useRef({ workspaceTabsRef: latest, setWorkspaceTabs: setTabs });
  const artifactDrafts = useArtifactDraftCommands(draftTabs, () => '');
  const tab: WorkspaceTab | undefined = state.tabs[0];

  const returnToWorkspace = useCallback(async (): Promise<void> => {
    if (returning.current) return;
    returning.current = true;
    const current = latest.current.tabs[0];
    if (current && stash) {
      try {
        // The process keeps running natively; the console only needs its id and what was drawn.
        const terminal = current.kind === 'terminal' ? await captureTerminalHandoff(current.threadId, current.slotId) : null;
        const { terminal: _given, ...base } = stash;
        writeStash(stashKey, { ...base, tab: current, ...(terminal ? { terminal } : {}) });
      } catch {
        returning.current = false;
        // Closing now would drop the edits, so the window stays until the person can try again.
        setReturnError('Your changes could not be handed back. Save the document, then try again.');
        return;
      }
    }
    setReturnError(null);
    await studioPopoutReturn().catch((error: unknown) => {
      returning.current = false;
      console.error('[tab-window] failed to return:', error);
      setReturnError("Couldn't return this tab to Exec Console. Try again.");
    });
  }, [stash, stashKey]);

  // Keep the stash current as the tab changes, so a window that closes without answering the
  // return request (a forced close, a crash) still hands the console what the person last had.
  // A terminal's screen is rebuilt from the stream the process keeps; its id is what has to survive.
  useEffect(() => {
    if (!stash) return undefined;
    const timer = window.setTimeout(() => {
      const current = state.tabs[0];
      // A return in progress writes the final stash itself, with the terminal's screen.
      if (!current || returning.current) return;
      const { terminal, ...base } = stash;
      try {
        writeStash(stashKey, { ...base, tab: current, ...(terminal ? { terminal: { wireId: terminal.wireId, screen: '', offset: null } } : {}) });
      } catch {
        // Too large to keep as a backup; returning on purpose still reports it.
      }
    }, PERSIST_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [state, stash, stashKey]);

  useEffect(() => {
    let mounted = true;
    const stops: Array<() => void> = [];
    const keep = (stop: () => void) => (mounted ? void stops.push(stop) : stop());
    void on('studio://popout-close-requested', () => void returnToWorkspace()).then(keep);
    void on('studio://retired', () => void studioPopoutReturn().catch(noop)).then(keep);
    return () => { mounted = false; stops.forEach((stop) => stop()); };
  }, [returnToWorkspace]);

  const hasArtifact = tab?.kind === 'artifact';
  useEffect(() => {
    if (!hasArtifact) return;
    let live = true;
    const registration = on('artifact://renamed', (event) => {
      if (live) setTabs(current => updateArtifactTitle(current, event));
    });
    return () => {
      live = false;
      void registration.then(stop => stop(), noop);
    };
  }, [hasArtifact, setTabs]);

  if (!tab || !stash) {
    return (
      <StandaloneWindowFrame
        title="Exec"
        onReturn={() => void studioPopoutReturn().catch(() => {
          showErrorToast("Couldn't return this tab to Exec Console. Try again.", 'tab-window:return');
        })}
      >
        <p className="px-4 py-6 type-caption text-muted-foreground">This tab is no longer available.</p>
      </StandaloneWindowFrame>
    );
  }
  // A terminal's view must not mount before its process has been handed to this window.
  if (!terminalReady) return <></>;
  const patch = setTabs;

  return (
    <StandaloneWindowFrame title={tab.title} onReturn={() => void returnToWorkspace()}>
      {returnError && (
        <ErrorNotice
          title="Couldn't return tab"
          description={returnError}
          action={{ label: 'Try again', onClick: returnToWorkspace }}
          onDismiss={() => setReturnError(null)}
        />
      )}
      {/* Absolute inside a flexed box: the content gets a definite size in any engine. */}
      <div className="relative min-h-0 flex-1">
        <div className={tab.kind === 'terminal' || tab.kind === 'markdown' ? READING_FRAME : 'absolute inset-0'}>
          <div className={tab.kind === 'terminal' ? 'h-full overflow-hidden rounded-card border border-border/70' : 'h-full'}>
          <WorkspaceTabContentAdapter
            tab={tab}
            worktreePath={stash.worktreePath}
            bottomInset={0}
            snapshots={{}}
            resumeState={resume}
            onReconnect={async (id) => {
              setResume('resuming');
              try { await resumeHarnessSession(id); setResume(undefined); } catch { setResume('failed'); }
            }}
            onStartNewChat={noop}
            onCloseConversation={() => void returnToWorkspace()}
            onOpenOutput={noop}
            onConversationStateChange={(_id, next) => setChatState(next)}
            onViewChanges={noop}
            onReviewChanges={noop}
            onMarkdownChange={(markdown, content) => patch((s) => updateMarkdownTab(s, markdown.id, { content }))}
            agentOwnedDocumentId={null}
            onMarkdownSave={documents.saveMarkdownDocument}
            onEditDiagnosticsChange={(edit, hasErrors) => patch((s) => updateEditTab(s, edit.path, { hasErrors }))}
            onEditChange={(edit, content) => patch((s) => updateEditTab(s, edit.path, { content, dirty: content !== edit.savedContent }))}
            onEditSave={async (edit) => {
              if (edit.content === null) return;
              const metadata = await writeWorkspaceFile(edit.path, edit.content, edit.metadata?.modifiedAt);
              patch((s) => updateEditTab(s, edit.path, { dirty: false, savedContent: edit.content, metadata }));
            }}
            onDiffModeChange={(diff, mode) => patch((s) => updateDiffTab(s, diff.path, { mode }))}
            onDiffChange={(diff, content) => patch((s) => updateDiffTab(s, diff.path, { content, dirty: content !== diff.savedContent }))}
            onDiffSave={async (diff) => {
              if (diff.content === null || diff.mode !== 'edit') return;
              await writeWorkspaceFile(diff.path, diff.content);
              patch((s) => updateDiffTab(s, diff.path, { dirty: false, savedContent: diff.content }));
            }}
            onCloseTerminal={() => void returnToWorkspace()}
            onRenameArtifact={async (id, title) => {
              if (tab.kind !== 'artifact') return;
              const renamed = await artifactProjectRename({ thread_id: tab.threadId, slug: tab.slug, title, draft: tab.draft });
              patch((s) => updateArtifactTab(s, id, { title: renamed.title }));
            }}
            onSaveArtifactDraft={(id, title) => artifactDrafts.saveArtifactDraft(id, title)}
            onSelectArtifactVersion={(id, versionId) => patch((s) => updateArtifactTab(s, id, { versionId }))}
            onRestoreArtifactVersion={async (id, versionId) => {
              if (tab.kind !== 'artifact') return;
              await artifactProjectRestore({ thread_id: tab.threadId, slug: tab.slug, version_id: versionId, draft: tab.draft });
              patch((s) => updateArtifactTab(s, id, { versionId: null }));
            }}
            onNavigate={noop}
          />
          </div>
        </div>
      </div>
      {tab.kind === 'chat' && tab.sessionId && (
        <StandaloneChatComposer
          tab={{ ...tab, sessionId: tab.sessionId }}
          working={chatState === 'working' || chatState === 'creating'}
          setTabs={setTabs}
          onSent={() => setResume(undefined)}
        />
      )}
    </StandaloneWindowFrame>
  );
}
