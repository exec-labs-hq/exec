import { useId, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';

import { ChevronRightGlyph } from '../../../components/icons/index.js';
import { HarnessThreadView } from '../../conversations/transcript/public.js';
import { LOOP_CARD, LoopCardGroup } from './LoopCardGroup.js';

/**
 * The chat the agent had during this Run, read only. The transcript mounts only while the card is
 * open, so a closed card holds no conversation subscription.
 */
export function LoopRunConversation({ conversationId }: { conversationId: string | null }): React.JSX.Element {
  const [open, setOpen] = useState(true);
  const headingId = useId();
  if (!conversationId) {
    return (
      <LoopCardGroup title="Conversation">
        <p className="px-4 py-3.5 type-caption text-muted-foreground">No conversation is available for this Run.</p>
      </LoopCardGroup>
    );
  }
  return (
    <details className={`group ${LOOP_CARD}`} open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="flex h-9 cursor-pointer list-none items-center gap-2 px-3.5 outline-none interactive-surface focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <span
          aria-hidden="true"
          className="flex shrink-0 text-muted-foreground transition-transform duration-(--duration-fast) group-open:rotate-90"
        >
          <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
        </span>
        <h2 id={headingId} className="type-hint normal-case tracking-normal text-muted-foreground">Conversation</h2>
      </summary>
      {open && (
        <div className="flex max-h-112 min-h-24 flex-col border-t border-border">
          <HarnessThreadView
            key={conversationId}
            conversationId={conversationId}
            readOnly
            scrollLabelledBy={headingId}
            emptyContent={<p className="my-auto py-12 text-center type-caption text-muted-foreground">Nothing was said in this Run yet.</p>}
          />
        </div>
      )}
    </details>
  );
}
