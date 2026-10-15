import { Markdown } from '@astryxdesign/core/Markdown';
import { ChevronRight } from 'lucide-react';
import { useState } from 'react';

/**
 * A coding agent's reasoning ("thinking"), kept visually apart from its answer.
 *
 * Live reasoning opens as it streams; saved reasoning rests as one quiet line a person can expand.
 * It is muted, compact, and never treated as answer text. A saved thought is parsed as Markdown
 * only once it has been opened, so a long transcript of collapsed thoughts costs nothing to mount.
 */
export function ThreadReasoning({ text, streaming = false }: {
  text: string;
  streaming?: boolean;
}): React.JSX.Element {
  const [opened, setOpened] = useState(false);
  return (
    <details
      className="group w-full min-w-0 py-0.5"
      open={streaming}
      onToggle={(event) => { if (event.currentTarget.open) setOpened(true); }}
    >
      <summary className="flex w-fit cursor-pointer list-none items-center gap-2 rounded-sm py-0.5 text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <ChevronRight className="h-3 w-3 shrink-0 transition-transform duration-(--duration-fast) group-open:rotate-90" aria-hidden="true" />
        <span className="type-caption">{streaming ? 'Thinking' : 'Thought'}</span>
      </summary>
      {(streaming || opened) && (
        <div className="mt-1 min-w-0 border-l border-border pl-3 break-words [overflow-wrap:anywhere] text-muted-foreground">
          <Markdown density="compact" headingLevelStart={4} isStreaming={streaming} contentWidth="100%">
            {text}
          </Markdown>
        </div>
      )}
    </details>
  );
}
