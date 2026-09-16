import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const composerRuntimeSource = readFileSync(new URL('../ui/app/console/composition/runtime/useConsoleComposerRuntime.ts', import.meta.url), 'utf8');
const lifecycleSource = readFileSync(new URL('../ui/app/console/composition/runtime/useConsoleConversationLifecycle.ts', import.meta.url), 'utf8');
const rootStateSource = readFileSync(new URL('../ui/app/console/composition/runtime/useConsoleRootState.ts', import.meta.url), 'utf8');
const publicPortSource = readFileSync(
  new URL('../ui/features/tasks/public.ts', import.meta.url),
  'utf8',
);
const taskSubmissionSource = readFileSync(
  new URL('../ui/features/tasks/runtime/useTaskHarnessSession.ts', import.meta.url),
  'utf8',
);
const taskRuntimeSource = readFileSync(
  new URL('../ui/features/tasks/hooks/useTaskRuntime.ts', import.meta.url),
  'utf8',
);
const taskStateSource = readFileSync(
  new URL('../ui/features/tasks/hooks/useTaskState.ts', import.meta.url),
  'utf8',
);
const taskComposerSource = readFileSync(
  new URL('../ui/features/tasks/components/TaskComposer.tsx', import.meta.url),
  'utf8',
);
const composerComponentPort = readFileSync(
  new URL('../ui/features/conversations/composer/components/public.ts', import.meta.url),
  'utf8',
);

