import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const composition = read('../ui/app/console/composition/runtime/useConsoleConversationCore.ts');
const runtime = read('../ui/features/conversations/composer/hooks/useComposerRuntime.ts');
const publicPort = read('../ui/features/conversations/composer/public.ts');

test('Composer runtime owns cross-surface dock state through narrow Workspace ports', () => {
  assert.match(publicPort, /useComposerRuntime.*hooks\/useComposerRuntime/);
  assert.match(composition, /const composer = useComposerRuntime\(\{/);
  assert.match(composition, /home: \{[\s\S]*?pendingComposerPastedText,[\s\S]*?pendingComposerText,[\s\S]*?takePendingComposerPastedText,[\s\S]*?takePendingComposerText,/);
  assert.match(composition, /workspace: \{[\s\S]*?activeWorkspaceTab,[\s\S]*?workspaceTabs,[\s\S]*?\},[\s\S]*?\}, \{[\s\S]*?workspace: \{[\s\S]*?confirmLeave,[\s\S]*?setActiveThreadId,[\s\S]*?setWorkspaceRailVisibility,[\s\S]*?setWorkspaceTabs,/);
  assert.doesNotMatch(composition, /const \[composerContext, setComposerContext\]/);
  assert.doesNotMatch(composition, /const \[workspaceComposerFocusRequest, setWorkspaceComposerFocusRequest\]/);
  assert.doesNotMatch(composition, /const \[pinnedPromptDocumentId, setPinnedPromptDocumentId\]/);

  assert.match(runtime, /const \[pinnedPromptDocumentId, setPinnedPromptDocumentId\] = useState/);
  assert.match(runtime, /const \[pinnedPromptTerminalTabId, setPinnedPromptTerminalTabId\] = useState/);
  assert.match(runtime, /const \[composerContext, setComposerContext\] = useState/);
  assert.match(runtime, /const \[composerSubmitRequest, setComposerSubmitRequest\] = useState/);
  assert.match(runtime, /const \[composerSendFailure, setComposerSendFailure\] = useState/);
  assert.match(runtime, /useWorkspaceComposerDestination\(\{[\s\S]*?pinnedDocumentTabId: pinnedPromptDocumentId,[\s\S]*?pinnedTerminalTabId: pinnedPromptTerminalTabId,[\s\S]*?\}, \{[\s\S]*?setPinnedDocumentTabId: setPinnedPromptDocumentId,[\s\S]*?setPinnedTerminalTabId: setPinnedPromptTerminalTabId,/);
  assert.match(runtime, /current\.filter\(\(item\) => item\.id !== id\)/);
  assert.match(runtime, /new Set\(current\.map\(\(item\) => item\.id\)\)/);
  assert.match(runtime, /onInitialTextApplied: home\.takePendingComposerText,/);
  assert.match(runtime, /onInitialPastedTextAttachmentsApplied: home\.takePendingComposerPastedText,/);
  assert.match(runtime, /onContextConsumed: onContextCleared,/);
  assert.doesNotMatch(runtime, /console\//);
});
