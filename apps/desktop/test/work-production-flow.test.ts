import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const main = read('../ui/console/main.tsx');
const model = read('../ui/console/work-model.ts');
const ipc = read('../ui/shared/ipc.ts');
const home = read('../ui/console/WorkHomePage.tsx');
const project = read('../ui/console/WorkRepositoryPage.tsx');

test('Work has no seeded identities, fallback messages, or dummy response path', () => {
  for (const source of [main, model, home]) {
    assert.doesNotMatch(source, /work-repository-test|fallbackConversations|Dummy response|createWorkId/);
  }
  assert.match(model, /repositories: \[\]/);
  assert.match(model, /tasks: \[\]/);
});

test('Work projects and navigation cross only typed finite native commands', () => {
  assert.match(ipc, /invokeFinite<WorkWorkspacePage>\('load_work_workspace'/);
  assert.match(ipc, /invokeFinite<WorkProjectDetail>\('create_work_project'/);
  assert.match(main, /loadWorkWorkspace\(\)/);
  assert.match(main, /createPersistedWorkProject\(input\.name, input\.category\)/);
});

test('Work tasks reuse the canonical harness composer and transcript', () => {
  assert.match(main, /createHarnessSession\(scopeId, harnessId, modelId\)/);
  assert.match(main, /sendHarnessText\(ready\.binding\.sessionId, text\)/);
  assert.match(main, /mode === 'work' \? \(\s*activeWorkTask \? \(\s*<HarnessThreadView/s);
  assert.match(main, /renderWorkComposer\(activeWorkScopeId, 'docked', !!activeWorkTask\)/);
  assert.match(home, /composer: ReactNode/);
  assert.doesNotMatch(home, /ExecPromptBox/);
});

test('Work context uses opaque picker capabilities and capability-honest UI', () => {
  assert.match(ipc, /pick_work_context_file', \{ project_id: projectId \}/);
  assert.match(ipc, /import_work_context_file'[\s\S]*selection_token: selectionToken/);
  assert.doesNotMatch(ipc, /import_work_context_file'[\s\S]{0,180}\bpath\b/);
  assert.match(main, /workComposerHarnessId === 'codex' \? 'supported' : 'unsupported'/);
  assert.match(project, /has not been verified to use saved project context/);
  assert.match(project, /saveWorkProjectInstructions|onSaveInstructions/);
  assert.match(project, /detail\.contextItems\.map/);
});
