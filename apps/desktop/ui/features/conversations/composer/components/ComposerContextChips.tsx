import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';

import { DocumentGlyph, XGlyph } from '../../../../components/icons/index.js';
import type { ComposerContextGlyph } from '../model/context.js';
import { ComposerContextChip } from './ComposerContextChip.js';

interface ComposerContextItem {
  id: string;
  label: string;
  detail: string;
  glyph?: ComposerContextGlyph;
}

interface ComposerContextChipsProps {
  contextItems: readonly ComposerContextItem[];
  onContextCleared?: () => void;
  onRemoveContextItem?: (id: string) => void;
}

/** View-only context chips for the prompt's existing caller-owned attachments. */
export function ComposerContextChips({
  contextItems: allItems,
  onContextCleared,
  onRemoveContextItem,
}: ComposerContextChipsProps) {
  const glyphItems = allItems.filter((item) => item.glyph !== undefined);
  const contextItems = allItems.filter((item) => item.glyph === undefined);
  if (glyphItems.length > 0) {
    return (
      <>
        {glyphItems.map((item) => (
          <ComposerContextChip
            key={item.id}
            glyph={item.glyph!}
            label={item.label}
            detail={item.detail}
            onRemove={() => onRemoveContextItem?.(item.id)}
          />
        ))}
        {contextItems.length > 0 && (
          <ComposerContextChips
            contextItems={contextItems}
            onContextCleared={onContextCleared}
            onRemoveContextItem={onRemoveContextItem}
          />
        )}
      </>
    );
  }
  if (contextItems.length === 0) return null;

  return contextItems.length === 1 && contextItems[0] ? (
    <span
      title={contextItems[0].detail}
      className="inline-flex h-[22px] max-w-[13rem] items-center gap-1.5 rounded-pill border border-border/60 bg-muted/40 pl-1.5 pr-1 text-[11.5px] leading-none text-muted-foreground"
    >
      <span aria-hidden="true" className="grid h-3 w-3 shrink-0 place-items-center text-icon-secondary">
        <Icon icon={DocumentGlyph} size="xsm" color="inherit" />
      </span>
      <span className="min-w-0 truncate">{contextItems[0].label}</span>
      <Tooltip content="Remove attachment" hasHoverIndication={false}>
        <button
          type="button"
          aria-label={`Remove ${contextItems[0].detail}`}
          onClick={() => onRemoveContextItem?.(contextItems[0]!.id)}
          className="grid h-4 w-4 shrink-0 place-items-center rounded-pill transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
        >
          <Icon icon={XGlyph} size="xsm" color="inherit" />
        </button>
      </Tooltip>
    </span>
  ) : (
    <span
      title={contextItems.map((item) => item.detail).join('\n')}
      className="inline-flex h-[22px] max-w-[13rem] items-center gap-1.5 rounded-pill border border-border/60 bg-muted/40 pl-1.5 pr-1 text-[11.5px] leading-none text-muted-foreground"
    >
      <span aria-hidden="true" className="grid h-3 w-3 shrink-0 place-items-center text-icon-secondary">
        <Icon icon={DocumentGlyph} size="xsm" color="inherit" />
      </span>
      <span>{contextItems.length} findings</span>
      <Tooltip content="Remove attached findings" hasHoverIndication={false}>
        <button
          type="button"
          aria-label="Remove attached findings"
          onClick={() => onContextCleared?.()}
          className="grid h-4 w-4 shrink-0 place-items-center rounded-pill transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
        >
          <Icon icon={XGlyph} size="xsm" color="inherit" />
        </button>
      </Tooltip>
    </span>
  );
}
