import { useLayoutEffect, useState } from 'react';
import { Icon, type IconType } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';

import {
  BoldGlyph,
  InlineCodeGlyph,
  ItalicGlyph,
  LinkGlyph,
  StrikethroughGlyph,
} from '../../../../../components/icons/index.js';
import {
  insertLink,
  toggleInlineMark,
} from '../../canvas/toolbar-port.js';
import type { CanvasApi } from '../../canvas/public.js';

interface Control {
  id: string;
  glyph: IconType;
  label: string;
  shortcut?: string;
  mark?: '**' | '*' | '~~' | '`';
}

const CONTROLS: Control[] = [
  { id: 'bold', glyph: BoldGlyph, label: 'Bold', shortcut: '\u2318B', mark: '**' },
  { id: 'italic', glyph: ItalicGlyph, label: 'Italic', shortcut: '\u2318I', mark: '*' },
  { id: 'strike', glyph: StrikethroughGlyph, label: 'Strikethrough', mark: '~~' },
  { id: 'code', glyph: InlineCodeGlyph, label: 'Inline code', mark: '`' },
  { id: 'link', glyph: LinkGlyph, label: 'Link', shortcut: '\u2318K' },
];

const OFFSET = 10;
const ESTIMATED_WIDTH = 188;
const ESTIMATED_HEIGHT = 32;

/** Keeps range-formatting controls with the source selection without stealing focus. */
export function MarkdownSelectionPopover({
  host,
  api,
  selectionKey,
}: {
  host: { current: HTMLElement | null };
  api: CanvasApi;
  selectionKey: string;
}): React.JSX.Element | null {
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);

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
      left: Math.max(8, Math.min(left, bounds.width - ESTIMATED_WIDTH - 8)),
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
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => run(control)}
            className="grid h-6 w-6 place-items-center rounded-compact-control text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
          >
            <Icon icon={control.glyph} size="xsm" color="inherit" />
          </button>
        </Tooltip>
      ))}
    </div>
  );
}
