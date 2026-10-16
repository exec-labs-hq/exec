import type { OpenOutputBlock } from '../model/output-open.js';
/**
 * One tool call, as one row.
 *
 * A call collapses to a single line carrying its tool and target, and reveals
 * payloads on demand. Failures open once when they arrive so they are visible.
 */
import { Icon } from '@astryxdesign/core/Icon';
import { useEffect, useMemo, useRef, type ReactNode } from 'react';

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

const ROW_CLASS = 'flex h-7 min-w-0 flex-1 items-center gap-2 rounded-sm text-left';

/**
 * A row that can open is a button. One with nothing to reveal is plain text, not a dead control.
 * `expanded` is set only where this control is the row's disclosure; a second control beside it
 * leaves it unset so the state is announced once.
 */
function ToolRowShell({ toggle, className = '', children }: {
  readonly toggle: { readonly expanded?: boolean; readonly onToggle: () => void } | null;
  readonly className?: string;
  readonly children: ReactNode;
}): React.JSX.Element {
  const layout = `${ROW_CLASS} ${className}`;
  if (!toggle) return <div className={layout}>{children}</div>;
  return (
    <button
      type="button"
      aria-expanded={toggle.expanded}
      onClick={toggle.onToggle}
      className={`${layout} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`}
    >
      {children}
    </button>
  );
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
  const toggle = () => setOpen((current) => !current);

  return (
    <div className="relative w-full min-w-0">
      {timeline === 'continue' && (
        <span aria-hidden="true" className="pointer-events-none absolute left-[11px] top-[22px] -bottom-2.5 w-px bg-border-strong" />
      )}
      <div className="flex h-7 w-full min-w-0 items-center">
        {failed ? (
          <div className="flex h-7 min-w-0 flex-1 items-center gap-2 px-[3px]">
            {hasPayload ? (
              <button
                type="button"
                aria-expanded={open}
                onClick={toggle}
                aria-label={label}
                className="relative flex size-4 shrink-0 items-center justify-center rounded-sm text-icon-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span
                  aria-hidden="true"
                  className={`transition-transform duration-(--duration-fast) ${open ? 'rotate-0' : '-rotate-90'}`}
                >
                  <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
                </span>
              </button>
            ) : (
              <span aria-hidden="true" className="size-4 shrink-0" />
            )}
            <ToolFailurePopover blocks={blocks} {...(note ? { note } : {})} {...(onOpenOutput ? { onOpenOutput } : {})} />
            <ToolRowShell toggle={hasPayload ? { onToggle: toggle } : null}>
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
            </ToolRowShell>
          </div>
        ) : (
          <ToolRowShell className="px-[3px]" toggle={hasPayload ? { expanded: open, onToggle: toggle } : null}>
            <span className="relative flex size-4 shrink-0 items-center justify-center text-icon-secondary">
              {hasPayload && (
                <span
                  aria-hidden="true"
                  className={`transition-transform duration-(--duration-fast) ${open ? 'rotate-0' : '-rotate-90'}`}
                >
                  <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
                </span>
              )}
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
          </ToolRowShell>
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
