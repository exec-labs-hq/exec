import { FilePen, Frame, Trash2 } from 'lucide-react';
import type { StudioProjectListEntry } from '../../../../platform/tauri/studio/contracts.js';
import { formatTimeAgo } from '../../../../components/time-ago.js';
import { ChromeButton } from './ChromeButton.js';

const rowClass = 'flex min-h-14 w-full items-center gap-3 rounded-sm p-2 text-left type-caption text-foreground transition-colors duration-(--duration-fast) interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent';

export interface CanvasPickerRowsProps {
  label: string;
  rows: readonly StudioProjectListEntry[];
  openingSlug: string | null;
  onOpen: (project: StudioProjectListEntry) => void;
  /** Present for drafts only: they alone can be deleted, and only after a confirmation. */
  deletion?: {
    confirming: string | null;
    onAsk: (slug: string | null) => void;
    onConfirm: (project: StudioProjectListEntry) => void;
  };
}

/** A title and quiet metadata per canvas. Draft deletion keeps its inline confirmation. */
export function CanvasPickerRows({ label, rows, openingSlug, onOpen, deletion }: CanvasPickerRowsProps) {
  const ScopeIcon = deletion ? FilePen : Frame;
  return <ul aria-label={label} className="space-y-1">
    {rows.map(project => <li key={project.slug} className="flex items-center gap-1">
      {deletion?.confirming === project.slug
        ? <div role="group" aria-label={`Delete ${project.title}`} className="flex min-h-14 w-full items-center gap-2 px-2 type-caption text-foreground">
          <span className="min-w-0 flex-1 truncate">Delete "{project.title}"?</span>
          <ChromeButton tooltip="Keep the draft" onClick={() => deletion.onAsk(null)}>Cancel</ChromeButton>
          <ChromeButton tooltip="Delete the draft for good" onClick={() => deletion.onConfirm(project)}>Delete</ChromeButton>
        </div>
        : <>
          <button type="button" title={project.title} disabled={project.missing || !project.projectId || openingSlug !== null}
            onClick={() => onOpen(project)} className={`${rowClass} min-w-0 flex-1`}>
            <span className="flex size-8 shrink-0 items-center justify-center rounded-sm bg-muted text-muted-foreground">
              <ScopeIcon size={16} aria-hidden />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{project.title}</span>
              <span className="mt-0.5 flex items-center gap-2 type-micro text-muted-foreground">
                {(project.missing || !project.projectId) && <span>Unavailable</span>}
                {openingSlug === project.slug && <span>Opening...</span>}
                {openingSlug !== project.slug && project.updatedAt && <span>{formatTimeAgo(project.updatedAt, Date.now())}</span>}
              </span>
            </span>
          </button>
          {deletion && project.projectId && <ChromeButton size="compact" aria-label={`Delete draft ${project.title}`} tooltip="Delete draft"
            disabled={openingSlug !== null} onClick={() => deletion.onAsk(project.slug)}><Trash2 size={14} /></ChromeButton>}
        </>}
    </li>)}
  </ul>;
}
