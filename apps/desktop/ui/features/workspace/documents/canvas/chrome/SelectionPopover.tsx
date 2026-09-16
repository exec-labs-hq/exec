/** Final Workspace Canvas selection formatting ownership.
 * Formatting, offered where the formatting is happening.
 *
 * This is what replaced the permanent toolbar. It carries the five transforms
 * that are genuinely about a *range* of text; everything that is really about a
 * line - headings, lists, quotes - belongs to typing markdown or to the
 * keyboard, not to a floating control that appears when text is highlighted.
 *
 * It positions itself against the live selection rectangle rather than the
 * caret, clamps itself inside the host so it cannot escape the pane, and never
 * steals focus: the person is mid-selection, and taking focus would collapse
 * the very selection they are about to format.
 */
import { useLayoutEffect, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import type { IconType } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import {
  BoldGlyph,
  InlineCodeGlyph,
  ItalicGlyph,
  LinkGlyph,
  StrikethroughGlyph,
} from '../../../../../components/icons/index.js';
import { insertLink, toggleInlineMark, type InlineMark } from '../markdown-ops.js';
import type { CanvasApi } from '../useCanvas.js';

interface Control {
  id: string;
  glyph: IconType;
  label: string;
  shortcut?: string;
  mark?: InlineMark;
}

const CONTROLS: Control[] = [
  { id: 'bold', glyph: BoldGlyph, label: 'Bold', shortcut: '\u2318B', mark: '**' },
  { id: 'italic', glyph: ItalicGlyph, label: 'Italic', shortcut: '\u2318I', mark: '*' },
  { id: 'strike', glyph: StrikethroughGlyph, label: 'Strikethrough', mark: '~~' },
  { id: 'code', glyph: InlineCodeGlyph, label: 'Inline code', mark: '`' },
  { id: 'link', glyph: LinkGlyph, label: 'Link', shortcut: '\u2318K' },
];

/** Gap between the selection and the popover's nearest edge. */
const OFFSET = 10;

/** Approximate popover size, used only to clamp before the first measure. */
const ESTIMATED_WIDTH = 188;
const ESTIMATED_HEIGHT = 32;

export function SelectionPopover({
  host,
  api,
  selectionKey,
}: {
  host: { current: HTMLElement | null };
  api: CanvasApi;
  /** Changes whenever the selection does, so the popover follows a drag. */
  selectionKey: string;
}): React.JSX.Element | null {
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);

  // Layout effect, not effect: the popover must be placed in the same frame it
  // appears, or it flashes at the origin first.
  useLayoutEffect(() => {
    const container = host.current;
    const selection = window.getSelection();
    if (!container || !selection || selection.rangeCount === 0 || selection.isCollapsed) {
      setPosition(null);
      return;
    }
    const rect = selection.getRangeAt(0).getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      setPosition(null);
      return;
    }
    const bounds = container.getBoundingClientRect();
    const left = rect.left + rect.width / 2 - bounds.left - ESTIMATED_WIDTH / 2;
    const top = rect.top - bounds.top - ESTIMATED_HEIGHT - OFFSET;
    setPosition({
      // Clamped so a selection at the very edge of the pane still shows the
      // whole control rather than half of it.
      left: Math.max(8, Math.min(left, bounds.width - ESTIMATED_WIDTH - 8)),
      // A selection on the first line has nothing above it, so the popover
      // moves below rather than off the top of the pane.
      top: top < 8 ? rect.bottom - bounds.top + OFFSET : top,
    });
  }, [host, selectionKey]);

  if (!position) return null;

  const run = (control: Control): void => {
    const range = api.range();
    if (!range) return;
    api.applyRange(control.mark ? toggleInlineMark(range, control.mark) : insertLink(range));
  };

  return (
    <div
      role="toolbar"
      aria-label="Format selection"
      style={{ left: position.left, top: position.top }}
      className="absolute z-30 flex items-center gap-0.5 rounded-sm border border-border bg-popover p-1 shadow-floating"
    >
      {CONTROLS.map((control) => (
        <Tooltip
          key={control.id}
          content={control.shortcut ? `${control.label} \u00b7 ${control.shortcut}` : control.label}
          hasHoverIndication={false}
        >
          <button
            type="button"
            aria-label={control.label}
            // Mouse-down default would move focus and collapse the selection
            // before the click ever ran.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => run(control)}
            className="grid h-6 w-6 place-items-center rounded-compact-control text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
          >
            <Icon icon={control.glyph} size="xsm" color="inherit" />
          </button>
        </Tooltip>
      ))}
    </div>
  );
}
