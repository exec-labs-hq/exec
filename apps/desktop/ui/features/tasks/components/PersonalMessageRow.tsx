import { memo } from 'react';

import { AssistantMessageFooter, AttachmentCard, ThreadAssistantMessage, UserMessageCopy } from '../../conversations/transcript/public.js';
import type { PersonalMessage } from '../model/personal-types.js';

const BUBBLE = 'ml-auto min-w-0 w-fit max-w-[min(100%,520px)] whitespace-pre-wrap break-words [overflow-wrap:anywhere] rounded-card border border-border bg-user-message px-3.5 py-2 text-transcript text-foreground select-text';

/** The person's words with their real attachment cards, or the assistant's markdown. */
export const PersonalMessageRow = memo(function PersonalMessageRow({ message, onOpenAttachment, onFork, showFooter = false }: {
  message: PersonalMessage;
  /** True only for the latest assistant reply. */
  showFooter?: boolean;
  /** Continues the task on another agent through this message. Absent hides the fork button. */
  onFork?: (messageId: string, harnessId: string, displayName: string) => void;
  onOpenAttachment: (messageId: string, index: number) => void;
}): React.JSX.Element {
  if (message.role === 'assistant') {
    return (
      <div className="flex w-full min-w-0 flex-col gap-1.5">
        <ThreadAssistantMessage content={message.text} messageKey={message.viewKey} />
        {showFooter && message.createdAt !== undefined && <AssistantMessageFooter content={message.text} createdAt={message.createdAt}
          onForkToManaged={onFork && ((harnessId, displayName) => onFork(message.id, harnessId, displayName))} />}
      </div>
    );
  }
  return (
    <UserMessageCopy text={message.text}>
      {message.attachments?.map((attachment, index) => (
        <AttachmentCard key={`${message.id}-att-${index}`} name={attachment.name} path={attachment.path}
          isPastedText={attachment.isPastedText} onClick={() => onOpenAttachment(message.id, index)} />
      ))}
      {message.text && <div className={BUBBLE}>{message.text}</div>}
    </UserMessageCopy>
  );
});
