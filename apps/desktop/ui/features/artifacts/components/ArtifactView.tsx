import { useEffect, useRef, useState } from 'react';
import { EmptyStateCard } from '../../../components/EmptyStateCard.js';
import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { LoadingIndicator } from '../../../components/LoadingIndicator.js';
import { useThemeMode } from '../../../components/AppTheme.js';
import type { ArtifactViewProps } from '../model/contracts.js';
import { isHistoricalVersion } from '../model/versions.js';
import { artifactNameRequests, useNameRequest } from '../runtime/name-requests.js';
import { useArtifactPage } from '../runtime/useArtifactPage.js';
import { useArtifactSession } from '../runtime/useArtifactSession.js';
import { ArtifactChrome } from './ArtifactChrome.js';
import { ArtifactEmptyState } from './ArtifactEmptyState.js';
import { ArtifactFileViewer } from './ArtifactFileViewer.js';
import { ArtifactOpenPicker } from './ArtifactOpenPicker.js';
import { ArtifactPage } from './ArtifactPage.js';
import { ArtifactStatusStrip } from './ArtifactStatusStrip.js';
import { RetiredLesson } from './RetiredLesson.js';

/**
 * The built-in Artifacts tab: a toolbar over the artifact's live page, which runs in its own
 * sandboxed native webview, with version history and a source viewer.
 */
