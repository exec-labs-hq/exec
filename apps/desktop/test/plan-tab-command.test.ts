import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const workspaceCommandsSource = readFileSync(new URL('../ui/app/console/composition/runtime/useConsoleWorkspaceCommands.ts', import.meta.url), 'utf8');
const publicPortSource = readFileSync(new URL('../ui/features/goals/public.ts', import.meta.url), 'utf8');
const commandSource = readFileSync(
  new URL('../ui/features/goals/workspace/usePlanTabCommands.ts', import.meta.url),
  'utf8',
);

test('Plan-tab opening preserves its single-flight draft reuse and latest-thread contract', () => {
  assert.match(workspaceCommandsSource, /usePlanTabCommands/);
  assert.match(workspaceCommandsSource, /const \{ createPlanTab \} = usePlanTabCommands\(\{[\s\S]*?activeRepository: workspace\.activeRepository,[\s\S]*?activeThreadIdRef: workspace\.activeThreadIdRef,[\s\S]*?confirmLeave: shell\.confirmLeave,[\s\S]*?currentUserId: root\.currentUser\?\.id,[\s\S]*?latestRepositoryThread,[\s\S]*?openPlanInWorkspace: plans\.openPlanInWorkspace,[\s\S]*?planMatchesRepository,[\s\S]*?plans: root\.cadence\.plans,[\s\S]*?repositoryFlowBusy: shell\.repositoryFlowBusy,[\s\S]*?setRepositoryFlowError: shell\.setRepositoryFlowError,[\s\S]*?startPlanFlow: plans\.startPlanFlow,[\s\S]*?untitledPlanTitle: UNTITLED_PLAN_TITLE,[\s\S]*?workspaceThreads: root\.workspace\.threads,/);
  assert.match(publicPortSource, /usePlanTabCommands/);
  assert.doesNotMatch(commandSource, /shared\/ipc/);
  assert.match(commandSource, /const planTabOpeningRef = useRef\(false\);/);
  assert.match(commandSource, /if \(!activeRepository \|\| repositoryFlowBusy \|\| planTabOpeningRef\.current\) return;/);
  assert.match(commandSource, /planTabOpeningRef\.current = true;/);
  assert.match(commandSource, /!plan\.confirmedPlanRevisionId[\s\S]*?plan\.title === untitledPlanTitle[\s\S]*?plan\.ownerUserId === currentUserId[\s\S]*?planMatchesRepository\(plan, repository\)/);
  assert.match(commandSource, /openPlanInWorkspace\(reusableDraft\.id\)[\s\S]*?\.catch\(\(error: unknown\) => setRepositoryFlowError\(errorMessage\(error\)\)\)[\s\S]*?\.finally\(\(\) => \{\s+planTabOpeningRef\.current = false;/);
  assert.match(commandSource, /confirmLeave\(\)[\s\S]*?if \(!mayLeave\) return undefined;[\s\S]*?startPlanFlow\([\s\S]*?repositoryId,[\s\S]*?untitledPlanTitle,[\s\S]*?latestRepositoryThread\(workspaceThreads, repositoryId, activeThreadIdRef\.current\),[\s\S]*?\.finally\(\(\) => \{\s+planTabOpeningRef\.current = false;/);
});
