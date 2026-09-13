import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const main = read('../ui/console/main.tsx');
const model = read('../ui/console/task-model.ts');
const ipc = read('../ui/shared/ipc.ts');
const home = read('../ui/console/HomePage.tsx');
const sidebar = read('../ui/console/Sidebar.tsx');

test('Tasks have no seeded identities, fallback messages, or dummy response path', () => {
  for (const source of [main, model, home, sidebar]) {
    assert.doesNotMatch(source, /work-repository-test|fallbackConversations|Dummy response|createWorkId/);
  }
  assert.match(model, /tasks: \[\]/);
});

test('Tasks and navigation cross only the typed finite native task command', () => {
  assert.match(ipc, /invokeFinite<TaskPage>\('load_tasks'/);
  assert.match(ipc, /invokeHarness<\{ conversationId: string \}>\('archive_task_conversation', \{ conversation_id: conversationId \}\)/);
  assert.match(main, /loadTasks\(\)/);
  assert.doesNotMatch(ipc, /load_work_workspace|create_work_project|get_work_project|save_work_project_instructions/);
  assert.doesNotMatch(ipc, /pick_work_context_file|import_work_context_file|remove_work_context_item/);
});

test('standalone task archive waits for a durable native archive before changing the UI', () => {
  assert.match(main, /const archiveTask = async \(conversationId: string\): Promise<void> =>/);
  assert.match(main, /await archiveTaskConversation\(conversationId\);[\s\S]*setTaskState/);
  assert.doesNotMatch(main, /TODO: Implement backend archive operation/);
});

test('Tasks reuse the canonical harness composer and transcript', () => {
  // The destination arrives with the send and is resolved once, so a Task send
  // cannot be retargeted by whichever model the composer happened to hold.
  assert.match(main, /createHarnessSession\(scopeId, target\.harnessId, target\.modelId\)/);
  assert.match(main, /sendHarnessText\(ready\.binding\.sessionId, text, pastedText, _displayText(, undefined, effort)?\)/);
  // The live task chat is a pane like any other, so it can sit beside a split.
  // What matters is that it is still the canonical transcript view and still
  // the one thing an active task conversation renders.
  assert.match(main, /const renderLiveTaskChat = \(conversationId: string\): React\.JSX\.Element => \(\s*<HarnessThreadView/s);
  assert.match(main, /activeTaskConversationId \? \(\s*renderLiveTaskChat\(activeTaskConversationId\)/s);
  assert.match(main, /renderTaskComposer\(activeTask\?\.scopeId \?\? taskState\.scopeId, 'docked', !!activeTaskConversationId\)/);
  assert.match(main, /return renderTaskComposer\(taskState\.scopeId, 'home', false, \{/);
  assert.match(main, /onCapture: \(text, workMode(?:, pastedText, displayText)?\) => \{[\s\S]*startPlanFlow\(selectedRepositoryId, (?:text|displayText)\);[\s\S]*startFreeFlow\(/);
  assert.match(main, /const \[homeWorkMode, setHomeWorkMode\] = useState<HomeWorkMode>\('plan'\);/);
  assert.match(main, /onEnsureSession=\{ensureHarnessSession\}/);
  assert.match(main, /onChange: \(repositoryId\) => \{[\s\S]*if \(repositoryId !== selectedRepositoryId[\s\S]*setHomeWorkMode\('plan'\);\s*setHomeRepositoryId\(repositoryId\);/);
  assert.match(home, /composer: ReactNode/);
  assert.doesNotMatch(home, /ExecPromptBox/);
});

test('The unified rail replaces Work projects with repositories plus flat tasks', () => {
  assert.match(sidebar, /Repositories/);
  assert.match(sidebar, /Tasks/);
  assert.match(sidebar, /No tasks yet\./);
  assert.doesNotMatch(main, /WorkRepositoryPage|WorkHomePage|WorkCreateRepositoryModal|WorkspaceSwitcher/);
  assert.doesNotMatch(main, /selectedWorkProjectId|workProjectDetails|saveWorkProjectInstructions/);
});
