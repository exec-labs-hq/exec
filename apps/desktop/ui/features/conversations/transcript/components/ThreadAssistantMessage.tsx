import { Markdown } from '@astryxdesign/core/Markdown';
import type { ThreadAssistantMessageProps } from '../model/thread-primitives.js';

/** Visible assistant text only. This component deliberately has no hidden-reasoning API. */
export function ThreadAssistantMessage({ content, streaming = false, onOpenLink }: ThreadAssistantMessageProps): React.JSX.Element {
  return (
    <div
      className="mx-auto w-full min-w-0 max-w-full break-words [overflow-wrap:anywhere] [word-break:break-word] text-transcript text-foreground"
      aria-live={streaming ? 'polite' : undefined}
    >
      <Markdown
        density="default"
        headingLevelStart={3}
        isStreaming={streaming}
        autolink="gfm"
        contentWidth="100%"
        contentAlign="center"
        onLinkClick={(href, event) => {
          event.preventDefault();
          onOpenLink?.(href);
          return false;
        }}
      >
        {content}
      </Markdown>
    </div>
  );
}
