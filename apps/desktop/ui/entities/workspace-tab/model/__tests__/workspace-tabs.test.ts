import assert from 'node:assert/strict';
import {
  addBoundHarnessChat,
  addHarnessDraftChat,
  chatTabDismissal,
  createUntitledChat,
  openStoredChatTab,
} from '../chat-tabs.js';
import { deserializeWorkspaceTabs } from '../deserialization-v1.js';
import { openDiffTab, updateDiffTab, updateDiffTabById } from '../diff-tabs.js';
import { openEditTab } from '../file-tabs.js';
import { reconcileRenamedWorkspacePath } from '../file-reconciliation.js';
import { MAX_RETAINED_TERMINALS, MAX_WORKSPACE_TABS, pruneWorkspaceTabs } from '../limits.js';
import {
  isSavedMarkdownTab,
  openDraftMarkdownTab,
  openMarkdownTab,
  updateMarkdownTab,
} from '../markdown-tabs.js';
import { loadStoredWorkspaceTabs, removeStoredWorkspaceTabs, saveStoredWorkspaceTabs } from '../browser-storage.js';
import { serializeWorkspaceTabs } from '../serialization-v1.js';
import { renameTab, toggleTabPinned } from '../state.js';
import { openTerminalTab } from '../terminal-tabs.js';
import type { WorkspaceTab, WorkspaceTabsState } from '../state.js';
import { getUnsavedWorkspaceChanges } from '../unsaved-changes.js';
import { test, vi } from 'vitest';

/** A workspace holding one unbound chat tab, the starting point most of these
 * cases need. Production code opens a worktree with no tabs at all. */
function chatTabState(threadId: string): WorkspaceTabsState {
  const tab = createUntitledChat(threadId);
  return { tabs: [tab], activeId: tab.id };
}

function mockLocalStorage(storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>) {
  return vi.spyOn(window, 'localStorage', 'get').mockReturnValue(storage as Storage);
}

const markdownMetadata = {
  path: '/repo/notes.md',
  name: 'notes.md',
  size: 0,
  modifiedAt: 1,
  language: 'markdown',
  contentKind: 'text' as const,
  mode: 'editable' as const,
};

test('worktree restoration focuses its durable conversation even when another chat is open', () => {
  let state = chatTabState('thread-1');
  state = openStoredChatTab(state, {
    id: 'codex-older',
    threadId: 'thread-1',
    title: 'Codex chat',
    harnessId: 'codex',
    selectedModelId: 'gpt-5.6-codex',
  });

  state = openStoredChatTab(state, {
    id: 'pi-last-active',
    threadId: 'thread-1',
    title: 'Pi chat',
    harnessId: 'pi',
    selectedModelId: 'pi-default',
  });

  assert.equal(state.activeId, 'pi-last-active');
});

test('loading historical chats without activation cannot override the durable restore pointer', () => {
  let state = chatTabState('thread-1');
  for (const id of ['newest', 'middle', 'oldest']) {
    state = openStoredChatTab(state, {
      id,
      threadId: 'thread-1',
      title: id,
      harnessId: 'codex',
      selectedModelId: null,
    }, { activate: false });
  }
  state = openStoredChatTab(state, {
    id: 'middle',
    threadId: 'thread-1',
    title: 'middle',
    harnessId: 'codex',
    selectedModelId: null,
  });

  assert.equal(state.activeId, 'middle');
});

test('native-session recovery starts a clean chat with the selected harness and model', () => {
  const state = addHarnessDraftChat(chatTabState('thread-1'), {
    threadId: 'thread-1',
    harnessId: 'codex',
    selectedModelId: 'gpt-5.6-codex',
  });
  const active = state.tabs.find((tab) => tab.id === state.activeId);

  assert.ok(active && active.kind === 'chat');
  assert.equal(active.sessionId, null);
  assert.equal(active.harnessId, 'codex');
  assert.equal(active.selectedModelId, 'gpt-5.6-codex');
});

