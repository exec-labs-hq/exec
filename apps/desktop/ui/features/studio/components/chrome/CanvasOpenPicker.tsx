import { Icon } from '@astryxdesign/core/Icon';
import { EmptyStateCard } from '../../../../components/EmptyStateCard.js';
import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { IconAction } from '../../../../components/IconAction.js';
import { Modal } from '../../../../components/Modal.js';
import { ModeToggle } from '../../../../components/ModeToggle.js';
import { CanvasGlyph, DraftGlyph, SearchGlyph, VideoEditorGlyph, XGlyph } from '../../../../components/icons/index.js';
import { SkeletonCircle, SkeletonLine } from '../../../../components/skeletons/index.js';
import { isEditorSurface } from '../../../../entities/workspace-tab/model/canvas-tabs.js';
import type { CanvasOpenPickerProps } from '../../model/open-picker.js';
import { useCanvasOpenPicker } from '../../runtime/useCanvasOpenPicker.js';
import { CanvasPickerRows } from './CanvasOpenPickerRows.js';
const SCOPE_COPY = {
  canvas: {
    drafts: {
      label: 'Drafts', heading: 'Drafts are private to you, not in your repository',
      empty: 'No drafts', detail: 'Canvases you are working on will appear here.',
    },
    saved: {
      label: 'Saved canvases', heading: 'Saved canvases in this project',
      empty: 'No saved canvases', detail: 'Save a canvas to find it here.',
    },
  },
  editor: {
    drafts: {
      label: 'Drafts', heading: 'Drafts are private to you, not in your repository',
      empty: 'No drafts', detail: 'Videos you keep as drafts will appear here.',
    },
    saved: {
      label: 'Saved videos', heading: 'Saved videos in this project',
      empty: 'No saved videos', detail: 'Save a video to find it here.',
    },
  },
} as const;
/** A compact, self-framed palette: search on top, a Saved or Drafts list, Escape or X to close. */
export function CanvasOpenPicker(props: CanvasOpenPickerProps) {
  const picker = useCanvasOpenPicker(props);
  const editor = isEditorSurface(props.tab);
  const copy = SCOPE_COPY[editor ? 'editor' : 'canvas'][picker.scope];
  const noun = editor ? 'videos' : 'canvases';
  const search = `Search ${noun}`;
  const SavedGlyphChoice = editor ? VideoEditorGlyph : CanvasGlyph;
  const ScopeGlyph = picker.scope === 'drafts' ? DraftGlyph : SavedGlyphChoice;
  return <Modal open bare title={props.title ?? (editor ? 'Open video' : 'Open Canvas')} onClose={props.onDismiss} width={420}>
    <div className="flex h-[360px] flex-col">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-3 transition-colors duration-(--duration-fast) focus-within:border-border-strong">
        <span aria-hidden="true" className="flex shrink-0 items-center text-muted-foreground">
          <Icon icon={SearchGlyph} size="xsm" color="inherit" />
        </span>
        <input aria-label={search} placeholder={search} data-autofocus="true" type="search" maxLength={256}
          value={picker.query} onChange={event => picker.search(event.target.value)}
          className="h-full min-w-0 flex-1 bg-transparent type-caption text-foreground outline-none placeholder:text-muted-foreground" />
        <IconAction label="Close" icon={XGlyph} onClick={props.onDismiss} hasTooltip={false} />
      </div>
      <ModeToggle ariaLabel={editor ? 'Video list' : 'Canvas list'} showLabels className="mx-3 mt-2 w-auto" value={picker.scope} onChange={picker.choose}
        items={[
          { value: 'saved', label: `Saved (${picker.saved})`, glyph: SavedGlyphChoice },
          { value: 'drafts', label: `Drafts (${picker.drafts})`, glyph: DraftGlyph },
        ]} />
      <p className="mx-3 shrink-0 border-b border-border py-2.5 type-micro text-muted-foreground">{copy.heading}</p>
      <div className="min-h-0 flex-1 overflow-y-auto quiet-scrollbar p-2">
        {picker.state === 'loading' && (
          <div role="status">
            <p className="sr-only">Loading {noun}</p>
            <div aria-hidden="true" className="overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline divide-rows">
              {[0, 1, 2].map((index) => (
                <div key={index} className="flex items-center gap-3 px-3.5 py-2.5">
                  <SkeletonCircle size={32} index={index * 2} />
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <SkeletonLine width={index === 0 ? '62%' : index === 1 ? '48%' : '55%'} height={13} radius={1} index={index * 2 + 1} />
                    <SkeletonLine width={index === 0 ? '32%' : index === 1 ? '26%' : '36%'} height={10} radius={1} index={index * 2 + 2} />
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
        {picker.state === 'failed' && (
          <>
            <ErrorNotice
              title={`${editor ? 'Videos' : 'Canvases'} could not be loaded. Try again.`}
              action={{ label: 'Try again', onClick: picker.retry }}
            />
            <p className="px-4 py-10 text-center type-caption text-muted-foreground">
              {editor ? 'Videos' : 'Canvases'} unavailable.
            </p>
          </>
        )}
        {picker.state === 'ready' && picker.count === 0 && (
          <EmptyStateCard variant="compact" icon={ScopeGlyph} title={copy.empty} description={copy.detail} />
        )}
        {picker.state === 'ready' && picker.count > 0 && picker.rows.length === 0 && (
          <p className="px-4 py-10 text-center type-caption text-muted-foreground">No matching {noun}.</p>
        )}
        {picker.state === 'ready' && picker.rows.length > 0 && (
          <CanvasPickerRows label={copy.label} rows={picker.rows} openingSlug={picker.openingSlug} glyph={ScopeGlyph}
            onOpen={project => void picker.open(project)}
            deletion={picker.scope === 'drafts' && !props.tab.readOnly ? { confirming: picker.confirming, onAsk: picker.confirm, onConfirm: project => void picker.remove(project) } : undefined} />
        )}
      </div>
      {picker.deleteError && (
        <ErrorNotice title="This draft could not be deleted. Try again." />
      )}
      {picker.openError && (
        <ErrorNotice
          title={`This ${editor ? 'video' : 'canvas'} could not be opened. Try again.`}
          action={{ label: 'Try again', onClick: picker.retry }}
        />
      )}
    </div>
  </Modal>;
}
