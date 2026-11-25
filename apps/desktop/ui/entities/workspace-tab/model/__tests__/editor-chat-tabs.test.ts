import assert from 'node:assert/strict';
import { test } from 'vitest';

import { selectEditorChat } from '../../../../app/console/composition/model/editor-chat.js';
import { canEmbedEditorChat } from '../editor-chat.js';
import { deserializeWorkspaceTabs } from '../deserialization-v1.js';
import { serializeWorkspaceTabs } from '../serialization-v1.js';
import type { CanvasWorkspaceTab, ChatWorkspaceTab } from '../types.js';

const editorTab: CanvasWorkspaceTab = {
  id: 'canvas:thread-1:vid-1',
  kind: 'canvas',
  title: 'OrbitAI Launch',
  projectId: 'vid-1',
  slug: 'orbitai-launch',
  threadId: 'thread-1',
  pageId: null,
  surface: 'editor',
};

const normalChat: ChatWorkspaceTab = {
  id: 'chat-normal',
  kind: 'chat',
  title: 'Coding chat',
  sessionId: 'sess-normal',
  threadId: 'thread-1',
  harnessId: 'pi',
  selectedModelId: 'anthropic/claude-sonnet',
};

test('Plan-mode chat tabs are excluded from embedded Editor chat while normal coding chats embed cleanly', () => {
  const planChat = Object.assign({ ...normalChat, id: 'chat-plan', sessionId: 'sess-plan' }, { planning: true });

  assert.equal(canEmbedEditorChat(normalChat, 'thread-1'), true);
  assert.equal(canEmbedEditorChat(planChat, 'thread-1'), false);

  assert.deepEqual(
    selectEditorChat({
      hasWorkspaceSplit: true,
      activeWorkspaceTab: editorTab,
      primaryWorkspaceTab: normalChat,
      splitWorkspaceTab: editorTab,
    }),
    { editor: editorTab, chat: normalChat },
  );

  assert.equal(
    selectEditorChat({
      hasWorkspaceSplit: true,
      activeWorkspaceTab: editorTab,
      primaryWorkspaceTab: planChat,
      splitWorkspaceTab: editorTab,
    }),
    null,
  );
});

test('planning flag on ChatWorkspaceTab survives v1 workspace tab serialization round-trip', () => {
  const planChat = Object.assign({ ...normalChat, id: 'chat-plan', sessionId: 'sess-plan' }, { planning: true });
  const raw = serializeWorkspaceTabs({ tabs: [planChat, editorTab], activeId: editorTab.id });
  const restored = deserializeWorkspaceTabs(raw)!;
  const restoredChat = restored.tabs.find((t) => t.id === 'chat-plan') as ChatWorkspaceTab | undefined;
  assert.ok(restoredChat);
  assert.equal(canEmbedEditorChat(restoredChat, 'thread-1'), false);
});
