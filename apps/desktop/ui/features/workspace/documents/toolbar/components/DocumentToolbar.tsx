import type { CanvasApi } from '../../canvas/toolbar-port.js';
import type { DocumentFile, DocumentMode } from '../model.js';
import { DocumentModeButton } from './DocumentModeButton.js';
import { useDocumentFileControls } from './DocumentFileControls.js';
import { MarkdownFormatControls } from './MarkdownFormatControls.js';

export interface DocumentToolbarProps {
  canvas: { current: CanvasApi | null };
  /** A named file with its own Save. Absent for a plan, which saves itself. */
  file: DocumentFile | null;
  /** Reading the rendered document, or editing its Markdown. */
  mode: DocumentMode;
  /** Null when the toggle lives elsewhere, such as a plan's own header. */
  onModeChange: ((mode: DocumentMode) => void) | null;
  /** The document is not the person's to change right now. */
  readOnly: boolean;
}

/** One strip of controls above a Markdown document, wherever one is shown. */
export function DocumentToolbar({
  canvas,
  file,
  readOnly,
  mode,
  onModeChange,
}: DocumentToolbarProps): React.JSX.Element | null {
  const fileControls = useDocumentFileControls(file, readOnly);
  const empty = !file && mode === 'preview' && !onModeChange;
  if (empty) return null;

  return (
    <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border bg-background px-3">
      {fileControls.name}
      {mode === 'developer' && <MarkdownFormatControls canvas={canvas} readOnly={readOnly} />}
      <div className="ml-auto flex shrink-0 items-center gap-2">
        {fileControls.status}
        {onModeChange && <DocumentModeButton mode={mode} onChange={onModeChange} />}
        {fileControls.save}
      </div>
    </div>
  );
}
