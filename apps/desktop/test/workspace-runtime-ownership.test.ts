import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const workspaceRuntime = read('../ui/app/console/composition/runtime/useConsoleWorkspaceRuntime.ts');
const publicPort = read('../ui/features/workspace/public.ts');
const tabs = read('../ui/features/workspace/hooks/useWorkspaceTabsRuntime.ts');
const layout = read('../ui/features/workspace/hooks/useWorkspaceLayout.ts');

test('workspace runtime owns tab persistence, cache, active-thread identity, and first bound-chat render', () => {
  assert.match(publicPort, /export \{ useWorkspaceTabsRuntime \} from '\.\/hooks\/useWorkspaceTabsRuntime\.js';/);
  assert.match(workspaceRuntime, /const tabs = useWorkspaceTabsRuntime\(/);
  assert.doesNotMatch(workspaceRuntime, /const \[workspaceTabs, setWorkspaceTabs\] = useState\(/);
  assert.doesNotMatch(workspaceRuntime, /const workspaceTabsByThreadRef = useRef/);
  assert.match(tabs, /const pruned = pruneWorkspaceTabs\(workspaceTabs, MAX_WORKSPACE_TABS\);[\s\S]*saveStoredWorkspaceTabs\(activeThreadId, pruned\);/);
  assert.match(tabs, /const currentThreadId = activeThreadIdRef\.current;[\s\S]*saveStoredWorkspaceTabs\(currentThreadId, pruned\);/);
  assert.match(tabs, /const tabs = fresh[\s\S]*existing \?\? loadStoredWorkspaceTabs\(threadId\) \?\? emptyWorkspaceTabs\(\);/);
  assert.match(tabs, /addBoundHarnessChat\(tabs, \{[\s\S]*sessionId: boundSession\.id,[\s\S]*harnessId: boundSession\.harnessId,[\s\S]*selectedModelId: boundSession\.modelId,/);
  assert.doesNotMatch(tabs, /console\//);
});

test('workspace layout owns split, rail, dimensions, and pending split state through final-only ports', () => {
  assert.match(publicPort, /export \{ useWorkspaceLayout \} from '\.\/hooks\/useWorkspaceLayout\.js';/);
  assert.match(layout, /const \[workspaceSplit, setWorkspaceSplit\] = useState<WorkspaceSplit \| null>\(null\);/);
  assert.match(layout, /const \[pendingWorkspaceSplitFile, setPendingWorkspaceSplitFile\]/);
  assert.match(layout, /const \[workspaceRailVisibility, setWorkspaceRailVisibility\] = useState<WorkspaceRailVisibility>\(\{/);
  assert.match(layout, /const \[gitChangesRequest, setGitChangesRequest\] = useState\(0\);[\s\S]*const \[reviewRequest, setReviewRequest\] = useState\(0\);/);
  assert.match(layout, /const \[rightWidth, setRightWidth\] = useState\(300\);[\s\S]*const \[sidebarWidth, setSidebarWidth\] = useState\(260\);/);
  assert.match(layout, /const split = useWorkspaceSplit\([\s\S]*const rails = useWorkspaceRailControls\(/);
  assert.doesNotMatch(layout, /console\//);
  assert.doesNotMatch(workspaceRuntime, /const \[workspaceSplit, setWorkspaceSplit\]/);
  assert.doesNotMatch(workspaceRuntime, /const \[workspaceRailVisibility, setWorkspaceRailVisibility\]/);
});
