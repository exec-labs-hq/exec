import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const pickerRootSource = readFileSync(
  new URL('../ui/features/conversations/composer/components/PromptDestinationPicker.tsx', import.meta.url),
  'utf8',
);
const pickerMenuSource = readFileSync(
  new URL('../ui/features/conversations/composer/components/PromptDestinationMenu.tsx', import.meta.url),
  'utf8',
);
const pickerStaticOptionsSource = readFileSync(
  new URL('../ui/features/conversations/composer/components/PromptDestinationStaticOptions.tsx', import.meta.url),
  'utf8',
);
const pickerConversationsSource = readFileSync(
  new URL('../ui/features/conversations/composer/components/PromptDestinationConversationChoices.tsx', import.meta.url),
  'utf8',
);
const pickerControllerSource = readFileSync(
  new URL('../ui/features/conversations/composer/components/usePromptDestinationPicker.ts', import.meta.url),
  'utf8',
);
const pickerSource = [
  pickerRootSource,
  pickerMenuSource,
  pickerStaticOptionsSource,
  pickerConversationsSource,
  pickerControllerSource,
].join('\n');
const composerSource = readFileSync(
  new URL('../ui/features/conversations/composer/components/HarnessComposer.tsx', import.meta.url),
  'utf8',
);
const composerSelectorRowSource = readFileSync(
  new URL('../ui/features/conversations/composer/components/ComposerSelectorRow.tsx', import.meta.url),
  'utf8',
);
const composerTargetSource = readFileSync(
  new URL('../ui/features/conversations/composer/hooks/useComposerTarget.ts', import.meta.url),
  'utf8',
);
const composerControllerSource = readFileSync(
  new URL('../ui/features/conversations/composer/hooks/useHarnessComposerController.ts', import.meta.url),
  'utf8',
);
const documentComposerSource = readFileSync(
  new URL('../ui/features/workspace/documents/markdown/composer/MarkdownDocumentComposer.tsx', import.meta.url),
  'utf8',
);
const documentComposerHeaderSource = readFileSync(
  new URL('../ui/features/workspace/documents/markdown/composer/components/DocumentComposerHeader.tsx', import.meta.url),
  'utf8',
);
const destinationSource = readFileSync(
  new URL('../ui/features/conversations/composer/model/prompt-destination.ts', import.meta.url),
  'utf8',
);
const destinationHookSource = readFileSync(
  new URL('../ui/features/conversations/composer/hooks/usePromptDestination.ts', import.meta.url),
  'utf8',
);
const workspaceDestinationSource = readFileSync(
  new URL('../ui/features/conversations/composer/workspace/useWorkspaceComposerDestination.ts', import.meta.url),
  'utf8',
);
const composerRuntimeSource = readFileSync(
  new URL('../ui/features/conversations/composer/hooks/useComposerRuntime.ts', import.meta.url),
  'utf8',
);
const multipleTargetsSource = readFileSync(
  new URL('../ui/features/conversations/composer/workspace/useMultipleConversationTargets.ts', import.meta.url),
  'utf8',
);
const conversationCompositionSource = readFileSync(
  new URL('../ui/app/console/composition/runtime/useConsoleConversationCore.ts', import.meta.url),
  'utf8',
);
const composerRegionSource = readFileSync(
  new URL('../ui/app/console/composition/ConsoleComposerRegion.tsx', import.meta.url),
  'utf8',
);
const consoleComposerSurfaceSource = readFileSync(
  new URL('../ui/app/console/composition/ConsoleComposerSurface.tsx', import.meta.url),
  'utf8',
);
const openSavedConversationSource = readFileSync(
  new URL('../ui/features/conversations/workspace/useOpenSavedConversation.ts', import.meta.url),
  'utf8',
);

