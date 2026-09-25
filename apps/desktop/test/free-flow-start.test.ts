import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const homeFlowsSource = readFileSync(
  new URL('../ui/app/console/composition/runtime/useConsoleHomeFlows.ts', import.meta.url),
  'utf8',
);
const navigationSource = readFileSync(
  new URL('../ui/app/console/navigation/useConsoleNavigation.ts', import.meta.url),
  'utf8',
);
const composerSource = readFileSync(
  new URL('../ui/features/conversations/composer/components/HarnessComposer.tsx', import.meta.url),
  'utf8',
);
const composerTargetSource = readFileSync(
  new URL('../ui/features/conversations/composer/hooks/useComposerTarget.ts', import.meta.url),
  'utf8',
);
const composerSelectorRowSource = readFileSync(
  new URL('../ui/features/conversations/composer/components/ComposerSelectorRow.tsx', import.meta.url),
  'utf8',
);
const composerContractsSource = readFileSync(
  new URL('../ui/features/conversations/composer/model/contracts.ts', import.meta.url),
  'utf8',
);
const composerControllerSource = readFileSync(
  new URL('../ui/features/conversations/composer/hooks/useHarnessComposerController.ts', import.meta.url),
  'utf8',
);
const taskComposerSource = readFileSync(
  new URL('../ui/features/tasks/components/TaskComposer.tsx', import.meta.url),
  'utf8',
);
const homeEntryFlowSource = readFileSync(
  new URL('../ui/features/home/hooks/useHomeEntryFlow.ts', import.meta.url),
  'utf8',
);
const homeDraftSource = readFileSync(
  new URL('../ui/features/home/hooks/useHomeDraft.ts', import.meta.url),
  'utf8',
);
const workspaceTabsRuntimeSource = readFileSync(
  new URL('../ui/features/workspace/hooks/useWorkspaceTabsRuntime.ts', import.meta.url),
  'utf8',
);

test('Home reports its agent selection so Free flow can start work directly', () => {
  assert.match(taskComposerSource, /onSelectionChange=\{homeEntry\?\.onAgentChange\}/);
  assert.match(homeEntryFlowSource, /const onAgentChange = useCallback<TaskComposerHomeEntry\['onAgentChange'\]>/);
  // Value-stable, so an unchanged selection cannot loop the composer effect.
  assert.match(
    homeEntryFlowSource,
    /setHomeAgent\(\(current\) => current\.harnessId === harnessId && current\.modelId === modelId/,
  );
  assert.match(homeEntryFlowSource, /agent: homeAgent,/);
  assert.match(homeEntryFlowSource, /homeAgent\.harnessId \? \{ harnessId: homeAgent\.harnessId, modelId: homeAgent\.modelId \} : null/);
});

test('Home defaults to Plan mode, which starts one run-bound planning conversation', () => {
  assert.match(homeDraftSource, /export function useHomeDraft/);
  assert.match(homeDraftSource, /useState<HomeWorkMode>\('plan'\)/);
  assert.match(homeEntryFlowSource, /if \(workMode === 'plan'\) \{[\s\S]*composeGoalObjective\(text, pastedText\)[\s\S]*planningModePrompt\(composed\.objective\)[\s\S]*onStartFreeFlow\(/);
  assert.match(homeEntryFlowSource, /planningModePrompt\(composed\.objective\)[\s\S]*displayText,[\s\S]*composed\.objective,/);
  assert.match(navigationSource, /if \(parsed\.kind === 'new-work'\) \{\s*goHomeForNewWork\(\);/);
  assert.doesNotMatch(homeFlowsSource, /goNewWork|cadenceIntent/);
  assert.match(composerContractsSource, /export type HomeWorkMode = 'plan' \| 'free-flow'(?: \| 'loop')?;/);
  assert.match(composerContractsSource, /export type HomeWorkMode = 'plan' \| 'free-flow'(?: \| 'loop')?;/);
  assert.match(composerControllerSource, /const homeWorkMode = props\.homeWorkMode \?\? 'plan';/);
  assert.match(composerSelectorRowSource, /ariaLabel="Work mode"/);
  assert.match(composerControllerSource, /const showWorkModeSelector = layout === 'home' && !!props\.onCapture && !!props\.onHomeWorkModeChange;/);
  // No repository means the send is an ordinary task, so nothing blocks it and
  // only managed agents are offered.
  assert.doesNotMatch(composerSource, /planRequiresRepository/);
  assert.match(composerTargetSource, /const offeredTerminalAgents = layout === 'home' && selectedRepositoryId === null \? \[\] : terminalAgents;/);
  assert.match(composerSelectorRowSource, /<ModeToggle/);
  assert.match(composerControllerSource, /const chooseHomeWorkMode = \(nextMode: HomeWorkMode\): void =>/);
});

test('Free flow with a carried agent sends the outcome before opening the workspace', () => {
  const freeFlow = homeFlowsSource.slice(homeFlowsSource.indexOf('const startFreeFlow'));
  // The session is created against the new thread id. ensureHarnessSession
  // reads the active worktree from render state that has not applied yet.
  assert.match(
    freeFlow,
    /createHarnessSession\(\s*thread\.id,\s*agent\.harnessId,\s*agent\.modelId,\s*planningIntent,/,
  );
  assert.doesNotMatch(freeFlow, /ensureHarnessSession/);
  const sendAt = freeFlow.indexOf('sendHarnessText(ready.binding.sessionId, outcome');
  const openAt = freeFlow.indexOf('openThreadWorkspace(thread.id, true, {');
  assert.ok(sendAt > 0 && openAt > 0, 'Free flow must send and then open the workspace');
  assert.ok(sendAt < openAt, 'a failed send must leave the person on Home');
  // The opening chat tab carries the conversation identity from first render.
  assert.match(
    workspaceTabsRuntimeSource,
    /const openedTabs = !boundSession[\s\S]*?(?:addBoundHarnessChat|bindHarnessChat)\(tabs[\s\S]*?setWorkspaceTabs\(openedTabs\);/,
  );
});

test('Free flow without an agent still seeds an editable draft and sends nothing', () => {
  const freeFlow = homeFlowsSource.slice(homeFlowsSource.indexOf('const startFreeFlow'));
  assert.match(
    freeFlow,
    /if \(!agent\) \{\s*home\.seedPendingComposerDraft\(outcome, pastedText\);[\s\S]*navigation\.openThreadWorkspace\(thread\.id, true\);\s*return;\s*\}/,
  );
  assert.match(homeDraftSource, /setPendingComposerText\(text\);[\s\S]*setPendingComposerPastedText\(\[\.\.\.pastedText\]\);/);
  const seedAt = freeFlow.indexOf('home.seedPendingComposerDraft(outcome, pastedText)');
  const sendAt = freeFlow.indexOf('sendHarnessText(ready.binding.sessionId, outcome');
  assert.ok(seedAt < sendAt, 'the draft path must return before any session is created');
});

test('one approach decision cannot start two worktrees', () => {
  const freeFlow = homeFlowsSource.slice(homeFlowsSource.indexOf('const startFreeFlow'));
  assert.match(freeFlow, /feedback\.busy\) return;/);
  assert.match(composerControllerSource, /const showWorkModeSelector = layout === 'home' && !!props\.onCapture && !!props\.onHomeWorkModeChange;/);
});
