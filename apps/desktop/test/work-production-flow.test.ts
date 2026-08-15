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
  assert.match(main, /loadTasks\(\)/);
  assert.doesNotMatch(ipc, /load_work_workspace|create_work_project|get_work_project|save_work_project_instructions/);
  assert.doesNotMatch(ipc, /pick_work_context_file|import_work_context_file|remove_work_context_item/);
});

test('Tasks reuse the canonical harness composer and transcript', () => {
  assert.match(main, /createHarnessSession\(scopeId, harnessId, modelId\)/);
  assert.match(main, /sendHarnessText\(ready\.binding\.sessionId, text\)/);
  assert.match(main, /activeTaskConversationId \? \(\s*<HarnessThreadView/s);
  assert.match(main, /renderTaskComposer\(activeTask\?\.scopeId \?\? taskState\.scopeId, 'docked', !!activeTaskConversationId\)/);
  assert.match(main, /if \(!activeThread\) \{\s*return renderTaskComposer\(taskState\.scopeId, 'home', false, \{/);
  assert.match(main, /onEnsureSession=\{ensureHarnessSession\}/);
  assert.match(main, /onRepositoryChange=\{selectRepository\}/);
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
