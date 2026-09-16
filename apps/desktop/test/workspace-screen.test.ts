import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const canvas = read('../ui/app/console/composition/ConsoleWorkspaceCanvasRegion.tsx');
const workspaceScreen = read('../ui/features/workspace/screens/WorkspaceScreen.tsx');
const splitRuntime = read('../ui/features/workspace/tabs/runtime/useWorkspaceSplit.ts');
const workspaceLayout = read('../ui/features/workspace/hooks/useWorkspaceLayout.ts');

test('WorkspaceScreen keeps the mounted canvas, split geometry, and task precedence stable', () => {
  assert.match(canvas, /<WorkspaceScreen[\s\S]*?isLive=\{root\.routeState\.isLive\}[\s\S]*?activeTaskConversationId=\{root\.taskRuntimeState\.activeTaskConversationId\}[\s\S]*?activeWorkspaceTabId=\{workspace\.activeWorkspaceTab\?\.id \?\? null\}/);
  assert.match(canvas, /const split = workspace\.hasWorkspaceSplit && workspace\.workspaceSplit && workspace\.splitWorkspaceTab && workspace\.primaryWorkspaceTab\s*\?\s*\{[\s\S]*?containerRef: workspace\.containerRef,[\s\S]*?gridTemplateColumns:[\s\S]*?renderDivider: \(\) => workspace\.effectiveLeftWidth === null[\s\S]*?<WorkspaceSplitResizeHandle[\s\S]*?bounds=\{workspace\.bounds\}[\s\S]*?onRequestWidth=\{workspace\.requestResize\}/);
  assert.match(workspaceLayout, /const split = useWorkspaceSplit\(\{/);
  assert.match(splitRuntime, /workspaceSplitLeftWidthForRatio/);
  assert.match(canvas, /renderTaskChat=\{ports\.render\.renderLiveTaskChat\}/);
  assert.match(canvas, /renderErrorBoundary=\{\(resetKeys, content\) => \([\s\S]*?<ExecErrorBoundary scope="center" resetKeys=\{resetKeys\}>/);

  assert.match(workspaceScreen, /<section className="min-h-0 flex-1 overflow-hidden" hidden=\{!isLive\}>/);
  assert.match(workspaceScreen, /split && !activeTaskConversationId/);
  assert.match(workspaceScreen, /split\.side === 'left'[\s\S]*?ariaLabel="Left workspace split"[\s\S]*?pane=\{split\.secondary\}/);
  assert.match(workspaceScreen, /ariaLabel="Main workspace split"[\s\S]*?pane=\{split\.primary\}/);
  assert.match(workspaceScreen, /split\.side === 'right'[\s\S]*?ariaLabel="Right workspace split"[\s\S]*?pane=\{split\.secondary\}/);
  assert.match(workspaceScreen, /renderErrorBoundary\(\[activeThreadId, pane\.id\], pane\.renderContent\(\)\)/);
  assert.match(workspaceScreen, /\[activeThreadId, activeWorkspaceTabId \?\? 'empty-workspace'\]/);
  assert.match(workspaceScreen, /const standardCanvas = activeTaskConversationId[\s\S]*?renderTaskChat\(activeTaskConversationId\)[\s\S]*?: !hasActiveThread[\s\S]*?: activeWorkspaceTabId !== null[\s\S]*?renderActiveWorkspaceTab\(\)/);
  assert.doesNotMatch(workspaceScreen, /console\//);
});
