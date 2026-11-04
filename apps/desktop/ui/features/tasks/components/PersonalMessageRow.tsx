import { AttachmentCard, ThreadAssistantMessage } from '../../conversations/transcript/public.js';
import type { PersonalMessage } from '../model/personal-types.js';

const BUBBLE = 'ml-auto min-w-0 w-fit max-w-[min(100%,520px)] whitespace-pre-wrap break-words [overflow-wrap:anywhere] rounded-card border border-border bg-user-message px-3.5 py-2 text-transcript text-foreground select-text';

/** The person's words with their real attachment cards, or the assistant's markdown. */
export function PersonalMessageRow({ message, onOpenAttachment }: {
  message: PersonalMessage;
  onOpenAttachment: (messageId: string, index: number) => void;
}): React.JSX.Element {
  if (message.role === 'assistant') return <ThreadAssistantMessage content={message.text} />;
  return (
    <div className="flex w-full min-w-0 flex-col items-end gap-2">
      {message.attachments?.map((attachment, index) => (
        <AttachmentCard key={`${message.id}-att-${index}`} name={attachment.name} path={attachment.path}
          isPastedText={attachment.isPastedText} onClick={() => onOpenAttachment(message.id, index)} />
      ))}
      {message.text && <div className={BUBBLE}>{message.text}</div>}
    </div>
  );
}
