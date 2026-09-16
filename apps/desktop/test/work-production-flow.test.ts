import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const rootState = read('../ui/app/console/composition/runtime/useConsoleRootState.ts');
const lifecycle = read('../ui/app/console/composition/runtime/useConsoleConversationLifecycle.ts');
const taskRenderer = read('../ui/app/console/composition/render/useLiveTaskChatRenderer.tsx');
const canvas = read('../ui/app/console/composition/ConsoleWorkspaceCanvasRegion.tsx');
const composerRegion = read('../ui/app/console/composition/ConsoleComposerRegion.tsx');
const homeRegion = read('../ui/app/console/composition/ConsoleHomeRegion.tsx');
const taskSubmission = read('../ui/features/tasks/runtime/useTaskHarnessSession.ts');
const taskModel = read('../ui/features/tasks/model/task-state.ts');
const taskRuntime = read('../ui/features/tasks/hooks/useTaskRuntime.ts');
const taskStateRuntime = read('../ui/features/tasks/hooks/useTaskState.ts');
const taskActions = read('../ui/platform/tauri/harness/tasks.ts');
const home = read('../ui/features/home/screens/HomePage.tsx');
const sidebar = [
  read('../ui/features/navigation/sidebar/SidebarRepositoryPanel.tsx'),
  read('../ui/features/navigation/sidebar/SidebarTasksPanel.tsx'),
].join('\n');
const consoleComposerSurface = read('../ui/app/console/composition/ConsoleComposerSurface.tsx');
const workspaceScreen = read('../ui/features/workspace/screens/WorkspaceScreen.tsx');
const liveTaskChat = read('../ui/features/tasks/components/LiveTaskChat.tsx');
const taskComposer = read('../ui/features/tasks/components/TaskComposer.tsx');
const homeComposer = read('../ui/features/home/components/HomeComposer.tsx');
const homeEntryFlow = read('../ui/features/home/hooks/useHomeEntryFlow.ts');
const homeDraft = read('../ui/features/home/hooks/useHomeDraft.ts');

test('Tasks have no seeded identities, fallback messages, or dummy response path', () => {
  for (const source of [rootState, taskModel, home, sidebar]) {
    assert.doesNotMatch(source, /work-repository-test|fallbackConversations|Dummy response|createWorkId/);
  }
  assert.match(taskModel, /tasks: \[\]/);
});