test('Task session creation and submission retain one durable task identity', () => {
  assert.match(composerRuntimeSource, /useTaskHarnessSession/);
  assert.match(composerRuntimeSource, /const taskHarness = useTaskHarnessSession\(\{[\s\S]*?activeTaskConversationId: root\.taskRuntimeState\.activeTaskConversationId,[\s\S]*?activeTaskConversationRef: root\.taskRuntimeState\.activeTaskConversationRef,[\s\S]*?activeTaskReady: conversation\.activeTaskReady,[\s\S]*?activeTaskSnapshot: conversation\.activeTaskSnapshot,[\s\S]*?harnessReadyByConversation: root\.harnessReadyByConversation,[\s\S]*?refreshTasks: root\.taskRuntimeState\.refreshTasks,[\s\S]*?resumeManagedConversation: conversation\.resumeManagedConversation,[\s\S]*?setActiveTaskConversationId: root\.taskRuntimeState\.setActiveTaskConversationId,[\s\S]*?setActiveThreadId: workspace\.setActiveThreadId,[\s\S]*?setRestoredConversationSnapshots: root\.setRestoredConversationSnapshots,[\s\S]*?setRouteDirect: root\.setRouteDirect,[\s\S]*?setTaskWorkspaceError: root\.taskRuntimeState\.setTaskWorkspaceError,[\s\S]*?taskPendingReadyRef: root\.taskPendingReadyRef,[\s\S]*?\}\)/);
  assert.match(composerRuntimeSource, /onInvokeCommand: taskHarness\.invokeTaskHarnessCommand,/);
  assert.match(taskComposerSource, /onInvokeCommand=\{onInvokeCommand\}/);
  assert.match(taskComposerSource, /from '..\/..\/conversations\/composer\/components\/public\.js'/);
  assert.doesNotMatch(taskComposerSource, /console\/HarnessComposer/);
  assert.match(composerComponentPort, /HarnessComposer.*\.\/HarnessComposer\.js/);
  assert.doesNotMatch(composerComponentPort, /HarnessModelPicker|TerminalPane|\.css/);
  assert.match(publicPortSource, /useTaskHarnessSession.*runtime\/useTaskHarnessSession/);
  assert.match(publicPortSource, /useTaskRuntime.*hooks\/useTaskRuntime/);
  assert.match(taskSubmissionSource, /platform\/tauri\/harness\/conversations/);
  assert.match(taskSubmissionSource, /platform\/tauri\/harness\/sessions/);
  assert.doesNotMatch(taskSubmissionSource, /shared\/ipc|submitHarnessText|submitVoiceHarnessText/);
  assert.match(taskSubmissionSource, /if \(!scopeId\) throw new Error\('Tasks are still loading\. Try again in a moment\.'\)/);
  assert.match(taskSubmissionSource, /conversationId: reuseActiveConversation \? activeTaskConversationId : null,[\s\S]*?harnessId: activeTaskSnapshot\?\.binding\.harnessId \?\? activeTaskReady\?\.binding\.harnessId \?\? null/);
  assert.match(taskSubmissionSource, /if \(target\.kind === 'resume'\) \{[\s\S]*?harnessReadyByConversation\.current\[target\.conversationId\][\s\S]*?return resumeManagedConversation\(target\.conversationId\);/);
  assert.match(taskSubmissionSource, /pending\?\.binding\.threadId === scopeId[\s\S]*?pending\.binding\.harnessId === target\.harnessId[\s\S]*?pending\.binding\.modelId === target\.modelId/);
  assert.match(taskSubmissionSource, /const ready = await createHarnessSession\(scopeId, target\.harnessId, target\.modelId\);[\s\S]*?taskPendingReadyRef\.current = ready;/);

  const activate = taskSubmissionSource.slice(taskSubmissionSource.indexOf('const activateTaskConversation'));
  const submit = taskSubmissionSource.slice(taskSubmissionSource.indexOf('const submitTaskHarnessText'));
  const sendAt = submit.indexOf('await sendHarnessText(ready.binding.sessionId, text, pastedText, _displayText, undefined, effort)');
  const activateAt = submit.indexOf('await activateTaskConversation(ready.binding.sessionId)');
  const clearAt = activate.indexOf('taskPendingReadyRef.current = null');
  const activeAt = activate.indexOf('activeTaskConversationRef.current = conversationId');
  const snapshotAt = activate.indexOf('await openHarnessConversation(conversationId)');
  const refreshAt = activate.indexOf('await refreshTasks()');
  assert.ok(sendAt >= 0 && sendAt < activateAt && clearAt >= 0 && clearAt < activeAt && activeAt < snapshotAt && snapshotAt < refreshAt,
    'Task activation, snapshot paint, and refresh happen only after native accepts the send');
  assert.match(activate, /setActiveThreadId\(null\);[\s\S]*?setRouteDirect\('live'\);/);
  assert.match(activate, /catch \(error\) \{[\s\S]*?setTaskWorkspaceError\(errorMessage\(error\)\);[\s\S]*?await refreshTasks\(\);/);

  const command = taskSubmissionSource.slice(taskSubmissionSource.indexOf('const invokeTaskHarnessCommand'));
  assert.match(command, /await invokeHarnessCommand\(conversationId, commandId, commandSlash, argumentText\);[\s\S]*?await activateTaskConversation\(conversationId\);/);
});

test('opening a task preserves the active workspace before loading its snapshot', () => {
  assert.match(lifecycleSource, /useTaskRuntime/);
  assert.match(rootStateSource, /const taskRuntimeState = useTaskState\(\);/);
  assert.match(lifecycleSource, /const task = useTaskRuntime\(\{[\s\S]*?navigation: \{[\s\S]*?navigate: shell\.navigate,[\s\S]*?withLeaveGuard: shell\.withLeaveGuard,[\s\S]*?setActiveThreadId: workspace\.setActiveThreadId,[\s\S]*?setRouteDirect: root\.setRouteDirect,[\s\S]*?\},[\s\S]*?task: \{[\s\S]*?activeTaskConversationId: root\.taskRuntimeState\.activeTaskConversationId,[\s\S]*?activeTaskConversationRef: root\.taskRuntimeState\.activeTaskConversationRef,[\s\S]*?taskState: root\.taskRuntimeState\.taskState,[\s\S]*?setActiveTaskConversationId: root\.taskRuntimeState\.setActiveTaskConversationId,[\s\S]*?setRestoredConversationSnapshots: root\.setRestoredConversationSnapshots,[\s\S]*?setTaskState: root\.taskRuntimeState\.setTaskState,[\s\S]*?setTaskWorkspaceError: root\.taskRuntimeState\.setTaskWorkspaceError,[\s\S]*?\},[\s\S]*?warmManagedConversationWhenIdle: conversation\.warmManagedConversationWhenIdle,[\s\S]*?workspace: \{[\s\S]*?activeThreadIdRef: workspace\.activeThreadIdRef,[\s\S]*?workspaceTabsByThreadRef: workspace\.workspaceTabsByThreadRef,[\s\S]*?workspaceTabsRef: workspace\.workspaceTabsRef,[\s\S]*?setWorkspaceTabs: workspace\.setWorkspaceTabs,[\s\S]*?\},[\s\S]*?\}\);/);
  assert.match(taskRuntimeSource, /platform\/tauri\/harness\/conversations/);
  assert.doesNotMatch(taskRuntimeSource, /console\/|shared\/ipc/);
  assert.match(taskStateSource, /const generation = \+\+taskRefreshGeneration\.current;/);
  assert.match(taskStateSource, /if \(generation !== taskRefreshGeneration\.current\) return;/);

  const open = taskRuntimeSource.slice(taskRuntimeSource.indexOf('const openTaskConversationNow'));
  const activeAt = open.indexOf('task.activeTaskConversationRef.current = conversationId');
  const persistAt = open.indexOf('saveStoredWorkspaceTabs(currentThreadId, pruned)');
  const taskAt = open.indexOf('task.setActiveTaskConversationId(conversationId)');
  const threadAt = open.indexOf('navigation.setActiveThreadId(null)');
  const clearAt = open.indexOf('workspace.setWorkspaceTabs(emptyWorkspaceTabs())');
  const routeAt = open.indexOf("navigation.setRouteDirect('live')");
  const snapshotAt = open.indexOf('void openHarnessConversation(conversationId)');
  assert.ok(
    activeAt >= 0 && activeAt < persistAt && persistAt < taskAt && taskAt < threadAt
      && threadAt < clearAt && clearAt < routeAt && routeAt < snapshotAt,
    'task identity and live route must update before its asynchronous snapshot load',
  );
  assert.match(open, /if \(task\.activeTaskConversationRef\.current === conversationId\) \{[\s\S]*?warmManagedConversationWhenIdle\(snapshot\.binding\.id\);/);
  assert.match(open, /catch\(\(error\) => \{[\s\S]*?if \(task\.activeTaskConversationRef\.current === conversationId\) \{[\s\S]*?task\.setTaskWorkspaceError\(errorMessage\(error\)\);/);
  assert.match(taskRuntimeSource, /navigation\.withLeaveGuard\(\(\) => openTaskConversationNow\(conversationId\)\);/);
});
