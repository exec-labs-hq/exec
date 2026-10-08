import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const rootState = readFileSync(new URL('../ui/app/console/composition/runtime/useConsoleRootState.ts', import.meta.url), 'utf8');
const workspaceRuntime = readFileSync(new URL('../ui/app/console/composition/runtime/useConsoleWorkspaceRuntime.ts', import.meta.url), 'utf8');
const conversationCore = readFileSync(new URL('../ui/app/console/composition/runtime/useConsoleConversationCore.ts', import.meta.url), 'utf8');
const route = readFileSync(new URL('../ui/app/console/model/route.ts', import.meta.url), 'utf8');
const workspace = readFileSync(
  new URL('../ui/features/workspace/model/selectActiveWorkspace.ts', import.meta.url),
  'utf8',
);
const loops = readFileSync(
  new URL('../ui/features/loops/hooks/useLoopsRouteContext.ts', import.meta.url),
  'utf8',
);

test('root consumes final route, Workspace, and Loop derivations', () => {
  assert.match(rootState, /selectConsoleRoute\(route, PAGES\)/);
  assert.match(workspaceRuntime, /selectActiveWorkspace\(root\.workspace, tabs\.activeThreadId\)/);
  assert.match(conversationCore, /useLoopsRouteContext\(\{[\s\S]*?clearDraftOutsideNewRoute: root\.homeDraft\.clearLoopDraftOutsideNewRoute,[\s\S]*?route: root\.route,/);
  assert.doesNotMatch(rootState, /const isHome = route === 'home';/);
  assert.doesNotMatch(rootState, /parseLoopsRoute\(route\)/);
  assert.doesNotMatch(rootState, /parseCadenceRoute\(route\)/);

  assert.match(route, /const plansRoute: ConsolePlansRoute = parsed\.kind === 'plans' \? \{ kind: 'plans' \} : null;/);
  assert.match(route, /\['plans', \{ kind: 'plans', key: 'plans' \}\]/);
  assert.match(workspace, /thread\.id === activeThreadId/);
  assert.match(workspace, /repository\.id === activeThread\?\.repositoryId/);
  assert.match(loops, /clearDraftOutsideNewRoute\(route\)/);
  assert.match(loops, /route: parseLoopsRoute\(route\)/);
  assert.match(loops, /export interface LoopsRouteContext \{\s*route: LoopsRoute \| null;\s*\}/);
  assert.doesNotMatch(loops, /activeOrganizationId|useOrganization|organization\/|teamId/);
  assert.doesNotMatch(conversationCore, /useLoopsRouteContext\(\{[^}]*activeOrganizationId/);
});
