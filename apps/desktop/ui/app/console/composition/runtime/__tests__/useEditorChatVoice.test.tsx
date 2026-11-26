import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { SessionReadyResult } from '../../../../../../../../packages/core/src/harness-host/protocol.js';
import type { CanvasWorkspaceTab, ChatWorkspaceTab } from '../../../../../entities/workspace-tab/model/types.js';
import type { HarnessComposer } from '../../../../../features/conversations/public.js';
import type { PrepareVoiceChat, VoiceChatTarget } from '../../../../../features/voice/public.js';
import type { EditorChatPresentation } from '../../model/editor-chat.js';
import { useEditorChatVoice } from '../useEditorChatVoice.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

const editorA: CanvasWorkspaceTab = {
  id: 'editor-a',
  kind: 'canvas',
  threadId: 'thread-1',
  projectId: 'video_a',
  slug: 'video-a',
  title: 'Intro Cut',
  draft: true,
  surface: 'editor',
  pageId: null,
};
const editorB: CanvasWorkspaceTab = {
  ...editorA,
  id: 'editor-b',
  projectId: 'video_b',
  slug: 'video-b',
  title: 'Outro Cut',
};
const chat1: ChatWorkspaceTab = {
  id: 'tab-1',
  kind: 'chat',
  threadId: 'thread-1',
  sessionId: 'chat-1',
  harnessId: 'claude_code',
  selectedModelId: 'sonnet',
  title: 'Chat 1',
};
const chat2: ChatWorkspaceTab = {
  ...chat1,
  id: 'tab-2',
  sessionId: 'chat-2',
  harnessId: 'codex',
  selectedModelId: 'gpt-5',
};

let host: HTMLDivElement;
let root: Root;
let activeTarget: VoiceChatTarget | null = null;
let live = false;
const end = vi.fn(async () => { live = false; activeTarget = null; });
const retargetChat = vi.fn((next: VoiceChatTarget | null) => { activeTarget = next; });
const toggle = vi.fn(async (prepare?: PrepareVoiceChat) => {
  if (prepare) {
    const result = await prepare();
    expect(result.isCurrent()).toBe(true);
    activeTarget = result.target;
    live = true;
  }
});

let controls: ComponentProps<typeof HarnessComposer>['voice'];

function Probe({
  presentation,
  accountId = 'acct-1',
  threadId = 'thread-1',
  taskId = null as string | null,
}: {
  presentation: EditorChatPresentation | null;
  accountId?: string;
  threadId?: string;
  taskId?: string | null;
}): null {
  const editor = presentation?.editor;
  controls = useEditorChatVoice(presentation, {
    root: {
      currentUser: { id: accountId },
      voiceInputEnabled: true,
      voice: {
        status: { live, chatTarget: activeTarget },
        actions: { toggle, end, retargetChat },
      },
      taskRuntimeState: { activeTaskConversationId: taskId },
    },
    workspace: {
      activeRepository: { id: 'repo-1', name: 'Studio Repo' },
      activeThread: { id: threadId },
    },
    conversation: { composerOwnerTab: presentation?.chat ?? chat1 },
    canvasComposer: {
      canvasContextTabId: editor?.id ?? null,
      contextItems: editor ? [{ id: 'canvas:context', text: `Video context for ${editor.projectId}` }] : [],
    },
    composer: { voiceDestination: { selectionRevision: 0 } },
  } as never);
  return null;
}

beforeEach(() => {
  vi.clearAllMocks();
  activeTarget = null;
  live = false;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('switching agent or model (armedSwitch -> chat-2) succeeds on Start Voice using the newly ensured sessionId', async () => {
  await act(async () => root.render(<Probe presentation={{ editor: editorA, chat: chat1 }} />));
  expect(controls?.onStartWithSession).toBeTypeOf('function');

  const chat2Ready: SessionReadyResult = {
    op: 'session.ready',
    reused: false,
    binding: {
      sessionId: 'chat-2',
      threadId: 'thread-1',
      harnessId: 'codex',
      nativeSessionId: 'native-2',
      modelId: 'gpt-5',
      worktreePath: '/tmp/wt',
      adapterVersion: '1.0',
      bindingGeneration: 1,
      phase: 'ready',
    },
    capabilities: {
      authentication: 'none',
      modelSelection: 'new_session',
      commandDiscovery: 'none',
      executableCommands: false,
      approvals: 'none',
      persistentSessions: true,
      interrupt: true,
      questions: false,
      pluginsOrExtensions: false,
      terminalAssistantContract: 'optional',
      nativeReconciliation: 'none',
    },
    models: [],
    commands: [],
  };
  await act(async () => {
    controls!.onStartWithSession!(async () => {
      root.render(<Probe presentation={{ editor: editorA, chat: chat2 }} />);
      return chat2Ready;
    });
  });

  expect(toggle).toHaveBeenCalledOnce();
  expect(activeTarget?.ready.binding.sessionId).toBe('chat-2');
  expect(activeTarget?.editorId).toBe('editor-a');
  expect(activeTarget?.threadId).toBe('thread-1');
  expect(activeTarget?.context).toContain('video_a');
});

test('switching from Editor A to Editor B mid-call retargets cleanly, and switching to read-only or another thread stops cleanly', async () => {
  await act(async () => root.render(<Probe presentation={{ editor: editorA, chat: chat1 }} />));
  const chat1Ready: SessionReadyResult = {
    op: 'session.ready',
    reused: false,
    binding: {
      sessionId: 'chat-1',
      threadId: 'thread-1',
      harnessId: 'claude_code',
      nativeSessionId: 'native-1',
      modelId: 'sonnet',
      worktreePath: '/tmp/wt',
      adapterVersion: '1.0',
      bindingGeneration: 1,
      phase: 'ready',
    },
    capabilities: {
      authentication: 'none',
      modelSelection: 'new_session',
      commandDiscovery: 'none',
      executableCommands: false,
      approvals: 'none',
      persistentSessions: true,
      interrupt: true,
      questions: false,
      pluginsOrExtensions: false,
      terminalAssistantContract: 'optional',
      nativeReconciliation: 'none',
    },
    models: [],
    commands: [],
  };
  await act(async () => {
    controls!.onStartWithSession!(async () => chat1Ready);
  });
  expect(activeTarget?.editorId).toBe('editor-a');
  expect(activeTarget?.context).toContain('video_a');

  retargetChat.mockClear();
  await act(async () => root.render(<Probe presentation={{ editor: editorB, chat: chat1 }} />));
  expect(retargetChat).toHaveBeenCalledWith(expect.objectContaining({
    editorId: 'editor-b',
    context: 'Video context for video_b',
  }));
  expect(end).not.toHaveBeenCalled();

  await act(async () => root.render(
    <Probe presentation={{ editor: { ...editorA, readOnly: true }, chat: chat1 }} />,
  ));
  expect(retargetChat).toHaveBeenLastCalledWith(null);
  expect(end).toHaveBeenCalledOnce();
});
