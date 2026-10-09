import { useEffect, useRef, useState } from 'react';

import type { PromptAttachment, PromptPastedTextAttachment } from '../attachments/public.js';

interface UseComposerDraftStateOptions {
  initialPastedTextAttachments: readonly PromptPastedTextAttachment[];
  initialText?: string;
  onInitialPastedTextAttachmentsApplied?: (attachments: readonly PromptPastedTextAttachment[]) => void;
  onInitialTextApplied?: (text: string) => void;
}

/** Owns a composer draft and applies incoming one-shot Home handoffs once. */
export function useComposerDraftState({
  initialPastedTextAttachments,
  initialText,
  onInitialPastedTextAttachmentsApplied,
  onInitialTextApplied,
}: UseComposerDraftStateOptions) {
  const [text, setText] = useState(initialText ?? '');
  const [attachments, setAttachments] = useState<PromptAttachment[]>([]);
  const appliedInitialTextRef = useRef<string | null>(null);
  useEffect(() => {
    // Once the text is taken, the same text may be offered again (a prompt restored a second time).
    if (!initialText) { appliedInitialTextRef.current = null; return; }
    if (initialText === appliedInitialTextRef.current) return;
    appliedInitialTextRef.current = initialText;
    setText(initialText);
    onInitialTextApplied?.(initialText);
  }, [initialText, onInitialTextApplied]);

  const initialPastedTextKey = initialPastedTextAttachments.map((attachment) => attachment.id).join('|');
  const appliedInitialPastedTextRef = useRef<string | null>(null);
  useEffect(() => {
    if (!initialPastedTextKey || initialPastedTextKey === appliedInitialPastedTextRef.current) return;
    appliedInitialPastedTextRef.current = initialPastedTextKey;
    setAttachments((current) => current.length === 0 ? [...initialPastedTextAttachments] : current);
    onInitialPastedTextAttachmentsApplied?.(initialPastedTextAttachments);
  }, [initialPastedTextAttachments, initialPastedTextKey, onInitialPastedTextAttachmentsApplied]);

  const clearDraft = (): void => {
    setText('');
    setAttachments([]);
  };

  return { attachments, clearDraft, setAttachments, setText, text };
}
