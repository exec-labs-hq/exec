import { useLayoutEffect, useRef } from 'react';

import type { ComponentProps } from 'react';
import type { HarnessComposer } from '../../../../features/conversations/public.js';
import { CANVAS_CONTEXT_ID, canvasChatContext } from '../../../../features/studio/public.js';
import { VOICE_LABELS, type VoiceRuntime } from '../../../../features/voice/public.js';
import type { EditorChatPresentation } from '../model/editor-chat.js';
import type { ConsoleCompositionPorts } from '../model/ports.js';

type VoiceControls = ComponentProps<typeof HarnessComposer>['voice'];

/** Reuses Composer's session preparation so Voice and the Send button agree on agent and model. */
export function useEditorChatVoice(
  editorChat: EditorChatPresentation | null | undefined,
  { root, workspace, conversation, canvasComposer, composer }: ConsoleCompositionPorts,
): VoiceControls {
  const editor = editorChat?.editor;
  const chat = editorChat?.chat;
  const accountId = root.currentUser?.id;
  const repository = workspace.activeRepository;
  const composerTab = conversation.composerOwnerTab;
  const eligible = Boolean(
    root.voiceInputEnabled && editor && !editor.readOnly && chat?.id === composerTab?.id
      && chat && accountId && repository && workspace.activeThread?.id === editor.threadId,
  );
  const selectionRevision = composer.voiceDestination.selectionRevision;
  const fenceKey = eligible && editor && accountId
    ? JSON.stringify([accountId, editor.threadId, editor.id]) : null;
  const startKey = fenceKey ? JSON.stringify([fenceKey, selectionRevision]) : null;
  const current = useRef<string | null>(null);
  useLayoutEffect(() => {
    current.current = startKey;
    return () => { current.current = null; };
  }, [startKey]);

  const resolvedContext = editor && canvasComposer.canvasContextTabId === editor.id
    ? canvasComposer.contextItems.find(item => item.id === CANVAS_CONTEXT_ID)?.text : undefined;
  const context = editor
    ? (resolvedContext ?? canvasChatContext({
      title: editor.title, projectId: editor.projectId, draft: editor.draft === true,
      surface: 'editor', snapshot: null,
    }).text)
    : '';

  const actions: VoiceRuntime['actions'] = root.voice.actions;
  const activeTarget = root.voice.status?.chatTarget ?? null;
  const activeThreadId = workspace.activeThread?.id ?? null;
  const activeTaskId = root.taskRuntimeState?.activeTaskConversationId ?? null;

  useLayoutEffect(() => {
    if (!activeTarget?.editorId) return;
    const clearAndEnd = (): void => {
      actions.retargetChat?.(null);
      if (root.voice.status?.live) void actions.end?.();
    };
    if (activeTarget.accountId !== accountId || activeTaskId !== null
      || (activeTarget.threadId && activeThreadId !== activeTarget.threadId)) {
      clearAndEnd();
      return;
    }
    if (!editor) return;
    if (editor.id === activeTarget.editorId) {
      if (!eligible) clearAndEnd();
      else if (activeTarget.selectionRevision === selectionRevision && context !== activeTarget.context) {
        actions.retargetChat?.({ ...activeTarget, context });
      }
      return;
    }
    if (eligible && activeTarget.selectionRevision === selectionRevision
      && chat?.sessionId === activeTarget.ready.binding.sessionId) {
      actions.retargetChat?.({ ...activeTarget, editorId: editor.id, context });
    } else {
      clearAndEnd();
    }
  }, [accountId, actions, activeTarget, activeTaskId, activeThreadId, chat?.sessionId, context, editor, eligible, root.voice.status?.live, selectionRevision]);

  if (!eligible || !editor || !accountId || !repository) return undefined;
  return {
    live: root.voice.status.live,
    labels: VOICE_LABELS,
    onToggle: () => { void actions.toggle(); },
    onStartWithSession: prepare => {
      void actions.toggle(async () => {
        const ready = await prepare();
        if (!ready?.binding.sessionId || ready.binding.threadId !== editor.threadId || current.current !== startKey) {
          throw new Error('This video chat is no longer ready. Try again.');
        }
        return {
          target: {
            accountId, threadId: editor.threadId, editorId: editor.id,
            repositoryId: repository.id, repositoryName: repository.name,
            selectionRevision, context, ready: { ...ready, binding: { ...ready.binding } },
          },
          isCurrent: () => current.current === startKey,
        };
      });
    },
  };
}