test('the prompt destination model and view have final Composer ownership', () => {
  for (const source of [
    pickerRootSource,
    pickerMenuSource,
    pickerStaticOptionsSource,
    pickerConversationsSource,
    pickerControllerSource,
    destinationSource,
    destinationHookSource,
  ]) {
    assert.doesNotMatch(source, /console\//);
    assert.doesNotMatch(source, /shared\/ipc/);
  }
});

test('the workspace composer names its destination and keeps the selector scoped to a worktree', () => {
  assert.match(pickerSource, /Send to/);
  assert.match(pickerSource, /aria-label=\{`Send to \$\{selectedTitle\}`\}/);
  // Aimed at a Terminal agent the control is absent: a conversation or document
  // destination beside a named terminal agent would contradict it.
  assert.match(composerControllerSource, /const pickerDestination = layout === 'docked' && !target\.terminalAgent && showsPromptDestinationPicker\(props\.destination\)/);
  assert.match(conversationCompositionSource, /useComposerRuntime\(\{[\s\S]*?activeThreadId: workspace\.activeThread\?\.id \?\? null,/);
  assert.match(composerRuntimeSource, /useWorkspaceComposerDestination\(\{/);
  assert.match(destinationHookSource, /threadId: activeThreadId,/);
  // Destinations are durable conversations, not open tabs: a worktree's history
  // does not disappear because its tabs were closed or a restart restored one.
  assert.match(workspaceDestinationSource, /hasMultipleConversations,/);
  assert.match(multipleTargetsSource, /listHarnessConversationPage\(threadId, null, CONVERSATION_TARGET_PROBE_LIMIT\)/);
  assert.doesNotMatch(conversationCompositionSource, /hasMultipleOpenConversations/);
  assert.doesNotMatch(composerRegionSource, /conversationThreadId=\{homeEntry/);
});

test('the one prompt box offers the same destinations however it is currently aimed', () => {
  // Built once and handed to both composers: two construction sites could
  // offer two different sets of destinations from the same control.
  assert.match(conversationCompositionSource, /const composer = useComposerRuntime/);
  assert.match(workspaceDestinationSource, /const promptDestination = usePromptDestination\(\{[\s\S]*?tabNavigation,/);
  assert.equal(composerRegionSource.match(/destination: conversation\.promptDestination/g)?.length, 1);
  assert.match(consoleComposerSurfaceSource, /renderDocumentSurface=\{\(\) => <HarnessComposer \{\.\.\.conversation\} \/>\}/);
  assert.match(consoleComposerSurfaceSource, /<HarnessComposer \{\.\.\.conversation\} \/>/);
  assert.match(documentComposerHeaderSource, /<PromptDestinationPicker/);
  assert.match(composerSelectorRowSource, /<PromptDestinationPicker/);
});

test('the document composer is feature-owned', () => {
  assert.match(documentComposerSource, /showsPromptDestinationPicker/);
  assert.match(documentComposerSource, /terminalSending \|\| \(!terminalDestination && \(working \|\| busyElsewhere\)\)/);
  assert.match(documentComposerSource, /onSubmitToTerminalTab\(terminalDestination, text\.trim\(\)\)/);
  assert.match(documentComposerSource, /forceExpanded: working/);
});

test('every open document can be chosen independently of the tab on screen', () => {
  // Every open document is offered, because a destination control that omits
  // the documents a person has open is not a destination control.
  assert.match(workspaceDestinationSource, /openDocuments: openPromptDocuments\(state\.workspaceTabs\.tabs, state\.activeThreadId\),/);
  assert.match(destinationHookSource, /documents: openDocuments\.map/);
  const documentSelection = destinationHookSource.split('onSelectDocument: (tabId) => {')[1]?.split('},')[0];
  assert.ok(documentSelection);
  assert.doesNotMatch(documentSelection, /activateWorkspaceTab/);
  assert.match(workspaceDestinationSource, /documents: openPromptDocuments\(state\.workspaceTabs\.tabs, state\.activeThreadId\)/);
  // A tab moved into the split pane is never the active tab, so the rendered
  // set comes from the panes rather than from the tab strip.
  assert.match(workspaceDestinationSource, /const visibleWorkspaceDocuments = visiblePromptDocuments\(centreWorkspaceTabs\);/);
  assert.match(workspaceDestinationSource, /const centreWorkspaceTabs = state\.hasWorkspaceSplit[\s\S]{0,240}\[state\.activeWorkspaceTab\] : \[\];/);
  // A terminal is never a document, so the pane a document follows is the
  // nearest one that can hold a document.
  assert.match(workspaceDestinationSource, /focusedTab: composerFocusCandidate,/);
  // A pick survives while its document remains open in this worktree.
  assert.match(destinationSource, /documents\.find\(\(document\) => document\.id === pinnedTabId\)/);
  assert.match(destinationSource, /documents\.find\(\(document\) => document\.id === focusedTab\?\.id\) \?\? null/);
  // Choosing a conversation releases the document, which may still be visible
  assert.match(destinationHookSource, /if \(opened\) \{?\s*setPinnedDocumentTabId\(null\);/);
  assert.match(destinationHookSource, /onSelectConversation: \(\) => \{?\s*setPinnedDocumentTabId\(null\);/);
});

test('the destination selector stays right-aligned beside the agent selectors', () => {
  const harnessPickerPosition = composerSelectorRowSource.indexOf('<HarnessModelPicker');
  const destinationPickerPosition = composerSelectorRowSource.indexOf('<PromptDestinationPicker');

  assert.match(composerControllerSource, /const pickerDestination = layout === 'docked'/);
  assert.match(composerSelectorRowSource, /className="ml-auto flex min-w-0[^"]*items-center gap-1[^"]*"/);
  assert.ok(harnessPickerPosition < destinationPickerPosition);
  // Attached session context lives in the attachment row, independently of
  // the destination selector, and has its own component coverage.
  assert.doesNotMatch(composerSelectorRowSource, /<ComposerContextChips/);
  assert.match(pickerSource, /bottom-\[calc\(100%\+6px\)\] right-0/);
});

test('a single destination hides the redundant selector', () => {
  assert.match(
    destinationSource,
    /return !!options && \([\s\S]*options\.hasMultipleConversations[\s\S]*options\.documents\.length > 0[\s\S]*\);/,
  );
});

test('the compact menu renders each saved conversation as a harness icon and one truncated title', () => {
  assert.match(pickerSource, /max-w-\[176px\]/);
  assert.match(pickerSource, /w-\[280px\] max-w-\[calc\(100vw-24px\)\]/);
  assert.match(pickerSource, /<HarnessIcon harnessId=\{item\.agentId\} label="" \/>/);
  assert.match(pickerSource, /<span className="min-w-0 flex-1 truncate">\{item\.title\}<\/span>/);
  assert.match(pickerSource, /const newConversationTitle = conversationSelected && activeConversationId === null\s*\? activeConversationTitle\s*: 'New conversation';/);
  assert.doesNotMatch(pickerSource, /conversationDetail/);
  assert.doesNotMatch(pickerSource, /updatedLabel/);
});

test('conversation choices preserve the bounded durable page contract instead of eagerly loading or resorting history', () => {
  assert.match(pickerSource, /listHarnessConversationPage\(threadId, null, CONVERSATION_PAGE_SIZE\)/);
  assert.match(pickerSource, /listHarnessConversationPage\(threadId, cursor, CONVERSATION_PAGE_SIZE\)/);
  assert.match(pickerSource, /mergeAppend\(current, page\.items\)/);
  assert.match(pickerSource, /Load more conversations/);
  assert.doesNotMatch(pickerSource, /\.sort\(/);
});

test('selecting a saved destination awaits the existing durable conversation-opening path before closing the selector', () => {
  assert.match(pickerSource, /if \(await onOpenConversation\(item\)\) onOpenChange\(false\)/);
  assert.match(pickerSource, /onOpeningChange\?\.\(true\)/);
  assert.match(composerControllerSource, /presentation\.conversationOpening/);
  // The parameter is the minimal shape this path actually uses, so Agent
  // sessions can reopen a conversation through the same durable code path
  // without fabricating a list row to satisfy a type.
  assert.match(
    openSavedConversationSource,
    /const openSavedConversation = useCallback\(async \(\s*item: \{ conversationId: string \},\s*\): Promise<boolean>/,
  );
  assert.match(openSavedConversationSource, /const snapshot = await openHarnessConversation\(item\.conversationId\)/);
});

test('changing destination clears a prior tab model when the selected conversation uses its native default', () => {
  const sync = readFileSync(new URL('../ui/features/conversations/composer/hooks/useComposerChatSelectionSync.ts', import.meta.url), 'utf8');
  assert.match(composerTargetSource, /useComposerChatSelectionSync/);
  assert.match(sync, /const conversationChanged = activeConversationId !== previousConversation\.current;/);
  assert.match(sync, /if \(conversationChanged\) \{\s*setPickedHarnessId\(activeHarnessId\);\s*setModelId\(activeModelId\);/);
});

test('a chosen document owns the control, so no conversation row also claims the next message', () => {
  assert.match(pickerSource, /const conversationSelected = selectedDocument === null(?:\s*&&\s*selectedTerminal === null)?;/);
  assert.match(pickerSource, /const selectedTitle = selectedDocument\?\.title (?:\?\? selectedTerminal\?\.title )?\?\? activeConversationTitle;/);
  assert.match(pickerSource, /const selected = conversationSelected && item\.conversationId === activeConversationId;/);
  // Bounded and synchronous, so it is listed before the paged conversations.
  assert.ok(pickerSource.indexOf('>Documents<') < pickerSource.indexOf('>Conversations<'));
});

test('the selected destination has semantic and non-color selection state', () => {
  assert.match(pickerSource, /role="listbox"/);
  assert.match(pickerSource, /aria-selected=\{selected\}/);
  assert.match(pickerSource, /CheckGlyph/);
  assert.match(composerControllerSource, /onDestinationOpeningChange: presentation\.setConversationOpening/);
  assert.match(composerSelectorRowSource, /onOpeningChange=\{onDestinationOpeningChange\}/);
});
