import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  addBoundHarnessChat,
  addHarnessDraftChat,
  chatTabDismissal,
  getUnsavedWorkspaceChanges,
  createUntitledChat,
  isSavedMarkdownTab,
  openDraftMarkdownTab,
  openEditTab,
  openMarkdownTab,
  openPlanTab,
  openDiffTab,
  openTerminalTab,
  openStoredChatTab,
  reconcileRenamedWorkspacePath,
  renameTab,
  toggleTabPinned,
  updateDiffTab,
  updateDiffTabById,
  updateMarkdownTab,
  type PlanWorkspaceTab,
  type WorkspaceTabsState,
} from '../ui/console/workspace-tabs.js';
import { fileIconName, loadIconManifest } from '../ui/console/material-icons.js';

/** A workspace holding one unbound chat tab, the starting point most of these
 * cases need. Production code opens a worktree with no tabs at all. */
function chatTabState(threadId: string): WorkspaceTabsState {
  const tab = createUntitledChat(threadId);
  return { tabs: [tab], activeId: tab.id };
}


const workspaceTabsSource = readFileSync(
  new URL('../ui/console/WorkspaceTabs.tsx', import.meta.url),
  'utf8',
);

test('every workspace tab has a stable leading icon', () => {
  assert.match(workspaceTabsSource, /loadIconManifest/);
  assert.match(workspaceTabsSource, /fileIconName/);
  assert.match(workspaceTabsSource, /tab\.launch\.kind === 'agent'/);
  assert.match(workspaceTabsSource, /ToolGlyph/);
  assert.match(workspaceTabsSource, /iconUrl/);
});

test('document families and unsupported files resolve to intentional tab icons', async () => {
  const manifest = await loadIconManifest();
  assert.equal(fileIconName(manifest, 'report.pdf'), 'pdf');
  assert.equal(fileIconName(manifest, 'slides.pptx'), 'powerpoint');
  assert.equal(fileIconName(manifest, 'brief.docx'), 'word');
  assert.equal(fileIconName(manifest, 'unknown.exec-unsupported'), manifest.file);
});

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

test('plans are first-class tabs deduplicated by plan identity', () => {
  let state = chatTabState('thread-1');
  state = openPlanTab(state, { planId: 'plan-auth', title: 'Authentication' });
  const planTabId = state.activeId;

  state = openTerminalTab(state, {
    slotId: 'terminal-1', title: 'Terminal', threadId: 'thread-1', cwd: '/repo',
  });
  state = openPlanTab(state, { planId: 'plan-auth', title: 'Renamed remotely' });

  assert.equal(state.activeId, planTabId);
  assert.equal(state.tabs.filter((tab) => tab.kind === 'plan').length, 1);
  const plan = state.tabs.find((tab) => tab.id === planTabId);
  assert.ok(plan?.kind === 'plan');
  assert.equal(plan.planId, 'plan-auth');
  assert.equal(plan.title, 'Renamed remotely');
});

test('an implementation chat can open beside its originating Plan tab', () => {
  let state = openPlanTab({ tabs: [], activeId: '' }, {
    planId: 'plan-auth', title: 'Authentication',
  });
  state = addBoundHarnessChat(state, {
    threadId: 'implementation-thread',
    sessionId: 'implementation-session',
    harnessId: 'codex',
    selectedModelId: 'gpt-5.6-codex',
  });

  assert.deepEqual(state.tabs.map((tab) => tab.kind), ['plan', 'chat']);
  assert.equal(state.activeId, state.tabs[1]?.id);
});

test('a new plan in an existing workspace preserves existing tabs and activates the plan tab', () => {
  let state = chatTabState('thread-1');
  state = openTerminalTab(state, {
    slotId: 'terminal-1', title: 'Terminal', threadId: 'thread-1', cwd: '/repo',
  });
  state = openPlanTab(state, { planId: 'plan-new', title: 'Untitled plan' });

  assert.equal(state.tabs.length, 3);
  assert.deepEqual(state.tabs.map((tab) => tab.kind), ['chat', 'terminal', 'plan']);
  assert.equal(state.activeId, state.tabs[2]?.id);
  assert.equal((state.tabs[2] as PlanWorkspaceTab).planId, 'plan-new');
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
