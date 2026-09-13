/** Right-aligned committed user utterance with long-message folding. */
import { useState } from 'react';
import { Markdown } from '@astryxdesign/core/Markdown';
import { openExternalUrl } from '../../shared/ipc.js';

export function UserMessage({ text, streaming = false, anchorId }: { text: string; streaming?: boolean; anchorId?: string }): React.JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const long = text.length > 420 || text.split('\n').length > 6;
  return (
    <div className="flex justify-end" id={anchorId}>
      <div className="w-fit max-w-[min(100%,520px)] rounded-card border border-border bg-user-message px-4 py-2.5 text-[13.5px] leading-5 text-foreground">
        <div
          className={
            `break-words [overflow-wrap:anywhere] [word-break:break-word] ${long && !expanded ? 'max-h-11 overflow-hidden' : ''} ` +
            (streaming ? 'italic opacity-80' : '')
          }
        >
          <Markdown
            density="compact"
            headingLevelStart={3}
            isStreaming={streaming}
            autolink="gfm"
            contentWidth="100%"
            onLinkClick={(href, event) => {
              event.preventDefault();
              if (/^https?:\/\//i.test(href)) void openExternalUrl(href);
              return false;
            }}
          >
            {text || '…'}
          </Markdown>
        </div>
        {long && (
          <button type="button" onClick={() => setExpanded((value) => !value)} className="mt-1.5 text-[10.5px] text-muted-foreground hover:text-foreground">
            {expanded ? 'show less' : 'show more'}
          </button>
        )}
      </div>
    </div>
  );
}