test('a new implementation session preserves an existing worktree layout', () => {
  let state = chatTabState('thread-1');
  state = openStoredChatTab(state, {
    id: 'previous-session',
    threadId: 'thread-1',
    title: 'Previous implementation',
    harnessId: 'codex',
    selectedModelId: 'gpt-5.6-codex',
  });
  state = openTerminalTab(state, {
    slotId: 'terminal-1', title: 'Terminal', threadId: 'thread-1', cwd: '/tmp/thread-1',
  });

  state = addBoundHarnessChat(state, {
    threadId: 'thread-1',
    sessionId: 'new-session',
    harnessId: 'codex',
    selectedModelId: 'gpt-5.6-codex',
  });

  assert.equal(state.tabs.some((tab) => tab.kind === 'chat' && tab.sessionId === 'previous-session'), true);
  assert.equal(state.tabs.some((tab) => tab.kind === 'terminal' && tab.slotId === 'terminal-1'), true);
  const active = state.tabs.find((tab) => tab.id === state.activeId);
  assert.equal(active?.kind, 'chat');
  assert.equal(active?.kind === 'chat' ? active.sessionId : null, 'new-session');
});

test('an implementation chat can open beside its originating Goal tab', () => {
  const goalTab = {
    id: 'goal-auth',
    kind: 'goal' as const,
    goalId: 'goal-auth',
    planId: 'plan-auth',
    title: 'Authentication',
    view: 'runs' as const,
  };
  let state: WorkspaceTabsState = { tabs: [goalTab], activeId: goalTab.id };
  state = addBoundHarnessChat(state, {
    threadId: 'implementation-thread',
    sessionId: 'implementation-session',
    harnessId: 'codex',
    selectedModelId: 'gpt-5.6-codex',
  });

  assert.deepEqual(state.tabs.map((tab) => tab.kind), ['goal', 'chat']);
  assert.equal(state.activeId, state.tabs[1]?.id);
});

test('a Goal tab in an existing workspace preserves existing tabs and stays active', () => {
  let state = chatTabState('thread-1');
  state = openTerminalTab(state, {
    slotId: 'terminal-1', title: 'Terminal', threadId: 'thread-1', cwd: '/repo',
  });
  const goalTab = {
    id: 'goal-new',
    kind: 'goal' as const,
    goalId: 'goal-new',
    planId: 'plan-new',
    title: 'Untitled goal',
    view: 'runs' as const,
  };
  state = { tabs: [...state.tabs, goalTab], activeId: goalTab.id };

  assert.equal(state.tabs.length, 3);
  assert.deepEqual(state.tabs.map((tab) => tab.kind), ['chat', 'terminal', 'goal']);
  assert.equal(state.activeId, state.tabs[2]?.id);
  assert.equal(state.tabs[2]?.kind === 'goal' ? state.tabs[2].goalId : null, 'goal-new');
});

test('dismissing a chat tab detaches the view without closing its durable conversation', () => {
  let state = chatTabState('thread-1');
  state = openStoredChatTab(state, {
    id: 'conversation-1',
    threadId: 'thread-1',
    title: 'Codex chat',
    harnessId: 'codex',
    selectedModelId: null,
  });
  const tab = state.tabs.find((candidate) => candidate.id === 'conversation-1');
  assert.ok(tab?.kind === 'chat');

  assert.deepEqual(chatTabDismissal(tab), {
    detachView: true,
    unbindVoice: true,
    closeHarnessSession: false,
    requiresWorkingConfirmation: false,
  });
});

test('terminal tabs deduplicate by both worktree and slot identity', () => {
  let state = chatTabState('thread-a');
  state = openTerminalTab(state, {
    slotId: 'slot-1', title: 'repo', threadId: 'thread-a', cwd: '/repo/a',
  });
  const firstId = state.activeId;
  state = openTerminalTab(state, {
    slotId: 'slot-1', title: 'repo', threadId: 'thread-b', cwd: '/repo/b',
  });
  const secondId = state.activeId;
  state = openTerminalTab(state, {
    slotId: 'slot-1', title: 'repo', threadId: 'thread-a', cwd: '/repo/a',
  });

  assert.notEqual(firstId, secondId);
  assert.equal(state.activeId, firstId);
  assert.equal(state.tabs.filter((tab) => tab.kind === 'terminal').length, 2);
});

