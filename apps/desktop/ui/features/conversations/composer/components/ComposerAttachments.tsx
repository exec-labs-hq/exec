import { PromptAttachmentChips } from '../attachments/components/PromptAttachmentChips.js';
import type { PromptAttachment } from '../attachments/model/contracts.js';
import type { ComposerContextItem } from '../model/context.js';
import { ComposerContextChips } from './ComposerContextChips.js';

interface ComposerAttachmentsProps {
  attachments: readonly PromptAttachment[];
  contextItems?: readonly ComposerContextItem[];
  layout: 'home' | 'docked';
  onRemove: (id: string) => void;
  onContextCleared?: () => void;
  onRemoveContextItem?: (id: string) => void;
}

/** View-only attachment row aligned to the Home or Docked prompt gutter. */
export function ComposerAttachments({
  attachments,
  contextItems = [],
  layout,
  onRemove,
  onContextCleared,
  onRemoveContextItem,
}: ComposerAttachmentsProps) {
  const gutter = layout === 'home' ? 'px-0' : 'px-4';
  return (
    <>
      {contextItems.length > 0 && (
        <div className={'flex flex-wrap items-center gap-1 pb-1.5 pt-1.5 ' + gutter}>
          <ComposerContextChips
            contextItems={contextItems}
            onContextCleared={onContextCleared}
            onRemoveContextItem={onRemoveContextItem}
          />
        </div>
      )}
      <PromptAttachmentChips attachments={attachments} onRemove={onRemove} className={gutter} />
    </>
  );
}
