import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  SURFACE_BREATHING_ROOM,
  SURFACE_MIN_BOTTOM_INSET,
  surfaceBottomInset,
} from '../ui/features/conversations/transcript/model/composer-clearance.js';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const codeEditor = read('../ui/features/workspace/documents/code/CodeEditor.tsx');
const diffView = [
  read('../ui/features/workspace/diffs/components/DiffView.tsx'),
  read('../ui/features/workspace/diffs/components/DiffEditorSurface.tsx'),
].join('\n');
const threadView = read('../ui/features/conversations/transcript/components/HarnessThreadView.tsx');
const transcriptViewport = read('../ui/features/conversations/transcript/components/TranscriptViewport.tsx');
const tabContentRenderer = read('../ui/app/console/composition/render/useWorkspaceTabContentRenderer.tsx');
const conversationComposition = read('../ui/app/console/composition/runtime/useConsoleConversationCore.ts');
const composerRegion = read('../ui/app/console/composition/ConsoleComposerRegion.tsx');
const workspaceTabContent = read('../ui/features/workspace/components/WorkspaceTabContentAdapter.tsx');
const clearanceHook = read('../ui/features/conversations/composer/hooks/useComposerClearance.ts');
const composerRuntime = read('../ui/features/conversations/composer/hooks/useComposerRuntime.ts');
const workspaceComposerDestination = read('../ui/features/conversations/composer/workspace/useWorkspaceComposerDestination.ts');
const workspaceComposerDock = read('../ui/features/workspace/layout/WorkspaceComposerDock.tsx');
const consoleComposerSurface = read('../ui/app/console/composition/ConsoleComposerSurface.tsx');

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
  assert.match(threadView, /scrollPaddingBottom=\{surfaceBottomInset\(props\.bottomInset \?\? 0\)\}/);
  assert.match(transcriptViewport, /paddingBottom: scrollPaddingBottom/);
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
  assert.doesNotMatch(transcriptViewport, /Math\.max\(24, bottomInset \+ 16\)/);
});

test('the shell clears only the pane that owns the one composer', () => {
  assert.match(tabContentRenderer, /const composerOwnsTab = conversation\.composerOwnerTab\?\.id === tab\.id/);
  assert.match(tabContentRenderer, /bottomInset=\{composerOwnsTab \? conversation\.composerClearance\.height \+ conversation\.composerClearance\.gap : 0\}/);
  // A terminal never carries a prompt box, so it has no composer to clear: it
  // renders without any bottomInset at all.
  const terminalBranch = workspaceTabContent.slice(
    workspaceTabContent.indexOf("if (tab.kind === 'terminal')"),
  );
  const terminalView = terminalBranch.match(/<TerminalView[\s\S]*?\/>/)?.[0] ?? '';
  assert.match(terminalView, /slotId=\{tab\.slotId\}/);
  assert.doesNotMatch(terminalView, /bottomInset/);
  assert.doesNotMatch(workspaceTabContent, /terminalBottomInset/);
  assert.match(workspaceComposerDestination, /useComposerClearance\(\s*state\.isLive && composerDockInsets !== null/);
  assert.match(workspaceTabContent, /<CodeEditor[\s\S]{0,180}bottomInset=\{bottomInset\}/);
  assert.match(workspaceTabContent, /<DiffView[\s\S]{0,120}bottomInset=\{bottomInset\}/);
  assert.match(conversationComposition, /useComposerRuntime/);
  assert.match(composerRuntime, /useWorkspaceComposerDestination/);
  assert.match(clearanceHook, /const observer = new ResizeObserver\(measure\);/);
});

test('the dock stays mounted but is scoped to its owning split pane', () => {
  assert.match(conversationComposition, /const composer = useComposerRuntime/);
  assert.match(workspaceComposerDestination, /const composerDockInsets = state\.activeTaskConversationId \|\| !state\.hasActiveThread[\s\S]{0,260}workspaceComposerDockInsets/);
  assert.match(composerRegion, /<ConsoleComposerSurface[\s\S]{0,180}dockRef=\{conversation\.composerDockRef\}[\s\S]{0,180}dockInsets=\{conversation\.composerDockInsets\}/);
  assert.match(consoleComposerSurface, /<WorkspaceComposerDock[\s\S]{0,180}dockRef=\{dockRef\}[\s\S]{0,180}dockInsets=\{dockInsets\}/);
  assert.match(workspaceComposerDock, /hidden=\{dockInsets === null\}/);
  assert.match(workspaceComposerDock, /style=\{dockInsets \? \{ left: dockInsets\.left, right: dockInsets\.right \} : undefined\}/);
});