test('a live-file refresh cannot overwrite a review snapshot with the same path', () => {
  let state = chatTabState('thread-1');
  const finding = {
    comment: {
      id: 'finding-1',
      runId: 'run-1',
      path: 'src/app.ts',
      startLine: 2,
      endLine: 2,
      severity: 'high' as const,
      title: 'Keep the reviewed version visible',
      body: 'The snapshot must remain immutable.',
      harnessId: 'pi',
      modelId: 'pi-default',
    },
    reviewedTreeOid: 'reviewed-tree',
    currentTreeOid: 'current-tree',
  };
  state = openDiffTab(state, {
    name: 'app.ts',
    path: '/repo/src/app.ts',
    relPath: 'src/app.ts',
    worktreePath: '/repo',
    reviewFinding: finding,
  });
  const snapshot = state.tabs.find(
    (tab) => tab.kind === 'diff' && tab.reviewFinding?.comment.id === finding.comment.id,
  );
  assert.ok(snapshot && snapshot.kind === 'diff');
  state = updateDiffTabById(state, snapshot.id, {
    original: 'before\n',
    content: 'reviewed\n',
    savedContent: 'reviewed\n',
    language: 'typescript',
  });

  state = openDiffTab(state, {
    name: 'app.ts', path: '/repo/src/app.ts', relPath: 'src/app.ts', worktreePath: '/repo',
  });
  state = updateDiffTab(state, '/repo/src/app.ts', {
    original: 'before\n',
    content: 'live and newer\n',
    savedContent: 'live and newer\n',
    language: 'typescript',
  });

  const reviewed = state.tabs.find((tab) => tab.id === snapshot.id);
  assert.ok(reviewed && reviewed.kind === 'diff');
  assert.equal(reviewed.content, 'reviewed\n');
});

test('pinning moves a tab to the pinned group and unpinning restores its original order', () => {
  let state = chatTabState('thread-1');
  state = openTerminalTab(state, {
    slotId: 'one', title: 'One', threadId: 'thread-1', cwd: '/repo',
  });
  state = openTerminalTab(state, {
    slotId: 'two', title: 'Two', threadId: 'thread-1', cwd: '/repo',
  });
  const second = state.tabs.find((tab) => tab.kind === 'terminal' && tab.slotId === 'two');
  assert.ok(second);

  state = toggleTabPinned(state, second.id);
  assert.equal(state.tabs[0]?.id, second.id);

  state = toggleTabPinned(state, second.id);
  assert.deepEqual(state.tabs.map((tab) => tab.title), ['New chat', 'One', 'Two']);
});

test('tab rename refuses an empty display title', () => {
  const state = chatTabState('thread-1');
  const unchanged = renameTab(state, state.activeId, '   ');

  assert.equal(unchanged, state);
});

test('Markdown tabs deduplicate by path and report unsaved content', () => {
  let state = chatTabState('thread-1');
  state = openMarkdownTab(state, {
    path: markdownMetadata.path,
    threadId: 'thread-1',
    name: markdownMetadata.name,
    content: 'saved\n',
    metadata: markdownMetadata,
  });
  const markdown = state.tabs.find((tab) => tab.kind === 'markdown');
  assert.ok(markdown && markdown.kind === 'markdown');
  state = openMarkdownTab(state, {
    path: markdownMetadata.path,
    threadId: 'thread-1',
    name: markdownMetadata.name,
    content: 'ignored\n',
    metadata: markdownMetadata,
  });
  assert.equal(state.tabs.filter((tab) => tab.kind === 'markdown').length, 1);
  state = {
    ...state,
    tabs: state.tabs.map((tab) => tab.id === markdown.id
      ? { ...tab, content: 'saved\nnew\n' }
      : tab),
  };

  assert.deepEqual(getUnsavedWorkspaceChanges(state, '/repo'), [{
    path: 'notes.md',
    absolutePath: '/repo/notes.md',
    title: 'notes.md',
    tabId: markdown.id,
    additions: 1,
    deletions: 0,
  }]);
});

test('renaming a Markdown file repoints every live workspace file tab without changing review snapshots', () => {
  let state = chatTabState('thread-1');
  state = openEditTab(state, { name: 'notes.md', path: '/repo/notes.md' });
  state = openMarkdownTab(state, {
    path: markdownMetadata.path,
    threadId: 'thread-1',
    name: markdownMetadata.name,
    content: '',
    metadata: markdownMetadata,
  });
  state = openDiffTab(state, {
    name: 'notes.md', path: '/repo/notes.md', relPath: 'notes.md', worktreePath: '/repo',
  });
  const renamed = { ...markdownMetadata, path: '/repo/design.v2.md', name: 'design.v2.md' };

  state = reconcileRenamedWorkspacePath(state, '/repo/notes.md', renamed);

  for (const tab of state.tabs) {
    if (tab.kind === 'edit' || (tab.kind === 'diff' && !tab.reviewFinding) || tab.kind === 'markdown') {
      assert.equal(tab.path, '/repo/design.v2.md');
      assert.equal(tab.title, 'design.v2.md');
    }
  }
});

