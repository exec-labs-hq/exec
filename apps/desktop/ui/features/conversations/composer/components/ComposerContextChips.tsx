import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';

import { XGlyph } from '../../../../components/icons/index.js';

interface ComposerContextItem {
  id: string;
  label: string;
  detail: string;
}

interface ComposerContextChipsProps {
  contextItems: readonly ComposerContextItem[];
  onContextCleared?: () => void;
  onRemoveContextItem?: (id: string) => void;
}

/** View-only context chips for the prompt's existing caller-owned attachments. */
export function ComposerContextChips({
  contextItems,
  onContextCleared,
  onRemoveContextItem,
}: ComposerContextChipsProps) {
  if (contextItems.length === 0) return null;

  return contextItems.length === 1 && contextItems[0] ? (
    <span
      title={contextItems[0].detail}
      className="flex h-6 min-w-0 max-w-[13rem] items-center gap-1 rounded-pill bg-muted pl-2 pr-0.5 type-micro text-muted-foreground"
    >
      <span className="min-w-0 truncate">{contextItems[0].label}</span>
      <Tooltip content="Remove attachment" hasHoverIndication={false}>
        <button
          type="button"
          aria-label={`Remove ${contextItems[0].detail}`}
          onClick={() => onRemoveContextItem?.(contextItems[0]!.id)}
          className="grid h-5 w-5 shrink-0 place-items-center rounded-pill transition-colors duration-(--duration-fast) hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
        >
          <Icon icon={XGlyph} size="xsm" color="inherit" />
        </button>
      </Tooltip>
    </span>
  ) : (
    <span
      title={contextItems.map((item) => item.detail).join('\n')}
      className="flex h-6 items-center gap-1 rounded-pill bg-muted pl-2 pr-0.5 type-micro text-muted-foreground"
    >
      <span>{contextItems.length} findings</span>
      <Tooltip content="Remove attached findings" hasHoverIndication={false}>
        <button
          type="button"
          aria-label="Remove attached findings"
          onClick={() => onContextCleared?.()}
          className="grid h-5 w-5 shrink-0 place-items-center rounded-pill transition-colors duration-(--duration-fast) hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
        >
          <Icon icon={XGlyph} size="xsm" color="inherit" />
        </button>
      </Tooltip>
    </span>
  );
}
