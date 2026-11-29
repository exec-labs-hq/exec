import { useEffect } from 'react';
import { CloudCheck, RotateCw, Save } from 'lucide-react';
import type { ArtifactWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import {
  extractHostIdFromId,
  isRemoteHostId,
  isRemoteQualifiedPath,
} from '../../../entities/ssh-host/public.js';
import type { ArtifactOpenSnapshot } from '../model/contracts.js';
import { useTitleEdit } from '../runtime/useTitleEdit.js';
import { ActionsMenu, FilesMenu, VersionsMenu } from './ArtifactMenus.js';
import { ArtifactNameHint } from './ArtifactNameHint.js';
import { ToolButton } from './ToolButton.js';

interface ArtifactChromeProps {
  tab: ArtifactWorkspaceTab;
  snapshot: ArtifactOpenSnapshot | null;
  hasContent: boolean;
  selectedFile: string | null;
  onInspectFile: (path: string | null) => void;
  onSelectVersion: (versionId: string | null) => void;
  onRename: (title: string) => void;
  onSaveDraft: () => void;
  /** Non-zero while a save is waiting for a name; each new request re-focuses the title. */
  nameRequest: number;
  onDismissName: () => void;
  onOpenPicker?: () => void;
  onDuplicate?: () => void;
  onReveal: () => void;
  onReload: () => void;
  onPrint: () => void;
  onCopyPath: () => void;
}

/** One small rounded group, the same shape as the Canvas title chip: 32 px tall around 28 px controls. */
const CHIP = 'flex h-8 min-w-0 items-center gap-0.5 rounded-card border border-border bg-card p-0.5';

/**
 * The artifact chrome: a title chip (name, actions, save state) on the left and a history chip
 * (versions, source) on the right. The tab strip already carries the artifact icon, so the chip does not repeat it.
 */
export function ArtifactChrome(props: ArtifactChromeProps): React.JSX.Element {
  const { tab, snapshot } = props;
  const title = useTitleEdit(tab.title, props.onRename);
  const { begin } = title;
  // Native granted view-only access: nothing here renames, saves or duplicates.
  const readOnly = tab.readOnly === true;
  useEffect(() => {
    // Only a new request starts editing; typing or a title change must not restart it.
    if (props.nameRequest > 0 && !readOnly) begin();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.nameRequest]);
  const hasHistory = (snapshot?.versions.length ?? 0) > 0 || (snapshot?.files.length ?? 0) > 0;
  const isRemote = isRemoteQualifiedPath(snapshot?.folder) || isRemoteHostId(extractHostIdFromId(tab.threadId));
  return (
    <div className="relative z-10 flex h-11 shrink-0 items-center justify-between gap-2 px-2">
      <div className={CHIP}>
        {title.editing ? (
          <input
            aria-label="Artifact title"
            value={title.draft}
            autoFocus
            maxLength={256}
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => title.setDraft(event.target.value)}
            onBlur={title.finish}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.currentTarget.blur();
              if (event.key === 'Escape') title.cancel();
            }}
            className="h-7 w-40 rounded-sm bg-muted px-2 type-button text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
          />
        ) : readOnly ? (
          <span className="h-7 max-w-44 truncate rounded-sm px-2 type-button leading-7 text-foreground">{tab.title}</span>
        ) : (
          <button
            type="button"
            title="Rename"
            onClick={title.begin}
            className="h-7 max-w-44 truncate rounded-sm px-2 type-button text-foreground transition-colors duration-(--duration-fast) interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
          >
            {tab.title}
          </button>
        )}
        <ActionsMenu
          hasContent={props.hasContent}
          isDraft={tab.draft === true}
          readOnly={readOnly}
          folderPath={snapshot?.folder ?? null}
          isRemote={isRemote}
          onRename={title.begin}
          onOpenPicker={props.onOpenPicker}
          onDuplicate={props.onDuplicate}
          onReveal={props.onReveal}
          onReload={props.onReload}
          onPrint={props.onPrint}
          onCopyPath={props.onCopyPath}
        />
        <ToolButton label="Refresh" onClick={props.onReload} disabled={!props.hasContent}>
          <RotateCw size={14} aria-hidden="true" />
        </ToolButton>
        {tab.draft && !readOnly ? (
          <ToolButton label="Save artifact" onClick={props.onSaveDraft}>
            <Save size={14} aria-hidden="true" />
          </ToolButton>
        ) : (
          <ToolButton label={readOnly ? 'View only' : 'Saved'} disabled>
            <CloudCheck size={14} aria-hidden="true" />
          </ToolButton>
        )}
      </div>
      {props.nameRequest > 0 && !readOnly && <ArtifactNameHint onDismiss={props.onDismissName} />}
      {hasHistory && (
        <div className={CHIP}>
          <VersionsMenu
            versions={snapshot?.versions ?? []}
            activeVersionId={snapshot?.activeVersionId ?? null}
            tabVersionId={tab.versionId}
            onSelect={props.onSelectVersion}
          />
          <FilesMenu files={snapshot?.files ?? []} selectedFile={props.selectedFile} onInspect={props.onInspectFile} />
        </div>
      )}
    </div>
  );
}
