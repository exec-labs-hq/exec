/**
 * One tool call, as one row.
 *
 * A call collapses to a single line carrying its tool and target, and reveals
 * payloads on demand. Failures open once when they arrive so they are visible.
 */
import { Icon } from '@astryxdesign/core/Icon';
import { useEffect, useRef, useState } from 'react';

import type { HarnessContentBlock } from '../../../../entities/harness/model/content.js';
import { ChevronDownGlyph } from '../../../../components/icons/index.js';
import { isHiddenBlock, presentBlock } from '../model/tool-presentation.js';
import type { ThreadActivityStatus } from '../model/thread-primitives.js';
import { ToolPayloadSection } from './ToolPayloadSection.js';

export interface ToolCallRowProps {
  readonly label: string;
  readonly chip: string | null;
  readonly status: ThreadActivityStatus;
  /** Replaces the status word when the generic one would mislead, such as a stopped step. */
  readonly note?: string;
  readonly blocks: readonly HarnessContentBlock[];
  /** Open the full payload in a center-pane tab, the way a file opens. */
  readonly onOpenOutput?: (block: HarnessContentBlock, title: string) => void;
}

/** Kept in step with transcript activity semantics across all routes. */
const STATUS_DOT: Readonly<Record<ThreadActivityStatus, string>> = {
  working: 'bg-act',
  completed: 'bg-primary',
  waiting: 'bg-muted-foreground',
  failed: 'bg-destructive',
  needs_attention: 'bg-destructive',
};

const STATUS_TEXT: Readonly<Record<ThreadActivityStatus, string | null>> = {
  completed: null,
  working: 'Working',
  waiting: 'Waiting',
  failed: null,
  needs_attention: 'Needs you',
};

export function ToolCallRow({
  label,
  chip,
  status,
  note,
  blocks,
  onOpenOutput,
}: ToolCallRowProps): React.JSX.Element {
  const failed = status === 'failed' || status === 'needs_attention';
  const [open, setOpen] = useState(failed);
  // A failure that arrives after the row is already on screen must still reveal
  // itself, but only once: reopening on every render would fight the user.
  const announced = useRef(failed);
  useEffect(() => {
    if (failed && !announced.current) {
      announced.current = true;
      setOpen(true);
    }
  }, [failed]);

  const payloads = blocks.filter((block) => !isHiddenBlock(block));
  const hasPayload = payloads.length > 0;

  return (
    <div className="w-full min-w-0">
      <button
        type="button"
        aria-expanded={hasPayload ? open : undefined}
        disabled={!hasPayload}
        onClick={() => setOpen((current) => !current)}
        className="interactive-surface group/row flex h-7 w-full min-w-0 items-center gap-2 rounded-sm px-[3px] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default"
      >
        <span className="relative flex size-4 shrink-0 items-center justify-center text-icon-secondary transition-colors duration-(--duration-fast) group-hover/row:text-foreground">
          <span
            aria-hidden="true"
            className={`transition-transform duration-(--duration-fast) ${open ? 'rotate-0' : '-rotate-90'}`}
          >
            <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
          </span>
        </span>
        <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-pill ${STATUS_DOT[status]}`} />
        <span
          className="min-w-0 shrink truncate type-caption font-medium text-muted-foreground transition-colors duration-(--duration-fast) group-hover/row:text-foreground"
          title={label}
        >
          {label}
        </span>
        {chip && (
          <span
            className="inline-block h-5 min-w-0 max-w-full shrink-[3] truncate rounded-sm bg-muted px-1.5 leading-5 type-mono text-muted-foreground shadow-inset-hairline"
            title={chip}
          >
            {chip}
          </span>
        )}
        {(note ?? STATUS_TEXT[status]) && (
          <span className={`ml-auto shrink-0 type-hint normal-case tracking-normal ${failed ? 'text-destructive' : 'text-muted-foreground'}`}>
            {note ?? STATUS_TEXT[status]}
          </span>
        )}
      </button>
      {hasPayload && (
        <div
          className="grid grid-cols-[minmax(0,1fr)] transition-[grid-template-rows,opacity] duration-(--duration-medium) ease-(--ease-emphasized)"
          style={{ gridTemplateRows: open ? '1fr' : '0fr', opacity: open ? 1 : 0 }}
          aria-hidden={!open}
          inert={!open}
        >
          <div className="min-w-0 min-h-0 overflow-hidden">
            <div className="mb-0.5 ml-2 flex min-w-0 flex-col border-l border-border pl-3">
              {payloads.map((block) => {
                const isInput = block.semanticType === 'tool.input';
                return (
                  <ToolPayloadSection
                    key={block.id}
                    block={block}
                    // Only the result carries the failure. Tinting the arguments red
                    // told the user their input was the error, which it is not.
                    presented={presentBlock(block, failed && !isInput)}
                    {...(onOpenOutput ? { onOpenOutput } : {})}
                  />
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
