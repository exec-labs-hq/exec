import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  SURFACE_BREATHING_ROOM,
  SURFACE_MIN_BOTTOM_INSET,
  surfaceBottomInset,
} from '../ui/console/editor/composer-clearance.js';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const codeEditor = read('../ui/console/editor/CodeEditor.tsx');
const diffView = read('../ui/console/editor/DiffView.tsx');
const threadView = read('../ui/console/HarnessThreadView.tsx');
const mainSource = read('../ui/console/main.tsx');
const workspaceTabContent = read('../ui/console/WorkspaceTabContent.tsx');
const clearanceHook = read('../ui/console/useComposerClearance.ts');

test('a docked composer is cleared with breathing room above it', () => {
  assert.equal(surfaceBottomInset(120), 120 + SURFACE_BREATHING_ROOM);
  assert.equal(surfaceBottomInset(160.4), 160 + SURFACE_BREATHING_ROOM);
});

test('an unmeasured or absent composer still leaves a minimum inset', () => {
  // Zero would render the final line flush against the bottom of the window.
  assert.equal(surfaceBottomInset(0), SURFACE_MIN_BOTTOM_INSET);
  assert.equal(surfaceBottomInset(-40), SURFACE_MIN_BOTTOM_INSET);
  assert.equal(surfaceBottomInset(Number.NaN), SURFACE_MIN_BOTTOM_INSET);
  assert.equal(surfaceBottomInset(Number.POSITIVE_INFINITY), SURFACE_MIN_BOTTOM_INSET);
  assert.ok(surfaceBottomInset(1) >= SURFACE_MIN_BOTTOM_INSET);
});

test('the inset grows with the composer so every surface tracks it as it expands', () => {
  const collapsed = surfaceBottomInset(96);
  const expanded = surfaceBottomInset(160);
  assert.ok(expanded > collapsed);
});

test('files clear the composer the same way the conversation does', () => {
  // One formula, three surfaces: a file must not need its own rule.
  assert.match(threadView, /paddingBottom: surfaceBottomInset\(bottomInset\)/);
  assert.match(codeEditor, /padding: \{ top: 14, bottom: surfaceBottomInset\(bottomInset\) \}/);
  const diffPaddings = diffView.match(/bottom: surfaceBottomInset\(bottomInset\)/g) ?? [];
  assert.equal(diffPaddings.length, 2, 'both editable and review diffs clear the composer themselves');
  assert.doesNotMatch(
    diffView,
    /finding \? surfaceBottomInset\(0\) : surfaceBottomInset\(bottomInset\)/,
    'a comment-local action must not make the review diff surrender its own composer clearance',
  );
  assert.doesNotMatch(
    diffView,
    /style=\{\{ paddingBottom: surfaceBottomInset\(bottomInset\) \}\}/,
    'a review finding must not add a separate center-surface action strip',
  );
  // The hardcoded inset that ignored the composer must not come back.
  assert.doesNotMatch(diffView, /padding: \{ top: 14, bottom: 14 \}/);
  assert.doesNotMatch(threadView, /Math\.max\(24, bottomInset \+ 16\)/);
});

test('the shell clears only the pane that owns the one composer', () => {
  assert.match(mainSource, /const composerOwnsTab = composerOwnerTab\?\.id === tab\.id/);
  assert.match(mainSource, /bottomInset=\{composerOwnsTab \? composerClearance\.height \+ composerClearance\.gap : 0\}/);
  // A terminal never carries a prompt box, so it has no composer to clear: it
  // renders without any bottomInset at all.
  assert.match(workspaceTabContent, /<TerminalView[\s\S]{0,220}slotId=\{tab\.slotId\}/);
  assert.doesNotMatch(workspaceTabContent, /<TerminalView[\s\S]{0,220}bottomInset/);
  assert.doesNotMatch(workspaceTabContent, /terminalBottomInset/);
  assert.match(mainSource, /useComposerClearance\(\s*isLive && composerDockInsets !== null/);
  assert.match(workspaceTabContent, /<CodeEditor[\s\S]{0,180}bottomInset=\{bottomInset\}/);
  assert.match(workspaceTabContent, /<DiffView[\s\S]{0,120}bottomInset=\{bottomInset\}/);
  assert.match(mainSource, /useComposerClearance/);
  assert.match(clearanceHook, /const observer = new ResizeObserver\(measure\);/);
});

test('the dock stays mounted but is scoped to its owning split pane', () => {
  assert.match(mainSource, /const composerOwnerTab = resolveWorkspaceComposerOwner/);
  assert.match(mainSource, /const composerDockInsets = activeTaskConversationId \|\| !activeThread[\s\S]{0,220}workspaceComposerDockInsets/);
  assert.match(mainSource, /hidden=\{composerDockInsets === null\}/);
  assert.match(mainSource, /style=\{composerDockInsets \? \{ left: composerDockInsets\.left, right: composerDockInsets\.right \} : undefined\}/);
});
