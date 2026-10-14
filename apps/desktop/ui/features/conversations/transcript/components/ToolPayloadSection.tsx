import { Icon } from '@astryxdesign/core/Icon';
import { useState } from 'react';

import type { HarnessContentBlock } from '../../../../entities/harness/model/content.js';
import { ChevronDownGlyph } from '../../../../components/icons/index.js';
import { formatByteCount, type PresentedBlock } from '../model/tool-presentation.js';
import { ToolPayloadCodeBlock } from './ToolPayloadCodeBlock.js';

/** One payload under an expanded tool row, independently collapsible. */
export function ToolPayloadSection({
  presented,
  block,
  onOpenOutput,
}: {
  presented: PresentedBlock;
  block: HarnessContentBlock;
  onOpenOutput?: (block: HarnessContentBlock, title: string) => void;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const size = formatByteCount(presented.byteCount);
  const remote = presented.artifactId !== null;
  const canOpen = onOpenOutput !== undefined && (remote || presented.truncated);

  return (
    <div className="flex min-w-0 flex-col">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className="interactive-surface group/payload flex h-5 w-full min-w-0 items-center gap-1.5 rounded-sm px-[3px] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span
          aria-hidden="true"
          className={`flex size-3 shrink-0 items-center justify-center text-icon-secondary transition-transform duration-(--duration-fast) group-hover/payload:text-foreground ${open ? 'rotate-0' : '-rotate-90'}`}
        >
          <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
        </span>
        <span
          className="type-hint normal-case tracking-normal text-muted-foreground transition-colors duration-(--duration-fast) group-hover/payload:text-foreground"
          title={presented.semanticType}
        >
          {presented.title}
        </span>
        {size && (
          <span className="type-hint tabular-nums normal-case tracking-normal text-icon-secondary">{size}</span>
        )}
      </button>

      <div
        className="grid grid-cols-[minmax(0,1fr)] transition-[grid-template-rows,opacity] duration-(--duration-medium) ease-(--ease-emphasized)"
        style={{ gridTemplateRows: open ? '1fr' : '0fr', opacity: open ? 1 : 0 }}
        aria-hidden={!open}
        inert={!open}
      >
        <div className="min-w-0 min-h-0 overflow-hidden">
          <div className="flex min-w-0 flex-col pb-0.5">
            {presented.lines.length > 0 && <ToolPayloadCodeBlock presented={presented} />}
            {remote && presented.lines.length === 0 && (
              <span className="ml-4 mt-1 type-hint normal-case tracking-normal text-muted-foreground">
                Saved separately because of its size.
              </span>
            )}
            {canOpen && (
              <button
                type="button"
                onClick={() => onOpenOutput?.(block, presented.title)}
                className="ml-4 mt-1 w-fit rounded-sm text-left type-hint normal-case tracking-normal text-muted-foreground underline decoration-transparent underline-offset-2 transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground hover:decoration-current focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {presented.truncated && !remote
                  ? `Show all ${presented.totalLines} lines`
                  : 'Show all'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
