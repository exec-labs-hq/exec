import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const renderer = read('../ui/app/console/composition/render/useWorkspaceTabContentRenderer.tsx');
const adapter = read('../ui/features/workspace/components/WorkspaceTabContentAdapter.tsx');
const workspacePublic = read('../ui/features/workspace/public.ts');
const terminalView = read('../ui/features/terminal/components/TerminalView.tsx');
const reviewFindingAnnotation = read('../ui/features/reviews/components/ReviewFindingAnnotation.tsx');
const reviewFindingView = read('../ui/features/reviews/components/ReviewFindingView.tsx');
const documentRenderers = [
  read('../ui/features/workspace/documents/code/CodeEditor.tsx'),
  read('../ui/features/workspace/documents/large-file/LargeFileView.tsx'),
  read('../ui/features/workspace/documents/markdown/MarkdownDocumentView.tsx'),
  read('../ui/features/workspace/documents/output/OutputView.tsx'),
];

test('Workspace tab rendering is feature-owned', () => {
  assert.match(workspacePublic, /WorkspaceTabContentAdapter/);
  assert.match(renderer, /WorkspaceTabContentAdapter[\s\S]*from '\.\.\/\.\.\/\.\.\/\.\.\/features\/workspace\/public\.js'/);
  assert.match(renderer, /<WorkspaceTabContentAdapter[\s\S]*?snapshots=\{root\.restoredConversationSnapshots\}[\s\S]*?terminalAgents=\{conversation\.promptTerminalAgents\}/);
});

test('every workspace tab kind retains its existing child and callback boundaries', () => {
  for (const kind of ['goal', 'chat', 'markdown', 'edit', 'review-finding', 'output', 'terminal']) {
    assert.match(adapter, new RegExp(`tab\\.kind === '${kind}'`), `${kind} tab branch must remain`);
  }
  assert.match(adapter, /<PlanEditorPage[\s\S]*?onStartPlanImplementation=\{\(request\) => onStartPlanImplementation\(request, tab\.goalId\)\}/);
  assert.match(adapter, /<HarnessThreadView[\s\S]*?onReconnect=\{\(\) => onReconnect\(tab\.sessionId!\)\}[\s\S]*?onSnapshotLoaded=/);
  assert.match(adapter, /<MarkdownDocumentView[\s\S]*?onChange=\{\(content\) => onMarkdownChange\(tab, content\)\}/);
  assert.match(adapter, /<CodeEditor[\s\S]*?onDiagnosticsChange=\{\(hasErrors\) => onEditDiagnosticsChange\(tab, hasErrors\)\}/);
  assert.match(adapter, /<DiffView[\s\S]*?onFixReviewFinding=\{onFixReviewFinding\}/);
  assert.match(adapter, /<TerminalView[\s\S]*?onClose=\{\(\) => onCloseTerminal\(tab\.id\)\}/);
  assert.doesNotMatch(adapter, /console\//);
  assert.match(adapter, /TerminalView.*terminal\/public\.js/);
  assert.match(adapter, /ReviewFindingAnnotation.*reviews\/public\.js/);
  assert.match(adapter, /PlanEditorPage.*goals\/public\.js/);
});

test('terminal and review tab leaves are final-owned', () => {
  for (const source of [terminalView, reviewFindingAnnotation, reviewFindingView]) {
    assert.ok(source.split('\n').length < 200);
    assert.doesNotMatch(source, /console\//);
  }
  assert.match(terminalView, /restartTerminalSession\(threadId, slotId\)/);
  assert.match(terminalView, /role="status" aria-live="polite"/);
  assert.match(reviewFindingAnnotation, /Fix with AI/);
  assert.match(reviewFindingAnnotation, /onFix\(finding\)/);
  assert.match(reviewFindingView, /This file is no longer part of the current changes\./);
});

test('workspace document renderers are final-owned', () => {
  for (const source of documentRenderers) {
    assert.ok(source.split('\n').length < 200);
    assert.doesNotMatch(source, /console\//);
  }
  assert.match(adapter, /documents\/code\/public\.js/);
  assert.match(adapter, /documents\/large-file\/public\.js/);
  assert.match(adapter, /documents\/markdown\/public\.js/);
  assert.match(adapter, /documents\/output\/public\.js/);
});

test('composition retains versioned workspace updates and task completion refreshes', () => {
  const adapterCall = renderer.slice(renderer.indexOf('<WorkspaceTabContentAdapter'));
  assert.match(adapterCall, /onMarkdownChange=\{\(markdown, content\) => workspace\.setWorkspaceTabs/);
  assert.match(adapterCall, /onEditSave=\{async \(edit\) => \{[\s\S]*?root\.setChangesVersion\(\(version\) => version \+ 1\)/);
  assert.match(adapterCall, /onDiffSave=\{async \(diff\) => \{[\s\S]*?root\.setChangesVersion\(\(version\) => version \+ 1\)/);
  assert.match(adapterCall, /onConversationStateChange=\{\(conversationId, state\) => \{[\s\S]*?root\.taskRuntimeState\.refreshTasks\(\)/);
});
