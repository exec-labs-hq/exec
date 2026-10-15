import { Frame, Trash2 } from 'lucide-react';
import type { StudioProjectListEntry } from '../../../../platform/tauri/studio/contracts.js';
import { formatTimeAgo } from '../../../../components/time-ago.js';
import { ChromeButton } from './ChromeButton.js';

const rowClass = 'flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left type-caption text-foreground transition-colors duration-(--duration-fast) interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent';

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

/** One dense row per canvas. A draft's trash button turns the row into an inline confirmation. */
export function CanvasPickerRows({ label, rows, openingSlug, onOpen, deletion }: CanvasPickerRowsProps) {
  return <ul aria-label={label} className="p-1">
    {rows.map(project => <li key={project.slug} className="flex items-center gap-1">
      {deletion?.confirming === project.slug
        ? <div role="group" aria-label={`Delete ${project.title}`} className="flex h-8 w-full items-center gap-2 px-2 type-caption text-foreground">
          <span className="min-w-0 flex-1 truncate">Delete "{project.title}"?</span>
          <ChromeButton tooltip="Keep the draft" onClick={() => deletion.onAsk(null)}>Cancel</ChromeButton>
          <ChromeButton tooltip="Delete the draft for good" onClick={() => deletion.onConfirm(project)}>Delete</ChromeButton>
        </div>
        : <>
          <button type="button" title={project.title} disabled={project.missing || !project.projectId || openingSlug !== null}
            onClick={() => onOpen(project)} className={`${rowClass} min-w-0 flex-1`}>
            <Frame size={14} aria-hidden className="shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate">{project.title}</span>
            {(project.missing || !project.projectId) && <span className="shrink-0 text-hint text-muted-foreground">Unavailable</span>}
            {openingSlug === project.slug && <span className="shrink-0 text-hint text-muted-foreground">Opening...</span>}
            {openingSlug !== project.slug && project.updatedAt && <span className="shrink-0 text-hint text-muted-foreground">{formatTimeAgo(project.updatedAt, Date.now())}</span>}
          </button>
          {deletion && project.projectId && <ChromeButton size="compact" aria-label={`Delete draft ${project.title}`} tooltip="Delete draft"
            disabled={openingSlug !== null} onClick={() => deletion.onAsk(project.slug)}><Trash2 size={14} /></ChromeButton>}
        </>}
    </li>)}
  </ul>;
}
