import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';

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

/** How long a submit request may wait for the composer before it is dropped. */
const SUBMIT_REQUEST_TTL_MS = 5_000;

type Setter<Value> = Dispatch<SetStateAction<Value>>;
type WorkspaceState = Omit<
  WorkspaceComposerDestinationStatePort,
  'pinnedDocumentTabId' | 'pinnedTerminalTabId' | 'pinnedCanvasTabId' | 'isCanvasFocused'
>;
type WorkspaceActions = Omit<
  WorkspaceComposerDestinationActionsPort,
  'setPinnedDocumentTabId' | 'setPinnedTerminalTabId' | 'setPinnedCanvasTabId'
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
  /** Opaque existing account/thread composition lifetime; a change releases a pending draft request. */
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
  /** Asks the composer to send `text` unless a draft is waiting. Dropped if the composer has not taken it in time. */
  postComposerSubmitRequest: (text: string, options?: { keepDraft?: boolean }) => void;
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
  const [pinnedCanvasTabId, setPinnedCanvasState] = useState<string | null>(null);
  const canvasPin = useRef<string | null>(null);
  const latestWorkspace = useRef(workspace);
  latestWorkspace.current = workspace;
  const setPinnedCanvasTabId = useCallback((tabId: string | null): void => {
    canvasPin.current = tabId;
    setPinnedCanvasState(tabId);
  }, []);
  const isCanvasFocused = useCallback((tabId: string): boolean => {
    const current = latestWorkspace.current;
    return canvasPin.current === tabId && current.workspaceTabs.tabs.some((tab) =>
      tab.kind === 'canvas' && tab.id === tabId && tab.threadId === current.activeThreadId);
  }, []);
  useEffect(() => () => setPinnedCanvasTabId(null), [workspace.activeThreadId, setPinnedCanvasTabId]);
  useEffect(() => {
    if (pinnedCanvasTabId && !isCanvasFocused(pinnedCanvasTabId)) setPinnedCanvasTabId(null);
  }, [pinnedCanvasTabId, isCanvasFocused, setPinnedCanvasTabId, workspace.workspaceTabs]);
  const [workspaceComposerFocusRequest, setWorkspaceComposerFocusRequest] = useState(0);
  const [composerContext, setComposerContext] = useState<ComposerContextItem[]>([]);
  const [composerSubmitRequest, setComposerSubmitRequest] = useState<ComposerSubmitRequest | null>(null);
  const [composerSendFailure, setComposerSendFailure] = useState<ComposerSendFailure | null>(null);
  const destination = useWorkspaceComposerDestination({
    ...workspace,
    pinnedDocumentTabId: pinnedPromptDocumentId,
    pinnedTerminalTabId: pinnedPromptTerminalTabId,
    pinnedCanvasTabId,
    isCanvasFocused,
  }, {
    ...workspaceActions,
    setPinnedDocumentTabId: setPinnedPromptDocumentId,
    setPinnedTerminalTabId: setPinnedPromptTerminalTabId,
    setPinnedCanvasTabId,
  });
  const draftContextId = resolveComposerDraftContext({
    taskConversationId: workspace.activeTaskConversationId,
    hasActiveThread: workspace.hasActiveThread,
    documentTabId: destination.promptDocument?.id ?? null,
    canvasTabId: destination.promptCanvas?.id ?? null,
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
  const nextSubmitId = useRef(0);
  const postComposerSubmitRequest = useCallback((text: string, options?: { keepDraft?: boolean }) => {
    nextSubmitId.current += 1;
    const id = nextSubmitId.current;
    setComposerSubmitRequest({ id, text, keepDraft: options?.keepDraft ?? true });
    // No composer may be mounted to take it. It must never wait and then send long after the click.
    setTimeout(() => setComposerSubmitRequest((current) => current?.id === id ? null : current), SUBMIT_REQUEST_TTL_MS);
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
    postComposerSubmitRequest,
    setComposerSendFailure,
    setComposerSubmitRequest,
    setWorkspaceComposerFocusRequest,
    submitRequest: composerSubmitRequest,
  };
}
