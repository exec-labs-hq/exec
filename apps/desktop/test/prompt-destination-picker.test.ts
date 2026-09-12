import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const pickerSource = readFileSync(
  new URL('../ui/console/PromptDestinationPicker.tsx', import.meta.url),
  'utf8',
);
const composerSource = readFileSync(
  new URL('../ui/console/HarnessComposer.tsx', import.meta.url),
  'utf8',
);
const documentComposerSource = readFileSync(
  new URL('../ui/console/editor/MarkdownDocumentComposer.tsx', import.meta.url),
  'utf8',
);
const destinationSource = readFileSync(
  new URL('../ui/console/prompt-destination.ts', import.meta.url),
  'utf8',
);
const mainSource = readFileSync(
  new URL('../ui/console/main.tsx', import.meta.url),
  'utf8',
);

test('the workspace composer names its destination and keeps the selector scoped to a worktree', () => {
  assert.match(pickerSource, /Send to/);
  assert.match(pickerSource, /aria-label=\{`Send to \$\{selectedTitle\}`\}/);
  // Aimed at a Terminal agent the control is absent: a conversation or document
  // destination beside a named terminal agent would contradict it.
  assert.match(composerSource, /const pickerDestination = layout === 'docked' && !terminalAgent && showsPromptDestinationPicker\(destination\)/);
  assert.match(mainSource, /threadId: activeThread\.id,/);
  // Destinations are durable conversations, not open tabs: a worktree's history
  // does not disappear because its tabs were closed or a restart restored one.
  assert.match(mainSource, /hasMultipleConversations: hasMultipleConversationTargets,/);
  assert.match(mainSource, /useMultipleConversationTargets\(\{\s*threadId: activeThread\?\.id \?\? null,\s*refreshToken: conversationsVersion,/);
  assert.doesNotMatch(mainSource, /hasMultipleOpenConversations/);
  assert.doesNotMatch(mainSource, /conversationThreadId=\{homeEntry/);
});

test('the one prompt box offers the same destinations however it is currently aimed', () => {
  // Built once and handed to both composers: two construction sites could
  // offer two different sets of destinations from the same control.
  assert.match(mainSource, /const promptDestination: PromptDestinationOptions \| undefined = activeThread/);
  assert.match(mainSource, /destination=\{promptDestination\}/);
  assert.equal(mainSource.match(/destination=\{promptDestination\}/g)?.length, 2);
  assert.match(documentComposerSource, /<PromptDestinationPicker/);
  assert.match(composerSource, /<PromptDestinationPicker/);
});

test('every open document can be chosen, and the chosen one is on screen', () => {
  // Every open document is offered, because a destination control that omits
  // the documents a person has open is not a destination control.
  assert.match(mainSource, /const openWorkspaceDocuments = openPromptDocuments\(workspaceTabs\.tabs, activeThread\?\.id \?\? null\);/);
  assert.match(mainSource, /documents: openWorkspaceDocuments\.map/);
  // Choosing one reveals it, so no agent rewrites a file out of sight. A
  // document already showing in the split pane is left where it is: activating
  // it would shuffle what the main pane shows.
  assert.match(
    mainSource,
    /if \(!visibleWorkspaceDocuments\.some\(\(document\) => document\.id === tabId\)\) \{\s*activateWorkspaceTab\(tabId\);/,
  );
  // A tab moved into the split pane is never the active tab, so the rendered
  // set comes from the panes rather than from the tab strip.
  assert.match(mainSource, /const visibleWorkspaceDocuments = visiblePromptDocuments\(centreWorkspaceTabs\);/);
  assert.match(mainSource, /const centreWorkspaceTabs = hasWorkspaceSplit[\s\S]{0,220}\[activeWorkspaceTab\](?:\s*:\s*\[\])?;/);
  // A terminal is never a document, so the pane a document follows is the
  // nearest one that can hold a document.
  assert.match(mainSource, /focusedTab: composerFocusCandidate,/);
  // A pick survives exactly as long as the document is still on screen.
  assert.match(destinationSource, /documents\.find\(\(document\) => document\.id === pinnedTabId\)/);
  assert.match(destinationSource, /documents\.find\(\(document\) => document\.id === focusedTab\?\.id\) \?\? null/);
  // Choosing a conversation releases the document, which may still be visible
  assert.match(mainSource, /if \(opened\) \{?\s*setPinnedPromptDocumentId\(null\);/);
  assert.match(mainSource, /onSelectConversation: \(\) => \{?\s*setPinnedPromptDocumentId\(null\);/);
});

test('the destination selector is right-aligned immediately before attached context', () => {
  const harnessPickerPosition = composerSource.indexOf('<HarnessModelPicker');
  const destinationPickerPosition = composerSource.indexOf('<PromptDestinationPicker');
  const contextItemsPosition = composerSource.indexOf('{contextItems.length > 0 && (');

  assert.match(composerSource, /const pickerDestination = layout === 'docked'/);
  assert.match(composerSource, /className="ml-auto flex min-w-0 items-center gap-1"/);
  assert.ok(harnessPickerPosition < destinationPickerPosition);
  assert.ok(destinationPickerPosition < contextItemsPosition);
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
  assert.match(composerSource, /conversationOpening/);
  // The parameter is the minimal shape this path actually uses, so Agent
  // sessions can reopen a conversation through the same durable code path
  // without fabricating a list row to satisfy a type.
  assert.match(
    mainSource,
    /const openSavedConversation = async \(\s*item: \{ conversationId: string \},\s*\): Promise<boolean>/,
  );
  assert.match(mainSource, /const snapshot = await openHarnessConversation\(item\.conversationId\)/);
});

test('changing destination clears a prior tab model when the selected conversation uses its native default', () => {
  assert.match(composerSource, /const conversationChanged = activeConversationId !== previousActiveConversationIdRef\.current;/);
  assert.match(composerSource, /if \(conversationChanged\) \{\s*setPickedHarnessId\(activeHarnessId\);\s*setModelId\(activeModelId\);/);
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
  assert.match(composerSource, /onOpeningChange=\{setConversationOpening\}/);
});
