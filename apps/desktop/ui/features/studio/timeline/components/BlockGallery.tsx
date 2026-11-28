import { useMemo, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { getBlockPreviewUrl, type BlockBrand, type BlockMeta } from 'exec-video/blocks';
import type { Timeline } from 'exec-video/model';
import { IconAction } from '../../../../components/IconAction.js';
import {
  AgentGlyph,
  ChevronDownGlyph,
  LayersGlyph,
  NewGlyph,
  NoResultsGlyph,
  XGlyph,
} from '../../../../components/icons/index.js';
import type { TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';
import { ChromeButton } from '../../components/chrome/ChromeButton.js';
import { ASSETS_TRAY_WIDTH } from '../model/layout.js';
import {
  BLOCK_FAMILIES,
  buildInsertMotionBlockOps,
  filterMotionBlocks,
  type GalleryFamilyFilter,
} from '../model/motion-gallery.js';
import { LibraryEmptyState, LibrarySearch } from './LibraryPanel.js';

export interface BlockGalleryProps {
  readonly timeline: Timeline;
  readonly playheadFrame: number;
  readonly brand?: BlockBrand | undefined;
  readonly onDispatchOps: (ops: readonly TimelineEditOp[]) => void;
  readonly onClose?: () => void;
  readonly onCompose?: ((prompt: string) => void) | undefined;
}

const MOTION_AUTHORING_PROMPT = [
  'Create an original, editable multi-scene motion graphic from the brief below.',
  'Read exec-video-guide and original-motion.md. For a product film or reference-led brief, follow launch-film.md. Treat selected scenes or attached files as creative references.',
  'Plan one cue sheet for picture and sound. Build seekable scenes with editable controls. Use video_generate for the artwork, score, effects, and voice the brief calls for.',
  'Run video_motion_check on each motion clip, then video_timeline_verify and video_timeline_look on the cut. Fix errors and inspect frames on both sides of key transitions.',
  'If I ask for project files, save the reviewed cut with video_project_package and give me the folder name. Render an MP4 if requested.',
  '',
  'Creative brief: ',
].join('\n');

function BlockCard({ block, onInsert }: {
  readonly block: BlockMeta;
  readonly onInsert: (blockId: string) => void;
}) {
  const previewUrl = block.previewPending ? '' : getBlockPreviewUrl(block.id);
  return (
    <button
      type="button"
      data-block-id={block.id}
      data-insert-block={block.id}
      aria-label={`Add ${block.name} at playhead`}
      title={block.blurb}
      onClick={() => onInsert(block.id)}
      className="interactive-card group flex h-full w-full min-w-0 cursor-pointer flex-col overflow-hidden rounded-card border border-border bg-card/40 text-left shadow-inset-hairline outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      <div className="grid aspect-video w-full place-items-center overflow-hidden border-b border-border/60 bg-canvas-floor text-muted-foreground">
        {previewUrl ? (
          <img src={previewUrl} alt="" className="h-full w-full object-contain" loading="lazy" decoding="async" />
        ) : (
          <span aria-hidden="true" className="inline-flex">
            <Icon icon={LayersGlyph} size="sm" color="inherit" />
          </span>
        )}
      </div>
      <div className="flex w-full flex-1 flex-col justify-between gap-1 px-2.5 py-2">
        <span className="line-clamp-2 type-button font-semibold text-foreground">{block.name}</span>
        <div className="flex items-center justify-between text-muted-foreground">
          <span className="type-micro tabular-nums">{(block.defaultMs / 1000).toFixed(1)}s</span>
          <span aria-hidden="true" className="inline-flex transition-colors duration-(--duration-fast) group-hover:text-foreground group-focus-visible:text-foreground">
            <Icon icon={NewGlyph} size="xsm" color="inherit" />
          </span>
        </div>
      </div>
    </button>
  );
}

export function BlockGallery({
  timeline, playheadFrame, brand, onDispatchOps, onClose, onCompose,
}: BlockGalleryProps) {
  const [family, setFamily] = useState<GalleryFamilyFilter>('all');
  const [query, setQuery] = useState('');
  const blocks = useMemo(() => filterMotionBlocks(query, family), [query, family]);

  const handleInsert = (blockId: string) => {
    const ops = buildInsertMotionBlockOps({
      blockId, timeline, playheadFrame, ...(brand !== undefined ? { brand } : {}),
    });
    if (ops.length > 0) {
      onDispatchOps(ops);
      onClose?.();
    }
  };

  return (
    <section
      data-testid="timeline-block-gallery"
      aria-label="Motion block gallery"
      style={{ width: ASSETS_TRAY_WIDTH }}
      className="flex h-full shrink-0 flex-col overflow-hidden border-r border-border bg-canvas-panel select-none"
    >
      <header className="flex shrink-0 items-center justify-between gap-1 border-b border-border px-3 py-2">
        <h2 className="type-caption font-semibold text-foreground">Motion blocks</h2>
        {onClose && (
          <IconAction size="compact" label="Close motion gallery" icon={XGlyph} onClick={onClose} hasTooltip={false} />
        )}
      </header>

      <div className="shrink-0 space-y-2.5 px-3 pt-2.5 pb-2">
        {onCompose && (
          <ChromeButton
            tone="primary"
            className="w-full"
            onClick={() => {
              onClose?.();
              onCompose(MOTION_AUTHORING_PROMPT);
            }}
          >
            <Icon icon={AgentGlyph} size="xsm" color="inherit" /> Create with AI
          </ChromeButton>
        )}
        <LibrarySearch label="Search motion blocks" placeholder="Search blocks" value={query} onChange={setQuery} />
        <div className="flex items-center justify-between gap-2">
          <div className="relative">
            <select
              aria-label="Motion block category"
              value={family}
              onChange={(event) => {
                const category = BLOCK_FAMILIES.find(({ id }) => id === event.currentTarget.value);
                if (category) setFamily(category.id);
              }}
              className="h-7 appearance-none rounded-sm border border-border bg-control pr-7 pl-2.5 type-button text-foreground transition-colors duration-(--duration-fast) hover:border-border-strong focus:border-border-strong focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              {BLOCK_FAMILIES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
            </select>
            <span aria-hidden="true" className="pointer-events-none absolute top-1/2 right-2 inline-flex -translate-y-1/2 text-muted-foreground">
              <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
            </span>
          </div>
          {blocks.length > 0 && (
            <p role="status" className="type-micro text-muted-foreground tabular-nums">
              {blocks.length} {blocks.length === 1 ? 'block' : 'blocks'}
            </p>
          )}
        </div>
      </div>

      <div className="quiet-scrollbar min-h-0 flex-1 overflow-y-auto px-3 pt-0.5 pb-3">
        {blocks.length === 0 ? (
          <LibraryEmptyState
            icon={NoResultsGlyph}
            title="No matching blocks"
            description="Try a different search or category."
            onReset={() => { setFamily('all'); setQuery(''); }}
          />
        ) : (
          <ul className="grid grid-cols-2 gap-2">
            {blocks.map((block) => <li key={block.id} className="min-w-0"><BlockCard block={block} onInsert={handleInsert} /></li>)}
          </ul>
        )}
      </div>
    </section>
  );
}