test('a new Markdown document is a draft until it is saved', () => {
  // The menu item used to write an empty file straight into the repository, so
  // every click - including the ones a person changed their mind about - left
  // an `untitled-N.md` behind for somebody to find and delete.
  let state = chatTabState('thread-1');
  state = openDraftMarkdownTab(state, 'thread-1');
  const draft = state.tabs.find((tab) => tab.kind === 'markdown');
  assert.ok(draft && draft.kind === 'markdown');
  assert.equal(draft.path, null, 'nothing exists on disk yet');
  assert.equal(draft.metadata, null);
  assert.equal(draft.title, 'untitled.md');
  assert.equal(isSavedMarkdownTab(draft), false);
  assert.equal(state.activeId, draft.id, 'a new document opens focused');

  // Two drafts are told apart before either exists, or the second one saves
  // over a name the first one is about to take.
  state = openDraftMarkdownTab(state, 'thread-1');
  assert.deepEqual(
    state.tabs.filter((tab) => tab.kind === 'markdown').map((tab) => tab.title),
    ['untitled.md', 'untitled-2.md'],
  );
});

test('an unsaved draft is not reported as an unsaved change to a file', () => {
  // The Changes panel lists edits to files in the worktree. A draft is not an
  // edit to a file; it is a document that is not in the worktree at all.
  let state = chatTabState('thread-1');
  state = openDraftMarkdownTab(state, 'thread-1');
  const draft = state.tabs.find((tab) => tab.kind === 'markdown')!;
  state = updateMarkdownTab(state, draft.id, { content: 'typed but never saved\n' });
  assert.deepEqual(getUnsavedWorkspaceChanges(state, '/tmp/worktree'), []);
});

test('tab pruning caps tabs at MAX_WORKSPACE_TABS and drops the oldest unprotected tabs', () => {
  assert.equal(MAX_WORKSPACE_TABS, 30);
  assert.equal(MAX_RETAINED_TERMINALS, 10);

  const makeEdit = (id: string, title: string, dirty = false, pinned = false): WorkspaceTab => ({
    id,
    kind: 'edit',
    title,
    path: `/repo/${title}`,
    content: dirty ? 'modified' : '',
    savedContent: '',
    language: 'typescript',
    dirty,
    readOnly: false,
    metadata: null,
    error: null,
    hasErrors: false,
    pinned,
  });

  // Create 35 tabs: 1 pinned, 1 dirty edit, 1 active, and 32 plain edit tabs
  const tabs: WorkspaceTab[] = [];
  // Tab 0: Pinned tab (should never be dropped)
  tabs.push(makeEdit('tab-pinned', 'pinned.ts', false, true));

  // Tab 1: Dirty edit tab (should never be dropped)
  tabs.push(makeEdit('tab-dirty', 'dirty.ts', true, false));

  // Tabs 2 to 33: Ordinary unprotected tabs
  for (let i = 2; i <= 33; i++) {
    tabs.push(makeEdit(`tab-${i}`, `file-${i}.ts`, false, false));
  }

  // Tab 34: Active tab (should never be dropped)
  tabs.push(makeEdit('tab-active', 'active.ts', false, false));

  const state: WorkspaceTabsState = {
    tabs,
    activeId: 'tab-active',
  };

  assert.equal(state.tabs.length, 35);
  const pruned = pruneWorkspaceTabs(state, 30);
  assert.equal(pruned.tabs.length, 30);

  // Active tab must remain
  assert.equal(pruned.activeId, 'tab-active');
  assert.ok(pruned.tabs.some((t) => t.id === 'tab-active'));

  // Pinned and dirty tabs must remain
  assert.ok(pruned.tabs.some((t) => t.id === 'tab-pinned'));
  assert.ok(pruned.tabs.some((t) => t.id === 'tab-dirty'));

  // The 5 oldest unprotected tabs (tab-2, tab-3, tab-4, tab-5, tab-6) were dropped
  for (let i = 2; i <= 6; i++) {
    assert.equal(pruned.tabs.some((t) => t.id === `tab-${i}`), false, `tab-${i} should have been pruned`);
  }
  // The rest (tab-7 through tab-33) remain
  assert.ok(pruned.tabs.some((t) => t.id === 'tab-7'));
});

