import { Button } from '@astryxdesign/core/Button';
import { Icon, type IconType } from '@astryxdesign/core/Icon';
import { IconAction } from '../../../../components/IconAction.js';
import { ForgetGlyph } from '../../../../components/icons/index.js';
import { formatTimeAgo } from '../../../../components/time-ago.js';
import type { StudioProjectListEntry } from '../../../../platform/tauri/studio/contracts.js';

export interface CanvasPickerRowsProps {
  label: string;
  rows: readonly StudioProjectListEntry[];
  openingSlug: string | null;
  glyph: IconType;
  onOpen: (project: StudioProjectListEntry) => void;
  /** Present for drafts only: they alone can be deleted, and only after a confirmation. */
  deletion?: {
    confirming: string | null;
    onAsk: (slug: string | null) => void;
    onConfirm: (project: StudioProjectListEntry) => void;
  };
}

/** A title and quiet metadata per canvas. Draft deletion keeps its inline confirmation. */
export function CanvasPickerRows({ label, rows, openingSlug, glyph, onOpen, deletion }: CanvasPickerRowsProps) {
  return (
    <ul aria-label={label} className="overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline divide-rows">
      {rows.map((project) => {
        const confirming = deletion?.confirming === project.slug;
        const unavailable = project.missing || !project.projectId;
        const disabled = unavailable || openingSlug !== null;
        return (
          <li
            key={project.slug}
            className={`group relative flex items-center gap-3 px-3.5 py-2.5 transition-colors duration-(--duration-fast) ${
              !confirming && !disabled ? 'interactive-surface' : ''
            }`}
          >
            {confirming && deletion ? (
              <div role="group" aria-label={`Delete ${project.title}`} className="flex w-full items-center gap-2 py-0.5 type-caption text-foreground">
                <span className="min-w-0 flex-1 truncate">Delete "{project.title}"?</span>
                <Button label="Cancel" variant="ghost" size="sm" onClick={() => deletion.onAsk(null)} />
                <Button label="Delete" variant="destructive" size="sm" onClick={() => deletion.onConfirm(project)} />
              </div>
            ) : (
              <>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => onOpen(project)}
                  className="flex min-w-0 flex-1 items-center gap-3 text-left outline-none after:absolute after:inset-0 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring disabled:cursor-default"
                >
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-sm border border-border/60 bg-muted/50 text-muted-foreground">
                    <Icon icon={glyph} size="xsm" color="inherit" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={`block truncate type-caption font-semibold ${unavailable ? 'text-muted-foreground' : 'text-foreground'}`}>
                      {project.title}
                    </span>
                    <span className="mt-0.5 flex items-center gap-2 type-micro text-muted-foreground">
                      {unavailable && <span>Unavailable</span>}
                      {openingSlug === project.slug && <span>Opening...</span>}
                      {openingSlug !== project.slug && project.updatedAt && (
                        <time dateTime={project.updatedAt} className="tabular-nums">
                          {formatTimeAgo(project.updatedAt, Date.now())}
                        </time>
                      )}
                    </span>
                  </span>
                </button>
                {deletion && project.projectId && (
                  <IconAction
                    size="compact"
                    tone="danger"
                    label={`Delete draft ${project.title}`}
                    tooltip="Delete draft"
                    icon={ForgetGlyph}
                    disabled={openingSlug !== null}
                    onClick={() => deletion.onAsk(project.slug)}
                    className="relative z-10"
                  />
                )}
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}
