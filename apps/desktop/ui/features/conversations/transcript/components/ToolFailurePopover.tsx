import { Icon } from '@astryxdesign/core/Icon';
import { Popover } from '@astryxdesign/core/Popover';
import { useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import { XGlyph } from '../../../../components/icons/index.js';
import type { HarnessContentBlock } from '../../../../entities/harness/model/content.js';
import { toolFailureDetail } from '../model/tool-presentation/failure-detail.js';
import { toolFailureNote } from '../model/tool-presentation.js';

export function ToolFailurePopover({ blocks, note, onOpenOutput }: {
  blocks: readonly HarnessContentBlock[];
  note?: string;
  onOpenOutput?: (block: HarnessContentBlock, title: string) => void;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const detail = toolFailureDetail(blocks);
  const exit = toolFailureNote(blocks);
  const remote = detail.block?.storage.kind === 'artifact';
  return (
    <Popover label="Tool error" isOpen={open} onOpenChange={setOpen} isModal={false}
      width="min(24rem, calc(100vw - 2rem))" placement="below" alignment="start" hasCloseButton={false}
      style={{ padding: 0 }}
      className="overflow-hidden rounded-card border border-border-strong bg-floating-panel shadow-floating"
      content={(
        <div className="flex max-h-[min(16rem,calc(100dvh-3rem))] min-h-0 flex-col">
          <header className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
            <span className="type-caption font-medium text-foreground">{detail.title}</span>
            {exit && <span className="rounded-sm bg-muted px-1.5 py-0.5 type-mono text-muted-foreground">{exit}</span>}
            <button type="button" aria-label="Close error details" onClick={() => setOpen(false)}
              className="ml-auto flex size-6 items-center justify-center rounded-sm text-muted-foreground interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <Icon icon={XGlyph} size="xsm" color="inherit" />
            </button>
          </header>
          <div tabIndex={0} aria-label="Error content"
            className="min-h-0 overflow-auto p-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
            {note && <p className="mb-2 type-caption text-muted-foreground">{note}</p>}
            {detail.text ? <pre className="whitespace-pre-wrap break-words type-mono text-foreground [overflow-wrap:anywhere]">{detail.text}</pre>
              : <p className="type-caption text-muted-foreground">{remote ? 'These details are saved in the full output.' : 'No error details were recorded.'}</p>}
          </div>
          {(remote || detail.truncated) && (
            <footer className="flex shrink-0 items-center justify-between gap-2 border-t border-border px-3 py-2 type-hint normal-case tracking-normal text-muted-foreground">
              <span>{detail.truncated ? 'Showing the first 20,000 characters.' : 'Saved separately.'}</span>
              {onOpenOutput && detail.block && <button type="button" className="rounded-sm text-primary interactive-surface hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => { if (detail.block) onOpenOutput(detail.block, detail.title); setOpen(false); }}>View full output</button>}
            </footer>
          )}
        </div>
      )}>
      <button type="button" aria-label={exit ? `View error details (${exit})` : 'View error details'} title="View error details"
        className="relative flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">
        <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
      </button>
    </Popover>
  );
}
