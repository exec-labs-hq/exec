import { FilePen, Frame, Search, X } from 'lucide-react';
import { Modal } from '../../../../components/Modal.js';
import { ModeToggle } from '../../../../components/ModeToggle.js';
import { LoadingIndicator } from '../../../../components/LoadingIndicator.js';
import type { CanvasOpenPickerProps } from '../../model/open-picker.js';
import { useCanvasOpenPicker } from '../../runtime/useCanvasOpenPicker.js';
import { ChromeButton } from './ChromeButton.js';
import { CanvasPickerRows } from './CanvasOpenPickerRows.js';

const note = 'px-3 py-3 type-caption text-muted-foreground';
const SCOPE_COPY = {
  drafts: {
    label: 'Drafts', heading: 'Drafts are private to you, not in your repository',
    empty: 'No drafts', detail: 'Canvases you are working on will appear here.',
  },
  saved: {
    label: 'Saved canvases', heading: 'Saved canvases in this project',
    empty: 'No saved canvases', detail: 'Save a canvas to find it here.',
  },
} as const;
const retryRow = 'flex items-center justify-between gap-2 px-3 py-2 type-caption text-muted-foreground';

/** A compact, self-framed palette: search on top, a Drafts or Saved list, Escape or X to close. */
export function CanvasOpenPicker(props: CanvasOpenPickerProps) {
  const picker = useCanvasOpenPicker(props);
  const copy = SCOPE_COPY[picker.scope];
  const ScopeIcon = picker.scope === 'drafts' ? FilePen : Frame;
  return <Modal open bare title="Open Canvas" onClose={props.onDismiss} width={420}>
    <div className="flex h-[360px] flex-col">
      <div className="flex h-10 items-center gap-2 border-b border-border px-3">
        <Search size={14} aria-hidden className="shrink-0 text-muted-foreground" />
        <input aria-label="Search canvases" placeholder="Search canvases" data-autofocus="true" type="search" maxLength={256}
          value={picker.query} onChange={event => picker.search(event.target.value)}
          className="h-full min-w-0 flex-1 bg-transparent type-caption text-foreground outline-none placeholder:text-muted-foreground" />
        <ChromeButton size="compact" aria-label="Close" tooltip="Close" onClick={props.onDismiss}><X size={14} /></ChromeButton>
      </div>
      <ModeToggle ariaLabel="Canvas list" showLabels className="mx-3 mt-2 w-auto" value={picker.scope} onChange={picker.choose}
        items={[
          { value: 'saved', label: `Saved (${picker.saved})`, glyph: Frame },
          { value: 'drafts', label: `Drafts (${picker.drafts})`, glyph: FilePen },
        ]} />
      <p className="mx-3 shrink-0 border-b border-border py-3 type-micro text-muted-foreground">{copy.heading}</p>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
      {picker.state === 'loading' && <div className={note}><LoadingIndicator label="Loading canvases" labelClassName="type-caption text-muted-foreground" /></div>}
      {picker.state === 'failed' && <div role="alert" className={retryRow}>
        <span>Canvases could not be loaded. Try again.</span>
        <ChromeButton tooltip="Retry" onClick={picker.retry}>Retry</ChromeButton>
      </div>}
      {picker.state === 'ready' && picker.count === 0 && <div className="flex h-full flex-col items-center justify-center gap-2 px-6 pb-4 text-center">
        <ScopeIcon size={24} aria-hidden className="mb-1 text-muted-foreground" />
        <p className="type-caption font-medium text-foreground">{copy.empty}</p>
        <p className="type-micro text-muted-foreground">{copy.detail}</p>
      </div>}
      {picker.state === 'ready' && picker.count > 0 && picker.rows.length === 0 && <p className={note}>No matching canvases.</p>}
      {picker.state === 'ready' && picker.rows.length > 0 && <CanvasPickerRows label={copy.label} rows={picker.rows}
        openingSlug={picker.openingSlug} onOpen={project => void picker.open(project)}
        deletion={picker.scope === 'drafts' && !props.tab.readOnly ? { confirming: picker.confirming, onAsk: picker.confirm, onConfirm: project => void picker.remove(project) } : undefined} />}
      </div>
      {picker.deleteError && <div role="alert" className={retryRow + ' border-t border-border'}>This draft could not be deleted. Try again.</div>}
      {picker.openError && <div role="alert" className={retryRow + ' border-t border-border'}>
        <span>This canvas could not be opened. Try again.</span>
        <ChromeButton tooltip="Retry" onClick={picker.retry}>Retry</ChromeButton>
      </div>}
    </div>
  </Modal>;
}
