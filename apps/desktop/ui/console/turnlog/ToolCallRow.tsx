/**
 * One tool call, as one row.
 *
 * The transcript is a list of rows, not a stack of cards. A call collapses to a
 * single 28px line carrying the only two things that identify it, the tool and
 * its target, and reveals its payload on demand. Failures are the exception:
 * they open themselves, because an error the user has to hunt for is an error
 * they will miss.
 *
 * The leading disclosure glyph stays uniform through every tool type, hover,
 * focus, and expansion state.
 */
import { useEffect, useRef, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';

import { ChevronDownGlyph } from '../../shared/icons.js';
import type { HarnessContentBlock } from '../../shared/ipc.js';
import type { ThreadActivityStatus } from './ThreadPrimitives.js';
import {
  formatByteCount,
  isHiddenBlock,
  presentBlock,
  type PresentedBlock,
  type PresentedTone,
} from './tool-presentation.js';

export interface ToolCallRowProps {
  readonly label: string;
  readonly chip: string | null;
  readonly status: ThreadActivityStatus;
  readonly blocks: readonly HarnessContentBlock[];
  /** Open the full payload in a center-pane tab, the way a file opens. */
  readonly onOpenOutput?: (block: HarnessContentBlock, title: string) => void;
}

const TONE_CLASS: Readonly<Record<PresentedTone, string>> = {
  plain: 'text-muted-foreground',
  add: 'text-success',
  remove: 'text-destructive',
  danger: 'text-destructive',
};

/** Kept in step with `ACTIVITY_STATUS` so one call never changes colour by route. */
const STATUS_DOT: Readonly<Record<ThreadActivityStatus, string>> = {
  working: 'bg-act',
  completed: 'bg-primary',
  waiting: 'bg-muted-foreground',
  failed: 'bg-destructive',
  needs_attention: 'bg-destructive',
};

const STATUS_TEXT: Readonly<Record<ThreadActivityStatus, string | null>> = {
  // Terminal states need no word: the dot already says it.
  completed: null,
  working: 'Working',
  waiting: 'Waiting',
  failed: null,
  needs_attention: 'Needs you',
};

function PayloadCodeBlock({ presented }: { presented: PresentedBlock }): React.JSX.Element {
  const [copied, setCopied] = useState(false);
  const copyText = presented.body ?? presented.lines.map((line) => line.text).join('\n');

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(copyText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };

  return (
    <section
      data-tool-payload-code="true"
      className="ml-4 mt-1 min-w-0 overflow-hidden rounded-sm border border-border bg-card shadow-inset-hairline"
      aria-label={`${presented.title} content`}
    >
      <header className="flex h-7 min-w-0 items-center justify-between gap-2 border-b border-border px-2">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="truncate type-mono font-medium text-foreground">{presented.title}</span>
          <span className="truncate type-hint normal-case tracking-normal text-muted-foreground">
            {presented.mediaType ?? 'Text'}
          </span>
        </span>
        <button
          type="button"
          aria-label={`Copy ${presented.title.toLowerCase()}`}
          onClick={() => void copy()}
          className={`shrink-0 rounded-sm px-1.5 py-0.5 type-hint normal-case tracking-normal transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${copied ? 'text-success' : 'text-muted-foreground'}`}
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </header>
      <div className="max-h-80 overflow-x-hidden overflow-y-auto bg-sidebar px-2 py-1.5 type-mono">
        {presented.lines.map((line, index) => (
          <div key={`${index}:${line.text}`} className="grid min-w-0 grid-cols-[2.25rem_minmax(0,1fr)] items-start">
            <span aria-hidden="true" className="select-none pr-2 text-right text-icon-secondary">
              {index + 1}
            </span>
            <span className={`min-w-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere] [word-break:break-word] ${TONE_CLASS[line.tone]}`}>
              {line.text === '' ? '\u00a0' : line.text}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}

/**
 * One payload under an expanded row, independently collapsible.
 *
 * Every payload starts closed. Opening a call is a request to see what it did,
 * not a request to dump its bodies on screen: the titles are the index, and one
 * more click reveals whichever one the user actually wants.
 */
function PayloadSection({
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
        className="group/payload flex h-5 w-full min-w-0 items-center gap-1.5 rounded-sm px-[3px] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
            {presented.lines.length > 0 && <PayloadCodeBlock presented={presented} />}
            {remote && presented.lines.length === 0 && (
              <span className="ml-4 mt-1 type-hint normal-case tracking-normal text-muted-foreground">
                Saved separately because of its size.
              </span>
            )}
            {canOpen && (
              <button
                type="button"
                onClick={() => onOpenOutput?.(block, presented.title)}
                className="ml-4 mt-1 w-fit rounded-sm text-left type-hint normal-case tracking-normal text-muted-foreground underline decoration-transparent underline-offset-2 transition-colors duration-(--duration-fast) hover:text-foreground hover:decoration-current focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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

export function ToolCallRow({
  label,
  chip,
  status,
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
        className="group/row flex h-7 w-full min-w-0 items-center gap-2 rounded-sm px-[3px] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default"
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
        {/*
          The label is whatever the harness called this, and some harnesses put
          the entire command in it. It shrinks and truncates rather than holding
          the row open: a row wider than the pane is a row that pushes the whole
          transcript sideways.
        */}
        <span
          className="min-w-0 shrink truncate type-caption font-medium text-muted-foreground transition-colors duration-(--duration-fast) group-hover/row:text-foreground"
          title={label}
        >
          {label}
        </span>

        {/*
          The chip hugs its text. Stretching it to fill the column turned a short
          path into a wide empty pill and buried the one word that identifies the
          call.
        */}
        {chip && (
          // `inline-block`, not `inline-flex`. `text-overflow: ellipsis` has no
          // effect on a flex container, so an `inline-flex` chip rendered a long
          // command at full length, widened the row past the pane, and let the
          // whole transcript be scrolled sideways.
          <span
            className="inline-block h-5 min-w-0 max-w-full shrink-[3] truncate rounded-sm bg-muted px-1.5 leading-5 type-mono text-muted-foreground shadow-inset-hairline"
            title={chip}
          >
            {chip}
          </span>
        )}

        {STATUS_TEXT[status] && (
          <span className={`ml-auto shrink-0 type-hint normal-case tracking-normal ${failed ? 'text-destructive' : 'text-muted-foreground'}`}>
            {STATUS_TEXT[status]}
          </span>
        )}
      </button>

      {hasPayload && (
        // The explicit `minmax(0, 1fr)` column matters. An implicit `auto` track
        // is sized to its content's max-content width, so one long line inside a
        // payload would widen this grid past its own container.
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
                  <PayloadSection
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
