/**
 * Read-only center canvas for an opened workspace file.
 * Why: dynamic file tabs need an honest destination before repository file
 * loading/editing is implemented; showing sample content is limited to the
 * browser design harness and real files remain explicitly unavailable.
 * How it fits: HubApp resolves the active FileWorkspaceTab to a FileNode and
 * renders this beside the same dynamic tab strip used by chats.
 */
import { Icon } from '@astryxdesign/core/Icon';
import { FileGlyph } from '../shared/icons.js';
import type { FileNode } from './workspace-model.js';

export interface WorkspaceFileViewProps {
  path: string;
  file: FileNode | null;
}

/** Render file identity and optional read-only preview without implying edits save. */
export function WorkspaceFileView({ path, file }: WorkspaceFileViewProps): React.JSX.Element {
  return (
    <div className="mx-auto flex h-full w-full max-w-[980px] flex-col px-8 py-6">
      <header className="flex items-center gap-2 border-b border-border pb-3">
        <Icon icon={FileGlyph} size="sm" color="secondary" />
        <span className="min-w-0 truncate font-mono text-[12.5px] text-foreground">{path}</span>
        <span className="ml-auto text-[11px] text-muted-foreground">Read only</span>
      </header>
      {file?.content ? (
        <pre className="min-h-0 flex-1 overflow-auto py-5 font-mono text-[13px] leading-6 text-foreground">
          <code>{file.content}</code>
        </pre>
      ) : (
        <div className="flex min-h-0 flex-1 items-center justify-center text-center">
          <div>
            <p className="text-[14px] text-foreground">{file?.name ?? path}</p>
            <p className="mt-1 text-[12.5px] text-muted-foreground">
              File loading and editing are still in development.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
