import { useEffect, useRef, useState } from 'react';

import {
  CONVERSATION_PAGE_SIZE,
  type ConversationListItem,
} from '../../../../entities/harness/model/conversation.js';
import { showErrorToast } from '../../../../components/toast.js';
import { listHarnessConversationPage } from '../../../../platform/tauri/harness/conversations.js';
import { mergeAppend } from '../../model/list.js';
import type { PromptDestinationOptions } from '../model/prompt-destination.js';

type LoadingState = 'idle' | 'first' | 'more';

interface UsePromptDestinationPickerOptions {
  options: PromptDestinationOptions;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpeningChange?: (opening: boolean) => void;
}

/** Cursor-paged conversation state for the prompt destination listbox. */
export function usePromptDestinationPicker({
  options,
  open,
  onOpenChange,
  onOpeningChange,
}: UsePromptDestinationPickerOptions) {
  const [items, setItems] = useState<ConversationListItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState<LoadingState>('idle');
  const [loadError, setLoadError] = useState(false);
  const [selectionError, setSelectionError] = useState(false);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const generationRef = useRef(0);
  const { threadId, onOpenConversation } = options;

  useEffect(() => {
    const generation = ++generationRef.current;
    if (!open || !threadId) {
      setItems([]);
      setNextCursor(null);
      setLoading('idle');
      setLoadError(false);
      setSelectionError(false);
      return;
    }
    setItems([]);
    setNextCursor(null);
    setLoading('first');
    setLoadError(false);
    setSelectionError(false);
    void listHarnessConversationPage(threadId, null, CONVERSATION_PAGE_SIZE)
      .then((page) => {
        if (generation !== generationRef.current) return;
        setItems(page.items);
        setNextCursor(page.nextCursor);
      })
      .catch(() => {
        if (generation === generationRef.current) setLoadError(true);
      })
      .finally(() => {
        if (generation === generationRef.current) setLoading('idle');
      });
    return () => {
      if (generation === generationRef.current) generationRef.current += 1;
    };
  }, [open, threadId]);

  const retryFirstPage = (): void => {
    const generation = ++generationRef.current;
    setItems([]);
    setNextCursor(null);
    setLoading('first');
    setLoadError(false);
    void listHarnessConversationPage(threadId, null, CONVERSATION_PAGE_SIZE)
      .then((page) => {
        if (generation !== generationRef.current) return;
        setItems(page.items);
        setNextCursor(page.nextCursor);
      })
      .catch(() => {
        if (generation === generationRef.current) setLoadError(true);
      })
      .finally(() => {
        if (generation === generationRef.current) setLoading('idle');
      });
  };

  const loadMore = (): void => {
    if (!nextCursor || loading !== 'idle') return;
    const cursor = nextCursor;
    const generation = generationRef.current;
    setLoading('more');
    setLoadError(false);
    void listHarnessConversationPage(threadId, cursor, CONVERSATION_PAGE_SIZE)
      .then((page) => {
        if (generation !== generationRef.current) return;
        setItems((current) => mergeAppend(current, page.items));
        setNextCursor(page.nextCursor);
      })
      .catch(() => {
        if (generation === generationRef.current) setLoadError(true);
      })
      .finally(() => {
        if (generation === generationRef.current) setLoading('idle');
      });
  };

  const selectConversation = async (item: ConversationListItem): Promise<void> => {
    if (openingId) return;
    setOpeningId(item.conversationId);
    setSelectionError(false);
    onOpeningChange?.(true);
    try {
      if (await onOpenConversation(item)) {
        onOpenChange(false);
      } else {
        setSelectionError(true);
        showErrorToast("Couldn't switch conversation. Try again.", 'dest:select');
      }
    } catch {
      setSelectionError(true);
      showErrorToast("Couldn't switch conversation. Try again.", 'dest:select');
    } finally {
      setOpeningId(null);
      onOpeningChange?.(false);
    }
  };

  return {
    items,
    loading,
    loadError,
    selectionError,
    openingId,
    hasNextPage: nextCursor !== null,
    loadMore,
    retryFirstPage,
    selectConversation,
  };
}
