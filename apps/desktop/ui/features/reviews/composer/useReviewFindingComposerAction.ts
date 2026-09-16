import { useCallback, type Dispatch, type SetStateAction } from 'react';

import type { ReviewFindingContext } from '../../../entities/workspace-tab/model/types.js';
import {
  FIX_REVIEW_FINDING_PROMPT,
  reviewFindingContext,
  reviewFindingGroupContext,
  type ComposerContextItem,
  type ComposerSubmitRequest,
} from '../../conversations/composer/context/public.js';

interface UseReviewFindingComposerActionOptions {
  setComposerContext: Dispatch<SetStateAction<ComposerContextItem[]>>;
  setComposerSubmitRequest: Dispatch<SetStateAction<ComposerSubmitRequest | null>>;
  setVoiceMode: Dispatch<SetStateAction<boolean>>;
  setWorkspaceComposerFocusRequest: Dispatch<SetStateAction<number>>;
}

/** Attaches a review finding and asks the existing composer to fix it. */
export function useReviewFindingComposerAction({
  setComposerContext,
  setComposerSubmitRequest,
  setVoiceMode,
  setWorkspaceComposerFocusRequest,
}: UseReviewFindingComposerActionOptions): {
  fixReviewFindingWithAI: (finding: ReviewFindingContext) => void;
} {
  const fixReviewFindingWithAI = useCallback((finding: ReviewFindingContext): void => {
    const item = finding.group
      ? reviewFindingGroupContext(finding.group)
      : reviewFindingContext(finding.comment);
    setComposerContext((current) => current.some((known) => known.id === item.id)
      ? current
      : [...current, item]);
    setVoiceMode(false);
    setComposerSubmitRequest((current) => ({
      id: (current?.id ?? 0) + 1,
      text: FIX_REVIEW_FINDING_PROMPT,
    }));
    setWorkspaceComposerFocusRequest((request) => request + 1);
  }, [setComposerContext, setComposerSubmitRequest, setVoiceMode, setWorkspaceComposerFocusRequest]);

  return { fixReviewFindingWithAI };
}
