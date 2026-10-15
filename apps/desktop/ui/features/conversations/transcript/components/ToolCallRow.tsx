import type { OpenOutputBlock } from '../model/output-open.js';
/**
 * One tool call, as one row.
 *
 * A call collapses to a single line carrying its tool and target, and reveals
 * payloads on demand. Failures open once when they arrive so they are visible.
 */
import { Icon } from '@astryxdesign/core/Icon';
import { useEffect, useMemo, useRef } from 'react';

import { FileText } from 'lucide-react';
import type { HarnessContentBlock } from '../../../../entities/harness/model/content.js';
import { ChevronDownGlyph } from '../../../../components/icons/index.js';
import { toolIoSections } from '../model/tool-presentation.js';
import { THREAD_ACTIVITY_STATUS, type ThreadActivityStatus } from '../model/thread-primitives.js';
import { ToolPayloadSection } from './ToolPayloadSection.js';
import { ToolFailurePopover } from './ToolFailurePopover.js';
import { useToolDisclosure } from '../runtime/tool-disclosure.js';

export interface ToolCallRowProps {
  readonly label: string;
  readonly chip: string | null;
  readonly status: ThreadActivityStatus;
  /** Replaces the status word when the generic one would mislead, such as a stopped step. */
  readonly note?: string;
  readonly blocks: readonly HarnessContentBlock[];
  /** Position in a consecutive tool-call group; omitted for standalone calls. */
  readonly timeline?: 'continue' | 'end';
  /** Open the full payload in a center-pane tab, the way a file opens. */
  readonly onOpenOutput?: OpenOutputBlock;
}

export function ToolCallRow({
  label,
  chip,
  status,
  note,
  blocks,
  timeline,
  onOpenOutput,
}: ToolCallRowProps): React.JSX.Element {
  const failed = status === 'failed';
  const presentation = THREAD_ACTIVITY_STATUS[status];
  const statusText = failed ? null : note ?? (status === 'completed' ? null : presentation.label);
  const [open, setOpen] = useToolDisclosure(failed);
  // A failure that arrives after the row is already on screen must still reveal
  // itself, but only once: reopening on every render would fight the user.
  const announced = useRef(failed);
  useEffect(() => {
    if (failed && !announced.current) {
      announced.current = true;
      setOpen(true);
    }
  }, [failed]);

  const payloads = useMemo(() => toolIoSections(blocks), [blocks]);
  const hasPayload = payloads.length > 0;

  return (
    <div className="relative w-full min-w-0">
      {timeline === 'continue' && (
        <span aria-hidden="true" className="pointer-events-none absolute left-[11px] top-[22px] -bottom-2.5 w-px bg-border-strong" />
      )}
      <div className="flex h-7 w-full min-w-0 items-center">
        {failed ? (
          <div className="flex h-7 min-w-0 flex-1 items-center gap-2 px-[3px]">
            <button
              type="button"
              aria-expanded={hasPayload ? open : undefined}
              disabled={!hasPayload}
              onClick={() => setOpen((current) => !current)}
              aria-label={label}
              className="relative flex size-4 shrink-0 items-center justify-center rounded-sm text-icon-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default"
            >
              <span
                aria-hidden="true"
                className={`transition-transform duration-(--duration-fast) ${open ? 'rotate-0' : '-rotate-90'}`}
              >
                <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
              </span>
            </button>
            <ToolFailurePopover blocks={blocks} {...(note ? { note } : {})} {...(onOpenOutput ? { onOpenOutput } : {})} />
            <button
              type="button"
              disabled={!hasPayload}
              onClick={() => setOpen((current) => !current)}
              className="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default"
            >
              <span
                className="min-w-0 shrink truncate type-caption font-medium text-muted-foreground"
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
              {statusText && (
                <span className="ml-auto shrink-0 type-hint normal-case tracking-normal text-muted-foreground">
                  {statusText}
                </span>
              )}
            </button>
          </div>
        ) : (
          <button
            type="button"
            aria-expanded={hasPayload ? open : undefined}
            disabled={!hasPayload}
            onClick={() => setOpen((current) => !current)}
            className="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-sm px-[3px] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default"
          >
            <span className="relative flex size-4 shrink-0 items-center justify-center text-icon-secondary">
              <span
                aria-hidden="true"
                className={`transition-transform duration-(--duration-fast) ${open ? 'rotate-0' : '-rotate-90'}`}
              >
                <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
              </span>
            </span>
            <span className="relative flex size-4 shrink-0 items-center justify-center text-muted-foreground" aria-hidden="true">
              <FileText className="size-3.5 shrink-0" />
            </span>
            <span
              className="min-w-0 shrink truncate type-caption font-medium text-muted-foreground"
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
            {statusText && (
              <span className="ml-auto shrink-0 type-hint normal-case tracking-normal text-muted-foreground">
                {statusText}
              </span>
            )}
          </button>
        )}
      </div>
      {hasPayload && (
        <div
          className="grid grid-cols-[minmax(0,1fr)] transition-[grid-template-rows,opacity] duration-(--duration-medium) ease-(--ease-emphasized)"
          style={{ gridTemplateRows: open ? '1fr' : '0fr', opacity: open ? 1 : 0 }}
          aria-hidden={!open}
          inert={!open}
        >
          <div className="min-w-0 min-h-0 overflow-hidden">
            <div className={`mb-0.5 ml-2 flex min-w-0 flex-col pl-3 ${timeline ? '' : 'border-l border-border'}`}>
              {payloads.map((section) => (
                <ToolPayloadSection
                  key={section.title}
                  section={section}
                  failed={failed && section.title === 'Output'}
                  {...(onOpenOutput ? { onOpenOutput } : {})}
                />
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