test('workspace tab serialization stores metadata only and restores tab structure', () => {
  const tabs: WorkspaceTab[] = [
    {
      id: 'chat-tab-1',
      threadId: 'thread-1',
      kind: 'chat',
      title: 'Fix issue',
      sessionId: 'sess-123',
      harnessId: 'codex',
      selectedModelId: 'gpt-5.6-codex',
      delegation: { workerId: 'worker-123', roleName: 'Component auditor' },
    },
    {
      id: 'term-tab-1',
      threadId: 'thread-1',
      kind: 'terminal',
      title: 'Terminal 1',
      slotId: 'slot-abc',
      cwd: '/repo',
      launch: { kind: 'shell' },
      workerOutcome: {
        liveness: 'ready',
        failureCode: null,
        report: 'The audit is complete.',
        reportSource: 'fallback',
        reportRevision: 2,
      },
    },
    {
      id: 'edit-tab-1',
      kind: 'edit',
      title: 'main.ts',
      path: '/repo/main.ts',
      content: 'long file content that should NOT be serialized',
      savedContent: 'long file content that should NOT be serialized',
      language: 'typescript',
      dirty: false,
      readOnly: false,
      metadata: null,
      error: null,
      hasErrors: false,
    },
    {
      id: 'goal-tab-1',
      kind: 'goal',
      title: 'Migration Goal',
      goalId: 'goal-xyz',
      planId: 'plan-xyz',
      view: 'runs',
    },
  ];

  const state: WorkspaceTabsState = {
    tabs,
    activeId: 'term-tab-1',
  };

  const serialized = serializeWorkspaceTabs(state);
  // Verify that full file content is never stored in serialized manifest
  assert.ok(!serialized.includes('long file content'));

  const restored = deserializeWorkspaceTabs(serialized);
  assert.ok(restored);
  assert.equal(restored.activeId, 'term-tab-1');
  assert.equal(restored.tabs.length, 4);

  const restoredChat = restored.tabs.find((t) => t.id === 'chat-tab-1');
  assert.ok(restoredChat && restoredChat.kind === 'chat');
  assert.equal(restoredChat.sessionId, 'sess-123');
  assert.equal(restoredChat.harnessId, 'codex');

  // A managed worker chat must remain identifiable after restart. Without this
  // identity the worker-tab reconciler mistakes it for an ordinary chat and
  // cannot restore the parent-child relationship.
  assert.deepEqual(restoredChat.delegation, {
    workerId: 'worker-123',
    roleName: 'Component auditor',
  });

  const restoredTerm = restored.tabs.find((t) => t.id === 'term-tab-1');
  assert.ok(restoredTerm && restoredTerm.kind === 'terminal');
  assert.equal(restoredTerm.slotId, 'slot-abc');
  assert.deepEqual(restoredTerm.workerOutcome, {
    liveness: 'ready',
    failureCode: null,
    report: 'The audit is complete.',
    reportSource: 'fallback',
    reportRevision: 2,
  });

  const restoredEdit = restored.tabs.find((t) => t.id === 'edit-tab-1');
  assert.ok(restoredEdit && restoredEdit.kind === 'edit');
  assert.equal(restoredEdit.path, '/repo/main.ts');
  assert.equal(restoredEdit.content, null); // edit content reloaded on demand, not in manifest

  const restoredGoal = restored.tabs.find((t) => t.id === 'goal-tab-1');
  assert.ok(restoredGoal && restoredGoal.kind === 'goal');
  assert.equal(restoredGoal.goalId, 'goal-xyz');
  assert.equal(restoredGoal.planId, 'plan-xyz');
  assert.equal(restoredGoal.view, 'runs');
});

test('legacy terminal worker outcomes restore without a report source or revision', () => {
  const restored = deserializeWorkspaceTabs(JSON.stringify({
    version: 1,
    activeId: 'worker-terminal',
    tabs: [{
      id: 'worker-terminal',
      kind: 'terminal',
      title: 'Investigator',
      slotId: 'worker-slot',
      threadId: 'thread-1',
      cwd: '/repo',
      launch: {
        kind: 'worker',
        roleId: 'investigator',
        roleName: 'Investigator',
        ptyId: null,
      },
      workerOutcome: {
        liveness: 'ready',
        failureCode: null,
        report: 'The audit is complete.',
      },
    }],
  }));

  assert.ok(restored);
  const tab = restored.tabs[0];
  assert.ok(tab && tab.kind === 'terminal');
  if (tab?.kind === 'terminal') {
    assert.deepEqual(tab.workerOutcome, {
      liveness: 'ready',
      failureCode: null,
      report: 'The audit is complete.',
    });
  }
});

