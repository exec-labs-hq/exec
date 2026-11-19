import { useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { Minus } from 'lucide-react';
import {
  CheckGlyph,
  FileGlyph,
  NewGlyph,
  UndoGlyph,
} from '../../../../components/icons/index.js';
import type { ChangeEntry } from '../../../../entities/workspace/model/files.js';
import type {
  GitWorkspaceAction,
  GitWorkspaceFile,
} from '../../../../platform/tauri/git/source-control-types.js';
import { isUntracked, toChangeEntry } from '../model/files.js';
import { describeFileStatus, splitFilePath } from '../model/format.js';
import { ActionConfirmation } from './ConfirmAction.js';
import { CompactIconAction } from './SourceControlControls.js';

function statusTextTone(code: string, conflicted: boolean): string {
  if (conflicted) return 'text-danger';
  switch (code) {
    case 'A':
    case 'U':
      return 'text-success';
    case 'D':
      return 'text-danger';
    case 'R':
    case 'C':
      return 'text-primary';
    default:
      return 'text-warning';
  }
}

export function ChangedFileRow({
  file,
  staged,
  conflicted,
  busy,
  unsaved,
  showFolderHint,
  resolveFileIcon,
  onOpenChange,
  run,
}: {
  file: GitWorkspaceFile;
  staged: boolean;
  conflicted: boolean;
  busy: boolean;
  unsaved: boolean;
  showFolderHint: boolean;
  resolveFileIcon: (fileName: string) => string | null;
  onOpenChange: (file: ChangeEntry) => void;
  run: (action: GitWorkspaceAction) => Promise<boolean>;
}): React.JSX.Element {
  const [discarding, setDiscarding] = useState(false);
  const { name, directory } = splitFilePath(file.path);
  const parentFolder = directory ? (directory.split('/').at(-1) ?? directory) : '';
  const status = describeFileStatus(file, staged, conflicted);
  const iconSrc = resolveFileIcon(name);
  const action = conflicted ? 'Mark resolved' : staged ? 'Unstage' : 'Stage';
  const statsNote =
    file.additions > 0 || file.deletions > 0
      ? ` (+${file.additions} -${file.deletions})`
      : '';

  return (
    <div>
      <div className="group/row relative flex h-6 items-center gap-1.5 rounded-compact-control px-1.5 interactive-surface">
        <button
          type="button"
          title={`${file.path} · ${status.label}${statsNote}${unsaved ? ' · Save in editor before staging' : ''}`}
          onClick={() => onOpenChange(toChangeEntry(file))}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left outline-none focus-visible:underline"
        >
          {iconSrc ? (
            <img src={iconSrc} alt="" className="size-3.5 shrink-0" loading="lazy" decoding="async" />
          ) : (
            <span className="flex size-3.5 shrink-0 items-center justify-center text-muted-foreground">
              <Icon icon={FileGlyph} size="xsm" color="inherit" />
            </span>
          )}
          <span className="min-w-0 flex-1 truncate text-xs text-foreground/90">
            {name}
          </span>
          {showFolderHint && parentFolder && (
            <span className="max-w-16 shrink-0 truncate type-micro text-muted-foreground">
              {parentFolder}
            </span>
          )}
        </button>

        <div className="flex shrink-0 items-center gap-1 transition-opacity duration-(--duration-fast) group-hover/row:opacity-0 group-focus-within/row:opacity-0">
          {unsaved && (
            <span
              aria-label="Unsaved in editor"
              className="size-1.5 shrink-0 rounded-full bg-warning"
            />
          )}
          <span
            title={status.label}
            className={`w-3.5 shrink-0 text-right font-mono type-mono font-medium ${statusTextTone(status.code, conflicted)}`}
          >
            {status.code}
          </span>
        </div>

        <div className="pointer-events-none absolute right-0.5 top-1/2 flex -translate-y-1/2 items-center rounded-compact-control bg-sidebar/95 pl-0.5 opacity-0 transition-opacity duration-(--duration-fast) group-hover/row:pointer-events-auto group-hover/row:opacity-100 group-focus-within/row:pointer-events-auto group-focus-within/row:opacity-100">
          {!staged && !conflicted && !isUntracked(file) && (
            <CompactIconAction
              label={`Discard ${file.path}`}
              icon={UndoGlyph}
              disabled={busy || unsaved}
              onClick={() => setDiscarding(true)}
            />
          )}
          <CompactIconAction
            label={`${action} ${file.path}`}
            icon={conflicted ? CheckGlyph : staged ? Minus : NewGlyph}
            disabled={busy || (!staged && unsaved)}
            onClick={() => void run({ kind: staged ? 'unstage' : 'stage', paths: [file.path] })}
          />
        </div>
      </div>

      {file.previousPath && (
        <p className="truncate pb-0.5 pl-7 type-micro text-muted-foreground" title={file.previousPath}>
          Renamed from {file.previousPath}
        </p>
      )}
      {discarding && (
        <div className="px-1 pb-1">
          <ActionConfirmation
            label="Discard"
            description={`Discard unstaged edits to ${file.path}? Staged content is kept.`}
            disabled={busy || unsaved}
            onCancel={() => setDiscarding(false)}
            onConfirm={async () => {
              const ok = await run({ kind: 'discard', paths: [file.path] });
              if (ok) setDiscarding(false);
              return ok;
            }}
          />
        </div>
      )}
    </div>
  );
}
