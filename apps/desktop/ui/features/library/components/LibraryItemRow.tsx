import { Icon, type IconType } from '@astryxdesign/core/Icon';
import { SemanticToken } from '../../../components/SemanticToken.js';
import {
  ArtifactsGlyph,
  BrainstormModeGlyph,
  CanvasGlyph,
  ChevronRightGlyph,
  CodeGlyph,
  DocumentGlyph,
  FolderGlyph,
} from '../../../components/icons/index.js';
import { isMarkdownFile, normalizeLibraryPath } from '../model/filter-items.js';
import { libraryItemName, resolveLibraryStateTokenTone, type LibraryItem } from '../model/types.js';

export function formatLibraryTime(timestamp: number): string | null {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return null;
  const milliseconds = timestamp < 1_000_000_000_000 ? timestamp * 1_000 : timestamp;
  const diffMinutes = Math.floor((Date.now() - milliseconds) / 60_000);
  if (diffMinutes < 1) return 'just now';
  if (diffMinutes < 60) return `${diffMinutes}m ago`;
  if (diffMinutes < 24 * 60) return `${Math.floor(diffMinutes / 60)}h ago`;
  return new Date(milliseconds).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function iconForLibraryItem(item: LibraryItem): IconType {
  if (item.kind === 'generation') return BrainstormModeGlyph;
  if (item.kind === 'artifact') return ArtifactsGlyph;
  if (item.kind === 'canvas') return CanvasGlyph;
  return isMarkdownFile(item) ? DocumentGlyph : CodeGlyph;
}

export function LibraryItemRow({
  item,
  contextLabel,
  contextIcon = FolderGlyph,
  opening,
  onOpen,
}: {
  item: LibraryItem;
  contextLabel?: string | null;
  contextIcon?: IconType;
  opening: boolean;
  onOpen: () => void;
}): React.JSX.Element {
  const pathText =
    normalizeLibraryPath(item.relativePath) ||
    (item.state === 'draft' ? 'Unsaved workspace draft' : 'Workspace item');
  const resourceLabel = item.kind === 'canvas' ? (item.surface === 'editor' ? 'Editor' : 'Canvas')
    : item.kind === 'artifact' ? 'Artifact' : null;
  const updated = formatLibraryTime(item.updatedAt);
  const stateLabel = item.state === 'draft' ? 'Draft' : 'Saved';
  const stateTone = resolveLibraryStateTokenTone(item.state);

  return (
    <button
      type="button"
      aria-label={`Open ${item.kind}: ${libraryItemName(item)}, ${item.state}`}
      disabled={opening}
      onClick={onOpen}
      className="group flex w-full items-center justify-between gap-3 border-b border-border px-3 py-2 text-left outline-none transition-colors duration-(--duration-fast) last:border-b-0 interactive-surface focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-wait disabled:opacity-60"
    >
      <span className="flex min-w-0 flex-1 items-center gap-2.5">
        <span className="flex size-7 shrink-0 items-center justify-center rounded-compact-control border border-border/50 bg-muted/40 text-muted-foreground transition-colors duration-(--duration-fast) group-hover:text-foreground">
          <Icon icon={iconForLibraryItem(item)} size="xsm" color="inherit" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate type-caption font-medium text-foreground">
            {libraryItemName(item)}
          </span>
          <span className="block truncate type-hint normal-case tracking-normal text-muted-foreground">
            {resourceLabel ?? (item.kind === 'generation' && item.state === 'draft'
              ? `Open source ${pathText.startsWith('editor/') || pathText.startsWith('.exec/editor/') ? 'video' : 'canvas'} - ${pathText}`
              : pathText)}
          </span>
        </span>
      </span>

      <span className="flex shrink-0 items-center gap-2">
        {contextLabel && (
          <span className="hidden sm:inline-flex">
            <SemanticToken
              tone="neutral"
              icon={<Icon icon={contextIcon} size="xsm" color="inherit" />}
              label={contextLabel}
            />
          </span>
        )}
        {item.modified && (
          <span className="hidden sm:inline-flex">
            <SemanticToken tone={resolveLibraryStateTokenTone('modified')} label="Modified" />
          </span>
        )}
        <span className="inline-flex shrink-0">
          <SemanticToken tone={stateTone} label={stateLabel} />
        </span>
        {updated && (
          <span className="hidden w-14 text-right type-hint normal-case tracking-normal tabular-nums text-muted-foreground sm:inline">
            {opening ? 'Opening...' : updated}
          </span>
        )}
        <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground/60 transition-transform duration-(--duration-fast) group-hover:translate-x-0.5 group-hover:text-foreground">
          <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
        </span>
      </span>
    </button>
  );
}
