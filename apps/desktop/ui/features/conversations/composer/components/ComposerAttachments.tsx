import { PromptAttachmentChips } from '../attachments/components/PromptAttachmentChips.js';
import type { PromptAttachment } from '../attachments/model/contracts.js';

interface ComposerAttachmentsProps {
  attachments: readonly PromptAttachment[];
  layout: 'home' | 'docked';
  onRemove: (id: string) => void;
}

/** View-only attachment row aligned to the Home or Docked prompt gutter. */
export function ComposerAttachments({
  attachments,
  layout,
  onRemove,
}: ComposerAttachmentsProps) {
  return (
    <PromptAttachmentChips
      attachments={attachments}
      onRemove={onRemove}
      className={layout === 'home' ? 'px-0' : 'px-4'}
    />
  );
}