export function ArtifactView({
  tab,
  onOpenArtifact,
  onCompose,
  onRenameArtifact,
  onSaveDraft,
  onDuplicate,
  onSelectVersion,
  onRestoreVersion,
  onOpenLink,
}: ArtifactViewProps): React.JSX.Element {
  const session = useArtifactSession(tab);
  const { mode } = useThemeMode();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const { snapshot, notify } = session;
  const lesson = session.status === 'ready' && snapshot?.kind === 'explanation';
  const hasContent = Boolean(snapshot?.pageToken) && !lesson;
  // The page exists only while it is shown: the source viewer takes its place.
  const page = useArtifactPage({
    artifactId: snapshot?.artifactId ?? null,
    token: hasContent && !selectedFile ? snapshot?.pageToken ?? null : null,
    revision: snapshot ? snapshot.servedVersionId ?? String(snapshot.currentVersion) : '',
    theme: mode,
    onOpenLink,
    notify,
    clearNotice: session.clearNoticeIf,
  });
  const refresh = () => {
    // A failed page open may have used an expired token; refresh its authority before retrying.
    session.clearNotice();
    void session.reload().then((loaded) => {
      if (loaded?.isCurrent()) page.reload(loaded.isCurrent);
    });
  };
  const nameRequest = useNameRequest(tab.id);
  // Naming the artifact answers the request, however the name was typed. Mounting must not clear one
  // that was raised before this view existed (a save started from another tab or the close dialog).
  const shownTitle = useRef(tab.title);
  useEffect(() => {
    if (shownTitle.current === tab.title) return;
    shownTitle.current = tab.title;
    artifactNameRequests.clear(tab.id);
  }, [tab.id, tab.title]);

  const report = (action: Promise<unknown> | undefined, failure: string) => {
    action?.catch(() => notify(failure));
  };
  const versions = snapshot?.versions ?? [];
  const loadedVersionId = snapshot?.servedVersionId ?? null;
  const historical = isHistoricalVersion(loadedVersionId, versions);
  // An Explanation is a lesson saved before lessons moved into the chat: it has no live page to show.
  const isEmpty = session.status === 'ready' && !hasContent && !lesson;
  const openPicker = onOpenArtifact ? () => setPickerOpen(true) : undefined;

  const readOnly = tab.readOnly === true;
  const errorNotice = session.notice?.kind === 'error' ? session.notice.message : null;
  const strip = (() => {
    if (session.notice?.kind === 'info') {
      return { message: session.notice.message, actions: [{ label: 'Dismiss', onClick: session.clearNotice }] };
    }
    if (historical && loadedVersionId && loadedVersionId === tab.versionId) {
      const versionId = loadedVersionId;
      return {
        message: `Viewing ${versionId}, an earlier version.`,
        actions: [
          ...(readOnly ? [] : [{ label: 'Restore this version', onClick: () => report(onRestoreVersion?.(tab.id, versionId), 'Could not restore this version.') }]),
          { label: 'Back to latest', onClick: () => onSelectVersion?.(tab.id, null) },
        ],
      };
    }
    return null;
  })();

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      {errorNotice && <ErrorNotice title={errorNotice} onDismiss={session.clearNotice} />}
      {!errorNotice && session.refreshFailed && (
        <ErrorNotice
          title="Could not refresh. Showing the last loaded version."
          action={{ label: 'Try again', onClick: () => void session.reload() }}
        />
      )}
      {session.status === 'failed' && (
        <ErrorNotice
          title="This artifact could not be loaded."
          description={tab.versionId ? 'The version you were viewing may no longer exist.' : 'Try loading it again.'}
          action={{ label: 'Try again', onClick: () => void session.reload() }}
          secondaryAction={tab.versionId ? { label: 'Show latest', onClick: () => onSelectVersion?.(tab.id, null) } : undefined}
        />
      )}
      <ArtifactChrome
        tab={{ ...tab, versionId: loadedVersionId }}
        snapshot={snapshot}
        hasContent={hasContent}
        selectedFile={selectedFile}
        onInspectFile={setSelectedFile}
        onSelectVersion={(versionId) => onSelectVersion?.(tab.id, versionId)}
        onRename={(title) => report(onRenameArtifact?.(tab.id, title), 'Could not rename this artifact.')}
        onSaveDraft={() => report(onSaveDraft?.(tab.id), 'Could not save this artifact. Try again.')}
        nameRequest={nameRequest}
        onDismissName={() => artifactNameRequests.clear(tab.id)}
        onDuplicate={onDuplicate && (() => report(onDuplicate(tab.id), 'Could not duplicate this artifact.'))}
        onReveal={() => void session.reveal()}
        onOpenPicker={openPicker}
        onReload={refresh}
        onPrint={page.print}
        onCopyPath={() => void session.copyPath()}
      />
      {strip && <ArtifactStatusStrip {...strip} />}

      {session.status === 'loading' && (
        <div className="flex flex-1 items-center justify-center">
          <LoadingIndicator label={`Loading ${tab.title}`} labelClassName="type-caption text-muted-foreground" />
        </div>
      )}
      {session.status === 'failed' && (
        <div className="flex flex-1 items-center justify-center p-6">
          <EmptyStateCard
            title="Artifact unavailable"
            description="Reload to try opening this artifact again."
            action={
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => void session.reload()} className="inline-flex h-7 items-center rounded-sm border border-border px-3 type-button text-foreground interactive-surface">
                  Try again
                </button>
                {tab.versionId && (
                  <button type="button" onClick={() => onSelectVersion?.(tab.id, null)} className="inline-flex h-7 items-center rounded-sm border border-border px-3 type-button text-foreground interactive-surface">
                    Show latest
                  </button>
                )}
              </div>
            }
          />
        </div>
      )}
      {isEmpty && <ArtifactEmptyState onOpenPicker={openPicker} onCompose={onCompose} />}
      {lesson && snapshot && !selectedFile && <RetiredLesson title={snapshot.title} />}
      {(hasContent || lesson) && snapshot && selectedFile && (
        <ArtifactFileViewer folder={snapshot.folder} path={selectedFile} readFile={session.readFile} onClose={() => setSelectedFile(null)} />
      )}
      {hasContent && !selectedFile && <ArtifactPage page={page} />}

      {pickerOpen && onOpenArtifact && (
        <ArtifactOpenPicker threadId={tab.threadId} onSelect={onOpenArtifact} onDismiss={() => setPickerOpen(false)} />
      )}
    </div>
  );
}
