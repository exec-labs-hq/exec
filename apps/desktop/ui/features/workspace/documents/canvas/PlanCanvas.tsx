/** Final Workspace Canvas plan-surface ownership.
 * The Plan Canvas: one host element, plus the chrome that replaced the toolbar.
 *
 * The permanent fifteen-button formatting row is gone. It occupied a strip of
 * every plan forever to serve an action taken occasionally, and most of its
 * buttons duplicated a keyboard shortcut. What replaces it appears only when it
 * is relevant: a small popover over a selection.
 *
 * The hook owns the CodeMirror lifecycle. This component owns only what has to
 * be React: the host node, the popover's position, and the appearance binding.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useThemeMode } from '../../../../components/AppTheme.js';
import { useCanvas, type CanvasApi, type CanvasDisplay } from './useCanvas.js';
import type { CanvasStructure } from './structure/model.js';
import { SelectionPopover } from './chrome/SelectionPopover.js';

export interface PlanCanvasProps {
  value: string;
  onChange?: (value: string) => void;
  onSelectionChange?: (selection: { section: string; text: string } | null) => void;
  readOnly?: boolean;
  placeholder?: string;
  className?: string;
  display?: CanvasDisplay;
  /** Receives the imperative handle for single-transaction writes. */
  apiRef?: { current: CanvasApi | null };
  onStructureChange?: (structure: CanvasStructure) => void;
  onActiveHeadingChange?: (address: string | null) => void;
  /** Plan task rows are agent-owned; generic Markdown documents keep them editable. */
  protectChecklist?: boolean;
  /** Lets a plan canvas explain why a protected task edit did not apply. */
  onChecklistEditBlocked?: () => void;
  /** Called only while this canvas owns the focused save shortcut. */
  onSaveRequest?: () => void;
}

export function PlanCanvas({
  value,
  onChange,
  onSelectionChange,
  readOnly = false,
  placeholder,
  className,
  display = 'document',
  apiRef,
  onStructureChange,
  onActiveHeadingChange,
  protectChecklist = true,
  onChecklistEditBlocked,
  onSaveRequest,
}: PlanCanvasProps): React.JSX.Element {
  const { mode } = useThemeMode();
  const hostRef = useRef<HTMLDivElement | null>(null);
  // A short signature of the current selection, not its full text. The popover
  // has to reposition as a drag grows the selection, so it needs to re-render
  // on change; it does not need to hold a copy of what was selected.
  const [selectionKey, setSelectionKey] = useState<string | null>(null);
  const [showChecklistNotice, setShowChecklistNotice] = useState(false);

  const handleSelectionChange = useCallback(
    (selection: { section: string; text: string } | null) => {
      setSelectionKey(
        selection && !readOnly ? `${selection.section}:${selection.text.length}` : null,
      );
      onSelectionChange?.(selection);
    },
    [onSelectionChange, readOnly],
  );

  const { containerRef, api } = useCanvas({
    value,
    onChange,
    onSelectionChange: handleSelectionChange,
    readOnly,
    placeholder,
    dark: mode === 'dark',
    onStructureChange,
    onActiveHeadingChange,
    protectChecklist,
    onChecklistEditBlocked: () => {
      setShowChecklistNotice(true);
      onChecklistEditBlocked?.();
    },
    onSaveRequest,
  });

  useEffect(() => {
    if (!showChecklistNotice) return;
    const timer = window.setTimeout(() => setShowChecklistNotice(false), 4000);
    return () => window.clearTimeout(timer);
  }, [showChecklistNotice]);

  useEffect(() => {
    if (!apiRef) return;
    apiRef.current = api;
    return () => {
      apiRef.current = null;
    };
  }, [api, apiRef]);

  useEffect(() => {
    api.setDisplay(display);
  }, [api, display]);

  const attach = useCallback(
    (element: HTMLDivElement | null) => {
      hostRef.current = element;
      containerRef(element);
    },
    [containerRef],
  );

  return (
    <div className={className}>
      {showChecklistNotice && protectChecklist && (
        <p role="status" className="mb-2 px-1 type-hint normal-case tracking-normal text-muted-foreground">
          The coding agent keeps this checklist up to date.
        </p>
      )}
      <div ref={attach} />
      {selectionKey !== null && (
        <SelectionPopover host={hostRef} api={api} selectionKey={selectionKey} />
      )}
    </div>
  );
}