test('Tasks and navigation cross only the typed finite native task command', () => {
  assert.match(taskActions, /invokeFinite<TaskPage>\('load_tasks'/);
  assert.match(taskActions, /invokeHarness<\{ conversationId: string \}>\('archive_task_conversation', \{ conversation_id: conversationId \}\)/);
  assert.match(rootState, /useTaskState/);
  assert.match(taskStateRuntime, /loadTasks\(\)/);
  assert.doesNotMatch(rootState, /platform\/tauri\/harness\/tasks/);
  const rendererSource = readdirSync(new URL('../ui/', import.meta.url), { recursive: true })
    .filter((path): path is string => typeof path === 'string' && /\.tsx?$/.test(path))
    .map((path) => readFileSync(new URL(path, new URL('../ui/', import.meta.url)), 'utf8'))
    .join('\n');
  assert.doesNotMatch(rendererSource, /load_work_workspace|create_work_project|get_work_project|save_work_project_instructions/);
  assert.doesNotMatch(rendererSource, /pick_work_context_file|import_work_context_file|remove_work_context_item/);
});

test('standalone task archive waits for a durable native archive before changing the UI', () => {
  assert.match(lifecycle, /const task = useTaskRuntime/);
  assert.match(taskRuntime, /await archiveTaskConversation\(conversationId\);[\s\S]*?task\.setTaskState/);
  assert.match(taskRuntime, /if \(task\.activeTaskConversationId === conversationId\) \{[\s\S]*?navigation\.navigate\('home'\);/);
  assert.doesNotMatch(taskRuntime, /TODO: Implement backend archive operation/);
});

test('Tasks reuse the canonical harness composer and transcript', () => {
  // The destination arrives with the send and is resolved once, so a Task send
  // cannot be retargeted by whichever model the composer happened to hold.
  assert.match(taskSubmission, /createHarnessSession\(scopeId, target\.harnessId, target\.modelId\)/);
  assert.match(taskSubmission, /sendHarnessText\(ready\.binding\.sessionId, text, pastedText, _displayText(, undefined, effort)?\)/);
  // The live task chat is a pane like any other, so it can sit beside a split.
  // What matters is that it is still the canonical transcript view and still
  // the one thing an active task conversation renders.
  assert.match(taskRenderer, /return \(conversationId: string\): React\.JSX\.Element => \(\s*<LiveTaskChat/s);
  assert.match(liveTaskChat, /<HarnessThreadView[\s\S]*?key=\{conversationId\}[\s\S]*?initialSnapshot=\{initialSnapshot\}[\s\S]*?resumeState=\{resumeState\}[\s\S]*?bottomInset=\{bottomInset\}/);
  assert.match(liveTaskChat, /onReconnect=\{onReconnect\}[\s\S]*?onStartNewChat=\{onStartNewChat\}[\s\S]*?onStateChange=\{onStateChange\}/);
  assert.match(canvas, /<WorkspaceScreen[\s\S]*?activeTaskConversationId=\{root\.taskRuntimeState\.activeTaskConversationId\}[\s\S]*?renderTaskChat=\{ports\.render\.renderLiveTaskChat\}/);
  assert.match(workspaceScreen, /const standardCanvas = activeTaskConversationId[\s\S]*?renderTaskChat\(activeTaskConversationId\)/);
  assert.match(composerRegion, /<ConsoleComposerSurface[\s\S]*?hasTaskConversation=\{Boolean\(root\.taskRuntimeState\.activeTaskConversationId\)\}[\s\S]*?task=\{\{[\s\S]*?scopeId: conversation\.activeTask\?\.scopeId \?\? root\.taskRuntimeState\.taskState\.scopeId,[\s\S]*?runtime: composer\.taskComposerRuntime,/);
  assert.match(consoleComposerSurface, /renderTaskSurface=\{\(\) => \([\s\S]*?<TaskComposer[\s\S]*?scopeId=\{task\.scopeId\}[\s\S]*?layout="docked"[\s\S]*?reuseActiveConversation=\{hasTaskConversation\}/);
  assert.match(homeRegion, /<HomeComposer[\s\S]*?scopeId=\{root\.taskRuntimeState\.taskState\.scopeId\}[\s\S]*?taskRuntime=\{composer\.taskComposerRuntime\}/);
  assert.match(homeComposer, /<TaskComposer[\s\S]*?layout="home"[\s\S]*?reuseActiveConversation=\{false\}[\s\S]*?homeEntry=\{homeEntry\}/);
  assert.match(homeEntryFlow, /const onCapture = useCallback<TaskComposerHomeEntry\['onCapture'\]>\([\s\S]*onStartPlanFlow\(selectedRepositoryId, displayText\);[\s\S]*onStartFreeFlow\(/);
  assert.match(rootState, /useHomeDraft/);
  assert.match(homeDraft, /const \[homeWorkMode, setHomeWorkMode\] = useState<HomeWorkMode>\('plan'\);/);
  assert.match(composerRegion, /onEnsureSession: composer\.ensureHarnessSession,/);
  assert.match(consoleComposerSurface, /<HarnessComposer \{\.\.\.conversation\} \/>/);
  assert.match(taskComposer, /activeConversationId=\{reuseActiveConversation \? activeTaskConversationId : null\}/);
  assert.match(taskComposer, /onEnsureSession=\{\(request\) => onEnsureTaskSession\(scopeId, request, reuseActiveConversation\)\}/);
  assert.match(taskComposer, /onInvokeCommand=\{onInvokeCommand\}/);
  assert.match(taskComposer, /onSubmitText=\{onSubmitText\}/);
  assert.match(
    taskSubmission,
    /const invokeTaskHarnessCommand = useCallback\(async \([\s\S]*?await invokeHarnessCommand\([\s\S]*?await activateTaskConversation\(conversationId\);/,
  );
  assert.match(homeEntryFlow, /const onChange = useCallback<TaskComposerHomeEntry\['onChange'\]>\([\s\S]*if \(repositoryId !== selectedRepositoryId[\s\S]*setHomeWorkMode\('plan'\);\s*setHomeRepositoryId\(repositoryId\);/);
  assert.match(home, /composer: ReactNode/);
  assert.doesNotMatch(home, /ExecPromptBox/);
});

test('The unified rail replaces Work projects with repositories plus flat tasks', () => {
  assert.match(sidebar, /Projects/);
  assert.match(sidebar, /Tasks/);
  assert.match(sidebar, /No tasks yet\./);
  assert.doesNotMatch(rootState, /WorkRepositoryPage|WorkHomePage|WorkCreateRepositoryModal|WorkspaceSwitcher/);
  assert.doesNotMatch(rootState, /selectedWorkProjectId|workProjectDetails|saveWorkProjectInstructions/);
});
