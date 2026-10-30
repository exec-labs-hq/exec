import { Markdown } from '@astryxdesign/core/Markdown';
import { Icon } from '@astryxdesign/core/Icon';
import { Lightbulb } from 'lucide-react';
import { useState } from 'react';
import { ChevronDownGlyph } from '../../../../components/icons/index.js';

/**
 * A coding agent's reasoning ("thinking"), kept visually apart from its answer.
 *
 * Reasoning is expanded by default, live or saved, and a person can collapse it.
 * It is muted, compact, and never treated as answer text. A saved thought is parsed as Markdown
 * only once it has been opened, so a long transcript of collapsed thoughts costs nothing to mount.
 */
export function ThreadReasoning({ text, streaming = false, timeline }: {
  text: string;
  streaming?: boolean;
  timeline?: 'continue' | 'end';
}): React.JSX.Element {
  const [opened, setOpened] = useState(true);
  return (
    <div className="relative w-full min-w-0">
      {timeline === 'continue' && (
        <span aria-hidden="true" className="pointer-events-none absolute left-[11px] top-[22px] -bottom-2.5 w-px bg-border-strong" />
      )}
      <details
        className="group w-full min-w-0"
        open
        onToggle={(event) => { if (event.currentTarget.open) setOpened(true); }}
      >
        <summary className="flex h-7 w-fit cursor-pointer list-none items-center gap-2 rounded-sm px-[3px] text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <span className="flex size-4 shrink-0 items-center justify-center text-icon-secondary" aria-hidden="true">
            <span className="-rotate-90 transition-transform duration-(--duration-fast) group-open:rotate-0">
              <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
            </span>
          </span>
          <span className="relative flex size-4 shrink-0 items-center justify-center text-muted-foreground" aria-hidden="true">
            <Lightbulb className="size-3.5 shrink-0" />
          </span>
          <span className={streaming ? 'type-caption text-shimmer' : 'type-caption'}>{streaming ? 'Thinking' : 'Thought'}</span>
        </summary>
        {(streaming || opened) && (
          <div className={`mt-1 ml-2 min-w-0 pl-3 break-words [overflow-wrap:anywhere] text-muted-foreground ${timeline ? '' : 'border-l border-border'}`}>
            <Markdown density="compact" headingLevelStart={4} isStreaming={streaming} contentWidth="100%">
              {text}
            </Markdown>
          </div>
        )}
      </details>
    </div>
  );
}
