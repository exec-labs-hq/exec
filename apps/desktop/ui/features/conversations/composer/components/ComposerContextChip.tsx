import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';

import { XGlyph } from '../../../../components/icons/index.js';
import type { ComposerContextGlyph } from '../model/context.js';
import { CONTEXT_GLYPHS } from './composer-context-glyphs.js';

/** One chip with its own type glyph and Remove control. */
export function ComposerContextChip({ glyph, label, detail, onRemove }: {
  glyph: ComposerContextGlyph;
  label: string;
  detail: string;
  onRemove?: () => void;
}): React.JSX.Element {
  return (
    <span
      title={detail}
      className="inline-flex h-[22px] max-w-[13rem] items-center gap-1.5 rounded-pill border border-border/60 bg-muted/40 pl-1.5 pr-1 text-[11.5px] leading-none text-muted-foreground"
    >
      <span aria-hidden="true" className="grid h-3 w-3 shrink-0 place-items-center text-icon-secondary">
        <Icon icon={CONTEXT_GLYPHS[glyph]} size="xsm" color="inherit" />
      </span>
      <span className="min-w-0 truncate">{label}</span>
      <Tooltip content="Remove" hasHoverIndication={false}>
        <button
          type="button"
          aria-label={`Remove ${detail}`}
          onClick={onRemove}
          className="grid h-4 w-4 shrink-0 place-items-center rounded-pill transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
        >
          <Icon icon={XGlyph} size="xsm" color="inherit" />
        </button>
      </Tooltip>
    </span>
  );
}
