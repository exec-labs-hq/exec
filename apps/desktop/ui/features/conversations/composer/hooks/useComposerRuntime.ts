import { useCallback, useState, type Dispatch, type SetStateAction } from 'react';

import type { ComposerContextItem, ComposerSendFailure, ComposerSubmitRequest } from '../model/contracts.js';
import {
  useWorkspaceComposerDestination,
  type WorkspaceComposerDestination,
  type WorkspaceComposerDestinationActionsPort,
  type WorkspaceComposerDestinationStatePort,
} from '../workspace/useWorkspaceComposerDestination.js';
import type { PromptPastedTextAttachment } from '../attachments/public.js';
import { useComposerDraftRequestSlot, type ComposerDraftRequestSlot } from './useComposerDraftRequestSlot.js';
import { resolveComposerDraftContext } from '../model/draft-request.js';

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
  /** A new account or workspace releases pending prefill requests. */
  lifetimeKey: string;
}

export interface UseComposerRuntimeActions {
  workspace: WorkspaceActions;
}

export interface ComposerRuntime extends WorkspaceComposerDestination, ComposerDraftRequestSlot {
  draftContextId: string;
  contextItems: readonly ComposerContextItem[];
  focusRequest: number;
  initialPastedTextAttachments: readonly PromptPastedTextAttachment[];
  initialText: string;
  onContextCleared: () => void;
  onContextConsumed: () => void;
  onInitialPastedTextAttachmentsApplied: (attachments: readonly PromptPastedTextAttachment[]) => void;
  onInitialTextApplied: (text: string) => void;
  onRemoveContextItem: (id: string) => void;
  onSendFailureHandled: (id: number) => void;
  onSubmitRequestHandled: (id: number) => void;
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
export function useComposerRuntime({ home, workspace, lifetimeKey }: UseComposerRuntimeOptions, {
  workspace: workspaceActions,
}: UseComposerRuntimeActions): ComposerRuntime {
  const [pinnedPromptDocumentId, setPinnedPromptDocumentId] = useState<string | null>(null);
  const [pinnedPromptTerminalTabId, setPinnedPromptTerminalTabId] = useState<string | null>(null);
  const [workspaceComposerFocusRequest, setWorkspaceComposerFocusRequest] = useState(0);
  const [composerContext, setComposerContext] = useState<ComposerContextItem[]>([]);
  const [composerSubmitRequest, setComposerSubmitRequest] = useState<ComposerSubmitRequest | null>(null);
  const [composerSendFailure, setComposerSendFailure] = useState<ComposerSendFailure | null>(null);
  const destination = useWorkspaceComposerDestination({
    ...workspace,
    pinnedDocumentTabId: pinnedPromptDocumentId,
    pinnedTerminalTabId: pinnedPromptTerminalTabId,
  }, {
    ...workspaceActions,
    setPinnedDocumentTabId: setPinnedPromptDocumentId,
    setPinnedTerminalTabId: setPinnedPromptTerminalTabId,
  });
  const draftContextId = resolveComposerDraftContext({
    taskConversationId: workspace.activeTaskConversationId,
    hasActiveThread: workspace.hasActiveThread,
    documentTabId: destination.promptDocument?.id ?? null,
    canvasTabId: null,
    ownerTabId: destination.composerOwnerTab?.id ?? null,
  });
  const draftSlot = useComposerDraftRequestSlot({ lifetimeKey, scopedTabId: draftContextId });
  const onContextCleared = useCallback(() => {
    setComposerContext([]);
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
    ...draftSlot,
    draftContextId,
    contextItems: composerContext,
    focusRequest: workspaceComposerFocusRequest,
    initialPastedTextAttachments: home.pendingComposerPastedText,
    initialText: home.pendingComposerText,
    onContextCleared,
    onContextConsumed: onContextCleared,
    onInitialPastedTextAttachmentsApplied: home.takePendingComposerPastedText,
    onInitialTextApplied: home.takePendingComposerText,
    onRemoveContextItem,
    onSendFailureHandled,
    onSubmitRequestHandled,
    sendFailure: composerSendFailure,
    setComposerContext,
    setComposerSendFailure,
    setComposerSubmitRequest,
    setWorkspaceComposerFocusRequest,
    submitRequest: composerSubmitRequest,
  };
}
