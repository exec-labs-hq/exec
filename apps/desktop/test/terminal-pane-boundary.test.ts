import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const pane = read('../ui/features/terminal/components/TerminalPane.tsx');
const runtime = read('../ui/features/terminal/runtime/terminalRuntime.ts');
const sessionState = read('../ui/features/terminal/runtime/useTerminalSessionState.ts');
const view = read('../ui/features/terminal/components/TerminalView.tsx');

test('the final terminal owner docks before paint, reuses views, and preserves F6 escape', () => {
  assert.match(pane, /useLayoutEffect\(\(\) => \{[\s\S]*?dockTerminalView\(record, container\);/);
  assert.match(pane, /event\.key === 'F6'[\s\S]*?escapeRef\.current\?\.\(\)/);
  assert.match(pane, /new MutationObserver\(\(\) => \{ record\.term\.options\.theme = terminalTheme\(\); \}\)/);
  assert.match(pane, /new ResizeObserver\(\(\) => \{ if \(active\) fitTerminalView\(record, container\); \}\)/);
  assert.match(runtime, /const views = new Map<string, Map<string, TerminalViewRecord>>\(\);/);
  assert.match(runtime, /if \(existing\) return existing;/);
  assert.match(runtime, /container\.replaceChildren\(record\.term\.element\)/);
  assert.match(runtime, /function disposeTerminalView[\s\S]*?record\.term\.dispose\(\)/);
});

test('session snapshots retain identity until rendered lifecycle fields change', () => {
  assert.match(sessionState, /previous\.threadId === next\.threadId && previous\.slotId === next\.slotId/);
  assert.match(sessionState, /previous\.state === next\.state && previous\.generation === next\.generation/);
  assert.match(sessionState, /previous\.lastFailure === next\.lastFailure/);
});

test('final terminal owners remain independent of Console', () => {
  for (const source of [pane, runtime, sessionState]) {
    assert.doesNotMatch(source, /console\//);
  }
  assert.match(view, /restartTerminalSession\(threadId, slotId\)/);
  assert.match(view, /failure !== 'definition_unavailable' && failure !== 'disabled'/);
});
