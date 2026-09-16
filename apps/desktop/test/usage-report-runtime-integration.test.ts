import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const rootState = read('../ui/app/console/composition/runtime/useConsoleRootState.ts');
const shellRegion = read('../ui/app/console/composition/ConsoleShellRegion.tsx');
const overlayRegion = read('../ui/app/console/composition/ConsoleOverlayRegion.tsx');
const route = read('../ui/app/console/model/route.ts');
const publicPort = read('../ui/features/usage/public.ts');
const runtime = read('../ui/features/usage/runtime/useUsageReport.ts');

test('Console consumes Usage scope and report lifecycle through the final public runtime', () => {
  assert.match(publicPort, /export \{ useUsageReport \} from '\.\/runtime\/useUsageReport\.js';/);
  assert.match(rootState, /const usage = useUsageReport\(\{ isSettingsUsageRoute: routeState\.isSettingsUsageRoute \}\);/);
  assert.match(route, /isSettingsUsageRoute: route === 'settings:usage'/);
  assert.match(rootState, /const usage = useUsageReport/);
  assert.match(shellRegion, /onOpenUsage=\{usage\.openAllProjects\}/);
  assert.match(overlayRegion, /onCloseScope=\{usage\.closeUsage\}/);
  assert.match(overlayRegion, /onProjectSelect=\{usage\.openProject\}/);
  assert.doesNotMatch(rootState, /getCodingHarnessUsageReport/);
  assert.doesNotMatch(rootState, /const usageRequested/);
  assert.doesNotMatch(rootState, /setUsageScope/);
  assert.match(runtime, /const requested = scope !== null \|\| isSettingsUsageRoute;/);
  assert.match(runtime, /let current = true;/);
  assert.match(runtime, /return \(\) => \{ current = false; \};/);
});
