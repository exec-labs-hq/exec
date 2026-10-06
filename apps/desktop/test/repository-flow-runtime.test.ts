import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const shellRuntime = read('../ui/app/console/composition/runtime/useConsoleShellRuntime.ts');
const publicPort = read('../ui/features/projects/public.ts');
const operation = read('../ui/features/projects/hooks/useRepositoryOperation.ts');
const flow = read('../ui/features/projects/hooks/useRepositoryFlow.ts');

test('project operations retain their accepted operation through progress, cancellation, and settlement', () => {
  assert.match(publicPort, /export \{ useRepositoryOperation \} from '\.\/hooks\/useRepositoryOperation\.js';/);
  assert.match(operation, /currentOperationRef\.current = accepted;[\s\S]*setOperation\(accepted\);/);
  assert.match(operation, /if \(currentOperationRef\.current\?\.id !== accepted\.id\) return;[\s\S]*currentOperationRef\.current = progress;[\s\S]*setOperation\(progress\);/);
  assert.match(operation, /if \(currentOperationRef\.current\?\.id === accepted\.id\) \{[\s\S]*currentOperationRef\.current = null;[\s\S]*setOperation\(null\);/);
  assert.match(operation, /if \(!accepted \|\| accepted\.id !== operationId\) return;[\s\S]*cancelNativeOperation\(accepted\.id\)/);
});

test('repository import stages Home choice without making a worktree and cleans up its default lookup', () => {
  const importFlow = flow.slice(
    flow.indexOf('const startNewWorkForImportedRepository'),
    flow.indexOf('const openRepositoryWithThread'),
  );
  assert.match(publicPort, /export \{ useRepositoryFlow \} from '\.\/hooks\/useRepositoryFlow\.js';/);
  assert.match(flow, /void getRepositoryDefaults\(\)[\s\S]*if \(active\) setRepositoryDefaultsRoot\(defaults\.repositoriesRoot\);[\s\S]*if \(active\) setRepositoryFlowError\('Project defaults could not be loaded\. Try again\.'\);[\s\S]*return \(\) => \{\s*active = false;/);
  assert.match(importFlow, /repositories: \[repository,[\s\S]*if \(!\(await options\.confirmLeave\(\)\)\) return;[\s\S]*options\.goHomeForNewWork\(repository\.id\);/);
  assert.doesNotMatch(importFlow, /startCreateThreadWorktree/);
  assert.match(flow, /const openLocalRepository = useCallback[\s\S]*pickFolder\('Open Project'\)[\s\S]*startRegisterRepository\(path\)[\s\S]*finally \{\s*setRepositoryFlowBusy\(false\);/);
  assert.match(shellRuntime, /const operation = useRepositoryOperation\(\);[\s\S]*?const repositoryFlow = useRepositoryFlow\(\{/);
  assert.doesNotMatch(shellRuntime, /waitForOperation|startRegisterRepository|pickFolder\('Open Project'\)/);
});

test('repository defaults expose retry path and recover on session change', () => {
  assert.match(flow, /const retryRepositoryDefaults = useCallback/);
  assert.match(flow, /retryRepositoryDefaults: \(\) => Promise<void>;/);
  assert.match(flow, /useCoreEvent\('auth:session-changed', \(\) => \{/);
  assert.match(flow, /void retryRepositoryDefaults\(\);/);
});
