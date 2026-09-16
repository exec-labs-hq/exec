import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from 'react';

import type { ComposerContextItem, ComposerSendFailure, ComposerSubmitRequest } from '../model/contracts.js';
import {
  useWorkspaceComposerDestination,
  type WorkspaceComposerDestination,
  type WorkspaceComposerDestinationActionsPort,
  type WorkspaceComposerDestinationStatePort,
} from '../workspace/useWorkspaceComposerDestination.js';
import type { PromptPastedTextAttachment } from '../attachments/public.js';

type Setter<Value> = Dispatch<SetStateAction<Value>>;
type WorkspaceState = Omit<
  WorkspaceComposerDestinationStatePort,
  'pinnedDocumentTabId' | 'pinnedTerminalTabId'
>;
type WorkspaceActions = Omit<
  WorkspaceComposerDestinationActionsPort,
  'setPinnedDocumentTabId' | 'setPinnedTerminalTabId'
>;

export interface ComposerRuntimeHomePort {
  pendingComposerPastedText: readonly PromptPastedTextAttachment[];
  pendingComposerText: string;
  takePendingComposerPastedText: (attachments: readonly PromptPastedTextAttachment[]) => void;
  takePendingComposerText: (text: string) => void;
}

export interface UseComposerRuntimeOptions {
  home: ComposerRuntimeHomePort;
  workspace: WorkspaceState;
}

export interface UseComposerRuntimeActions {
  workspace: WorkspaceActions;
}

export interface ComposerRuntime extends WorkspaceComposerDestination {
  contextItems: readonly ComposerContextItem[];
  focusRequest: number;
  initialPastedTextAttachments: readonly PromptPastedTextAttachment[];
  initialText: string;
  onContextCleared: () => void;
  onContextConsumed: () => void;
  onAttachReviewContext: (items: readonly ComposerContextItem[]) => void;
  onInitialPastedTextAttachmentsApplied: (attachments: readonly PromptPastedTextAttachment[]) => void;
  onInitialTextApplied: (text: string) => void;
  onRemoveContextItem: (id: string) => void;
  onSendFailureHandled: (id: number) => void;
  onSubmitRequestHandled: (id: number) => void;
  reviewFindingRequestId: { current: number };
  sendFailure: ComposerSendFailure | null;
  setComposerContext: Setter<ComposerContextItem[]>;
  setComposerSendFailure: Setter<ComposerSendFailure | null>;
  setComposerSubmitRequest: Setter<ComposerSubmitRequest | null>;
  setWorkspaceComposerFocusRequest: Setter<number>;
  submitRequest: ComposerSubmitRequest | null;
}

/**
 * Owns the persistent dock Composer's cross-surface state without duplicating
 * Workspace tab state. Context stays attached while a destination changes;
 * Home seeds are acknowledged only by the Composer that adopted them.
 */
export function useComposerRuntime({ home, workspace }: UseComposerRuntimeOptions, {
  workspace: workspaceActions,
}: UseComposerRuntimeActions): ComposerRuntime {
  const [pinnedPromptDocumentId, setPinnedPromptDocumentId] = useState<string | null>(null);
  const [pinnedPromptTerminalTabId, setPinnedPromptTerminalTabId] = useState<string | null>(null);
  const [workspaceComposerFocusRequest, setWorkspaceComposerFocusRequest] = useState(0);
  const [composerContext, setComposerContext] = useState<ComposerContextItem[]>([]);
  const [composerSubmitRequest, setComposerSubmitRequest] = useState<ComposerSubmitRequest | null>(null);
  const [composerSendFailure, setComposerSendFailure] = useState<ComposerSendFailure | null>(null);
  const reviewFindingRequestId = useRef(0);
  const destination = useWorkspaceComposerDestination({
    ...workspace,
    pinnedDocumentTabId: pinnedPromptDocumentId,
    pinnedTerminalTabId: pinnedPromptTerminalTabId,
  }, {
    ...workspaceActions,
    setPinnedDocumentTabId: setPinnedPromptDocumentId,
    setPinnedTerminalTabId: setPinnedPromptTerminalTabId,
  });
  const onContextCleared = useCallback(() => {
    setComposerContext([]);
  }, []);
  const onAttachReviewContext = useCallback((items: readonly ComposerContextItem[]) => {
    setComposerContext((current) => {
      const known = new Set(current.map((item) => item.id));
      return [...current, ...items.filter((item) => !known.has(item.id))];
    });
  }, []);
  const onRemoveContextItem = useCallback((id: string) => {
    setComposerContext((current) => current.filter((item) => item.id !== id));
  }, []);
  const onSendFailureHandled = useCallback((id: number) => {
    setComposerSendFailure((current) => current?.id === id ? null : current);
  }, []);
  const onSubmitRequestHandled = useCallback((id: number) => {
    setComposerSubmitRequest((current) => current?.id === id ? null : current);
  }, []);

  return {
    ...destination,
    contextItems: composerContext,
    focusRequest: workspaceComposerFocusRequest,
    initialPastedTextAttachments: home.pendingComposerPastedText,
    initialText: home.pendingComposerText,
    onAttachReviewContext,
    onContextCleared,
    onContextConsumed: onContextCleared,
    onInitialPastedTextAttachmentsApplied: home.takePendingComposerPastedText,
    onInitialTextApplied: home.takePendingComposerText,
    onRemoveContextItem,
    onSendFailureHandled,
    onSubmitRequestHandled,
    reviewFindingRequestId,
    sendFailure: composerSendFailure,
    setComposerContext,
    setComposerSendFailure,
    setComposerSubmitRequest,
    setWorkspaceComposerFocusRequest,
    submitRequest: composerSubmitRequest,
  };
}