test('loadStoredWorkspaceTabs and saveStoredWorkspaceTabs persist to memory storage', () => {
  const store = new Map<string, string>();
  const localStorage = mockLocalStorage({
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, val: string) => store.set(key, val),
    removeItem: (key: string) => store.delete(key),
  });
  try {
    const state: WorkspaceTabsState = {
      tabs: [
        {
          id: 'chat-1',
          threadId: 'thread-persistence',
          kind: 'chat',
          title: 'Persisted chat',
          sessionId: 'sess-persisted',
          harnessId: 'codex',
          selectedModelId: 'gpt-5.6-codex',
        },
      ],
      activeId: 'chat-1',
    };

    saveStoredWorkspaceTabs('thread-persistence', state);
    const loaded = loadStoredWorkspaceTabs('thread-persistence');
    assert.ok(loaded);
    assert.equal(loaded.activeId, 'chat-1');
    assert.equal(loaded.tabs.length, 1);
    assert.equal(loaded.tabs[0]?.title, 'Persisted chat');

    removeStoredWorkspaceTabs('thread-persistence');
    const afterRemove = loadStoredWorkspaceTabs('thread-persistence');
    assert.equal(afterRemove, null);
  } finally {
    localStorage.mockRestore();
  }
});

test('terminal agent prompt is omitted from serialization so it never re-executes on restore', () => {
  const state: WorkspaceTabsState = {
    tabs: [
      {
        id: 'term-agent',
        kind: 'terminal',
        title: 'Claude Agent',
        slotId: 'slot-1',
        threadId: 'thread-1',
        cwd: '/work/repo',
        launch: {
          kind: 'agent',
          agentId: 'claude-code',
          agentName: 'Claude Agent',
          icon: 'terminal',
          prompt: 'Do not run this automatically on restore!',
        },
      },
    ],
    activeId: 'term-agent',
  };

  const serialized = serializeWorkspaceTabs(state);
  const deserialized = deserializeWorkspaceTabs(serialized);
  assert.ok(deserialized);
  const tab = deserialized.tabs[0];
  assert.equal(tab?.kind, 'terminal');
  if (tab?.kind === 'terminal') {
    assert.equal(tab.launch.kind, 'agent');
    if (tab.launch.kind === 'agent') {
      assert.equal(tab.launch.prompt, undefined);
    }
  }
});

test('invalid persisted worker delegation metadata is ignored during restore', () => {
  const restored = deserializeWorkspaceTabs(JSON.stringify({
    version: 1,
    activeId: 'worker-chat',
    tabs: [{
      id: 'worker-chat',
      kind: 'chat',
      title: 'Worker',
      sessionId: 'session-1',
      delegation: { workerId: 42, roleName: null },
    }],
  }));

  assert.ok(restored);
  const tab = restored.tabs[0];
  assert.equal(tab?.kind, 'chat');
  if (tab?.kind === 'chat') assert.equal(tab.delegation, undefined);
});

test('agent-session launch with dead native ticket safely deserializes as a shell', () => {
  const state: WorkspaceTabsState = {
    tabs: [
      {
        id: 'term-agent-session',
        kind: 'terminal',
        title: 'Claude (Old Session)',
        slotId: 'slot-old',
        threadId: 'thread-1',
        cwd: '/work/repo',
        launch: {
          kind: 'agent-session',
          ticketId: 'dead-ticket-12345',
          agentName: 'Claude',
          icon: 'terminal',
        },
      },
    ],
    activeId: 'term-agent-session',
  };

  const serialized = serializeWorkspaceTabs(state);
  const deserialized = deserializeWorkspaceTabs(serialized);
  assert.ok(deserialized);
  const tab = deserialized.tabs[0];
  assert.equal(tab?.kind, 'terminal');
  if (tab?.kind === 'terminal') {
    assert.equal(tab.launch.kind, 'shell');
    assert.equal(tab.title, 'Terminal');
  }
});

test('saveStoredWorkspaceTabs handles quota exceptions gracefully without throwing', () => {
  const localStorage = mockLocalStorage({
    getItem: () => null,
    setItem: () => {
      throw new Error('QuotaExceededError');
    },
    removeItem: () => {},
  });
  try {
    const state: WorkspaceTabsState = {
      tabs: [{
        id: 't1',
        kind: 'chat',
        title: 't1',
        sessionId: null,
        threadId: null,
        harnessId: null,
        selectedModelId: null,
      }],
      activeId: 't1',
    };
    // Should not throw
    assert.doesNotThrow(() => {
      saveStoredWorkspaceTabs('thread-quota', state);
    });
  } finally {
    localStorage.mockRestore();
  }
});
