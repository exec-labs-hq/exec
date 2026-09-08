import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const mainSource = readFileSync(
  new URL('../ui/console/main.tsx', import.meta.url),
  'utf8',
);
const composerSource = readFileSync(
  new URL('../ui/console/HarnessComposer.tsx', import.meta.url),
  'utf8',
);

test('Home reports its agent selection so Free flow can start work directly', () => {
  assert.match(mainSource, /onSelectionChange=\{homeEntry\?\.onAgentChange\}/);
  assert.match(mainSource, /onAgentChange: handleHomeAgentChange,/);
  assert.match(mainSource, /const handleHomeAgentChange = useCallback\(/);
  // Value-stable, so an unchanged selection cannot loop the composer effect.
  assert.match(
    mainSource,
    /setHomeAgent\(\(current\) => current\.harnessId === harnessId && current\.modelId === modelId/,
  );
  assert.match(mainSource, /homeAgent\.harnessId \? \{ harnessId: homeAgent\.harnessId, modelId: homeAgent\.modelId \} : null/);
});

test('Home defaults to Plan and starts either work mode without a choice page', () => {
  assert.match(mainSource, /useState<HomeWorkMode>\('plan'\)/);
  assert.match(mainSource, /onCapture: \(text, workMode\) => \{[\s\S]*if \(workMode === 'plan'\) \{[\s\S]*startPlanFlow\(selectedRepositoryId, text\);[\s\S]*startFreeFlow\(/);
  assert.match(mainSource, /if \(target === 'new'\) \{\s*goHomeForNewWork\(\);/);
  assert.doesNotMatch(mainSource, /goNewWork|cadenceIntent/);
  assert.match(composerSource, /export type HomeWorkMode = 'plan' \| 'free-flow';/);
  assert.match(composerSource, /homeWorkMode = 'plan'/);
  assert.match(composerSource, /aria-label=\{`Selected work mode: \$\{homeWorkMode === 'plan' \? 'Plan' : 'Free flow'\}`\}/);
  assert.match(composerSource, /const showWorkModeSelector = layout === 'home' && !!onCapture && !!onHomeWorkModeChange;/);
  // No repository means the send is an ordinary task, so nothing blocks it and
  // only managed agents are offered.
  assert.doesNotMatch(composerSource, /planRequiresRepository/);
  assert.match(composerSource, /const offeredTerminalAgents = layout === 'home' && selectedRepositoryId === null \? \[\] : terminalAgents;/);
  assert.match(composerSource, /aria-label="Choose work mode"/);
  assert.match(composerSource, /chooseHomeWorkMode\('free-flow'\)/);
  assert.doesNotMatch(composerSource, /role="radiogroup"/);
  assert.match(composerSource, /Plan is recommended to make your work more effective\./);
});

test('Free flow with a carried agent sends the outcome before opening the workspace', () => {
  const freeFlow = mainSource.slice(
    mainSource.indexOf('const startFreeFlow'),
    mainSource.indexOf('const startPlanFlow'),
  );
  // The session is created against the new thread id. ensureHarnessSession
  // reads the active worktree from render state that has not applied yet.
  assert.match(freeFlow, /createHarnessSession\(thread\.id, agent\.harnessId, agent\.modelId\)/);
  assert.doesNotMatch(freeFlow, /ensureHarnessSession/);
  const sendAt = freeFlow.indexOf('sendHarnessText(ready.binding.sessionId, outcome)');
  const openAt = freeFlow.indexOf('openThreadWorkspace(thread.id, true, {');
  assert.ok(sendAt > 0 && openAt > 0, 'Free flow must send and then open the workspace');
  assert.ok(sendAt < openAt, 'a failed send must leave the person on Home');
  // The opening chat tab carries the conversation identity from first render.
  assert.match(freeFlow, /id: ready\.binding\.sessionId,\s*harnessId: ready\.binding\.harnessId,\s*modelId: ready\.binding\.modelId,/);
  assert.match(
    mainSource,
    /const openedTabs = !boundSession[\s\S]*?\? bindHarnessChat\(tabs, tabs\.activeId, boundSession\)[\s\S]*?setWorkspaceTabs\(openedTabs\);/,
  );
});

test('Free flow without an agent still seeds an editable draft and sends nothing', () => {
  const freeFlow = mainSource.slice(
    mainSource.indexOf('const startFreeFlow'),
    mainSource.indexOf('const startPlanFlow'),
  );
  assert.match(
    freeFlow,
    /if \(!agent\) \{\s*setPendingComposerText\(outcome\);\s*openThreadWorkspace\(thread\.id, true\);\s*return;\s*\}/,
  );
  const seedAt = freeFlow.indexOf('setPendingComposerText(outcome)');
  const sendAt = freeFlow.indexOf('sendHarnessText(ready.binding.sessionId, outcome)');
  assert.ok(seedAt < sendAt, 'the draft path must return before any session is created');
});

test('one approach decision cannot start two worktrees', () => {
  const freeFlow = mainSource.slice(
    mainSource.indexOf('const startFreeFlow'),
    mainSource.indexOf('const startPlanFlow'),
  );
  assert.match(freeFlow, /if \(!outcome \|\| repositoryFlowBusy\) return;/);
  assert.match(composerSource, /const showWorkModeSelector = layout === 'home' && !!onCapture && !!onHomeWorkModeChange;/);
});
