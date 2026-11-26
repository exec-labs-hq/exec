import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react';

import type { ComposerDraftAck, ComposerDraftRequest } from '../model/draft-request.js';
import type { PromptAttachment } from '../attachments/public.js';

interface UseComposerDraftRequestOptions {
  request: ComposerDraftRequest | null | undefined;
  onHandled: ((ack: ComposerDraftAck) => void | 'submit') | undefined;
  onSubmit?: (request: ComposerDraftRequest) => void;
  /** Identity of the document, Canvas, chat, or workspace draft that can accept the request. */
  scopedTabId: string | null;
  text: string;
  setText: Dispatch<SetStateAction<string>>;
  setAttachments?: Dispatch<SetStateAction<PromptAttachment[]>>;
}

/** Applies each request once. The applying composer can submit a claimed transfer. */
export function useComposerDraftRequest({ request, onHandled, onSubmit, scopedTabId, text, setText, setAttachments }: UseComposerDraftRequestOptions): void {
  const answered = useRef<number | null>(null);
  useEffect(() => {
    if (!request || request.id === answered.current) return;
    answered.current = request.id;
    if (scopedTabId !== request.targetTabId) { onHandled?.({ id: request.id, status: 'stale' }); return; }
    if (text.trim() && !request.replace) {
      if (request.preserveDraft) {
        const existing = text.trim();
        const incoming = request.text.trim();
        if (!existing.includes(incoming)) {
          const separator = request.text.endsWith(' ') || request.text.endsWith('\n') ? '' : '\n\n';
          setText(`${request.text}${separator}${existing}`);
        }
        if (request.attachments?.length) {
          setAttachments?.((prev) => [...prev, ...request.attachments!]);
        }
        if (onHandled?.({ id: request.id, status: 'applied' }) === 'submit') onSubmit?.(request);
        return;
      }
      onHandled?.({ id: request.id, status: 'kept' });
      return;
    }
    setText(request.text);
    if (request.attachments) setAttachments?.([...request.attachments]);
    if (onHandled?.({ id: request.id, status: 'applied' }) === 'submit') onSubmit?.(request);
    // The request is the trigger; the draft and target are read when it fires.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);
}
