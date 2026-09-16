import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const consoleShellRuntimeSource = readFileSync(new URL('../ui/app/console/composition/runtime/useConsoleShellRuntime.ts', import.meta.url), 'utf8');
const navigationSource = readFileSync(
  new URL('../ui/app/console/navigation/useConsoleNavigation.ts', import.meta.url),
  'utf8',
);
const historySource = readFileSync(
  new URL('../ui/app/console/navigation/history.ts', import.meta.url),
  'utf8',
);

function section(source: string, startMarker: string, endMarker: string): string {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `missing source section: ${startMarker}`);
  return source.slice(start, end);
}

test('legacy thread and session targets resolve without losing the current workspace', () => {
  const navigateNow = section(navigationSource, '  const navigateNow = useCallback(', '  const navigate = useCallback(');
  const navigate = section(navigationSource, '  const navigate = useCallback(', '  const navigateAfterLeaveConfirmed');

  assert.match(consoleShellRuntimeSource, /useConsoleNavigation\(\{/);
  assert.match(navigate, /const parsed = parseConsoleRoute\(target\)/);
  assert.match(navigateNow, /parsed\.kind === 'thread'[\s\S]*?route: 'live', threadId: parsed\.threadId/);
  assert.match(navigateNow, /parsed\.kind === 'session'[\s\S]*?route: 'live', threadId: current\.threadId/);
  assert.match(navigateNow, /view = \{ route: routeKeyFor\(parsed\), threadId: current\.threadId \}/);
  assert.match(navigateNow, /parsed\.kind === 'thread' && view\.threadId[\s\S]*?openThreadWorkspace\(view\.threadId\)/);
  assert.match(navigateNow, /appendNavigationHistory\(history, view\)/);
  assert.match(historySource, /const current = history\.stack\[history\.index\];[\s\S]*?current\.route === view\.route && current\.threadId === view\.threadId[\s\S]*?history\.stack\.slice\(0, history\.index \+ 1\)[\s\S]*?stack\.push\(view\)/);
  assert.match(navigateNow, /view\.route !== current\.route \|\| view\.threadId !== current\.threadId/);
});

test('route transitions, history arrows, and settings deep closes retain the leave guard', () => {
  const navigate = section(navigationSource, '  const navigate = useCallback(', '  const navigateAfterLeaveConfirmed');
  assert.match(navigate, /parsed\.kind === 'profile'[\s\S]*?navigateNow\(parsed\);[\s\S]*?withLeaveGuard\(\(\) => navigateNow\(parsed\)\)/);

  const history = section(navigationSource, '  const goBack = useCallback(', '  const activeHistory');
  assert.match(history, /const goBack = useCallback\(\(\) => \{[\s\S]*?withLeaveGuard\(\(\) => \{[\s\S]*?previousNavigationHistory\(historyRef\.current\)[\s\S]*?applyView\(previous\.view\)/);
  assert.match(history, /const goForward = useCallback\(\(\) => \{[\s\S]*?withLeaveGuard\(\(\) => \{[\s\S]*?nextNavigationHistory\(historyRef\.current\)[\s\S]*?applyView\(next\.view\)/);
  assert.match(historySource, /if \(history\.index <= 0\) return null;/);
  assert.match(historySource, /if \(history\.index >= history\.stack\.length - 1\) return null;/);
  assert.match(navigationSource, /const closeSettings = useCallback\(\(\) => \{[\s\S]*?if \(canBack\) \{[\s\S]*?goBack\(\);[\s\S]*?navigate\('home'\);/);
  assert.match(navigationSource, /useCoreEvent\('console:navigate', \(payload\) => navigate\(payload\.page\)\)/);
});
