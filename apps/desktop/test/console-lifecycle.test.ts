import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const conversationCoreSource = readFileSync(new URL('../ui/app/console/composition/runtime/useConsoleConversationCore.ts', import.meta.url), 'utf8');
const lifecycleSource = readFileSync(new URL('../ui/app/console/composition/runtime/useConsoleConversationLifecycle.ts', import.meta.url), 'utf8');
const shellSource = readFileSync(new URL('../ui/app/console/composition/runtime/useConsoleShellRuntime.ts', import.meta.url), 'utf8');
const shellRegionSource = readFileSync(new URL('../ui/app/console/composition/ConsoleShellRegion.tsx', import.meta.url), 'utf8');
const quitConfirmationSource = readFileSync(
  new URL('../ui/app/console/shell/useQuitConfirmation.ts', import.meta.url),
  'utf8',
);
const quitConfirmationDialogSource = readFileSync(
  new URL('../ui/app/console/shell/QuitConfirmation.tsx', import.meta.url),
  'utf8',
);
const managedConversationResumeSource = readFileSync(
  new URL('../ui/features/conversations/runtime/useManagedConversationResume.ts', import.meta.url),
  'utf8',
);
const conversationsPublicPortSource = readFileSync(
  new URL('../ui/features/conversations/public.ts', import.meta.url),
  'utf8',
);
const managedConversationWarmupSource = readFileSync(
  new URL('../ui/features/conversations/runtime/useManagedConversationWarmup.ts', import.meta.url),
  'utf8',
);
const threadConversationRestoreSource = readFileSync(
  new URL('../ui/features/conversations/runtime/useThreadConversationRestore.ts', import.meta.url),
  'utf8',
);
const activeChatThreadBindingSource = readFileSync(
  new URL('../ui/features/conversations/runtime/useActiveChatThreadBinding.ts', import.meta.url),
  'utf8',
);
const openSavedConversationSource = readFileSync(
  new URL('../ui/features/conversations/workspace/useOpenSavedConversation.ts', import.meta.url),
  'utf8',
);
const voiceConversationBindingSource = readFileSync(
  new URL('../ui/features/voice/runtime/useVoiceConversationBinding.ts', import.meta.url),
  'utf8',
);
const voiceTranscriptDeliverySource = readFileSync(
  new URL('../ui/features/voice/runtime/useVoiceTranscriptDelivery.ts', import.meta.url),
  'utf8',
);
const voicePublicPortSource = readFileSync(
  new URL('../ui/features/voice/public.ts', import.meta.url),
  'utf8',
);

test('saved-conversation resume remains single-flight and releases only its own pending entry', () => {
  const resume = managedConversationResumeSource;

  assert.match(conversationCoreSource, /useManagedConversationResume/);
  assert.match(conversationCoreSource, /const \{ resumeManagedConversation \} = useManagedConversationResume\(\{[\s\S]*?harnessReadyByConversation: root\.harnessReadyByConversation,[\s\S]*?pendingHarnessResumeByConversation: root\.pendingHarnessResumeByConversation,[\s\S]*?setConversationResumeStates: root\.setConversationResumeStates,[\s\S]*?\}\)/);
  assert.match(conversationsPublicPortSource, /useManagedConversationResume.*runtime\/useManagedConversationResume/);
  assert.match(resume, /from '\.\.\/\.\.\/\.\.\/platform\/tauri\/harness\/sessions\.js'/);
  assert.doesNotMatch(resume, /shared\/ipc/);
  assert.match(resume, /const pending = pendingHarnessResumeByConversation\.current\[conversationId\];[\s\S]*?if \(pending\) return pending;/);
  assert.match(resume, /resumeHarnessSession\(conversationId\)/);
  assert.match(resume, /harnessReadyByConversation\.current\[conversationId\] = ready/);
  assert.match(resume, /\.catch\(\(error: unknown\) => \{[\s\S]*?delete harnessReadyByConversation\.current\[conversationId\];[\s\S]*?\[conversationId\]: 'failed'/);
  assert.match(resume, /if \(pendingHarnessResumeByConversation\.current\[conversationId\] === resume\) \{[\s\S]*?delete pendingHarnessResumeByConversation\.current\[conversationId\];/);
  assert.match(resume, /pendingHarnessResumeByConversation\.current\[conversationId\] = resume;/);
});

test('saved-conversation warm-up waits for paint and idle, then is cancelled with the Console root', () => {
  const warm = managedConversationWarmupSource;

  assert.match(conversationCoreSource, /useManagedConversationWarmup/);
  assert.match(conversationCoreSource, /const \{ warmManagedConversationWhenIdle \} = useManagedConversationWarmup\(\{[\s\S]*?cancelPendingManagedWarm: root\.cancelPendingManagedWarm,[\s\S]*?harnessReadyByConversation: root\.harnessReadyByConversation,[\s\S]*?pendingManagedWarmConversationId: root\.pendingManagedWarmConversationId,[\s\S]*?resumeManagedConversation,[\s\S]*?resumedConversationIds: root\.resumedConversationIds,[\s\S]*?\}\)/);
  assert.match(conversationsPublicPortSource, /useManagedConversationWarmup.*runtime\/useManagedConversationWarmup/);
  assert.doesNotMatch(warm, /shared\/ipc/);
  assert.match(warm, /pendingManagedWarmConversationId\.current = conversationId/);
  assert.match(warm, /if \(cancelPendingManagedWarm\.current\) return;/);
  assert.match(warm, /afterNextPaint\(\(\) => \{/);
  assert.match(warm, /requestIdleCallback\(warm, \{ timeout: 1_000 \}\)/);
  assert.match(warm, /window\.setTimeout\(warm, 250\)/);
  assert.match(warm, /resumedConversationIds\.current\.add\(candidate\);[\s\S]*?resumeManagedConversation\(candidate\)/);
  assert.match(warm, /useEffect\(\(\) => \(\) => \{[\s\S]*?cancelPendingManagedWarm\.current\?\.\(\);[\s\S]*?pendingManagedWarmConversationId\.current = null;/);
});

test('active thread restore paints its durable snapshot before warm-up', () => {
  const restore = threadConversationRestoreSource;

  assert.match(lifecycleSource, /useThreadConversationRestore/);
  assert.match(lifecycleSource, /useThreadConversationRestore\(\{[\s\S]*?activeThread: workspace\.activeThread,[\s\S]*?setRepositoryFlowError: shell\.setRepositoryFlowError,[\s\S]*?setRestoredConversationSnapshots: root\.setRestoredConversationSnapshots,[\s\S]*?setWorkspaceTabs: workspace\.setWorkspaceTabs,[\s\S]*?warmManagedConversationWhenIdle: conversation\.warmManagedConversationWhenIdle,[\s\S]*?\}\)/);
  assert.match(conversationsPublicPortSource, /useThreadConversationRestore.*runtime\/useThreadConversationRestore/);
  assert.match(restore, /from '\.\.\/\.\.\/\.\.\/platform\/tauri\/harness\/conversations\.js'/);
  assert.doesNotMatch(restore, /shared\/ipc/);
  assert.match(restore, /if \(!activeThread\) return;[\s\S]*?let cancelled = false;/);
  assert.match(restore, /restoreHarnessConversation\(activeThread\.id\)\.then\(\(snapshot\) => \{[\s\S]*?if \(cancelled \|\| !snapshot\) return;/);
  const restoreAction = restore.slice(restore.indexOf('void restoreHarnessConversation'));
  const snapshotAt = restoreAction.indexOf('setRestoredConversationSnapshots');
  const tabAt = restoreAction.indexOf('openStoredChatTab');
  const warmAt = restoreAction.indexOf('warmManagedConversationWhenIdle(conversation.id)');
  assert.ok(snapshotAt >= 0 && snapshotAt < tabAt && tabAt < warmAt, 'snapshot must paint before tab insertion and warm-up');
  assert.match(restore, /openStoredChatTab\(current, conversation, \{ activate: !current\.activeId \}\)/);
  assert.match(restore, /catch\(\(\) => setRepositoryFlowError\('Conversation history could not be loaded\. Try again\.'\)\)/);
  assert.match(restore, /return \(\) => \{ cancelled = true; \};/);
});

test('active chats bind only to their current worktree', () => {
  const binding = activeChatThreadBindingSource;

  assert.match(lifecycleSource, /useActiveChatThreadBinding/);
  assert.match(lifecycleSource, /useActiveChatThreadBinding\(\{[\s\S]*?activeThread: workspace\.activeThread,[\s\S]*?activeWorkspaceTab: workspace\.activeWorkspaceTab,[\s\S]*?setWorkspaceTabs: workspace\.setWorkspaceTabs,[\s\S]*?\}\)/);
  assert.match(conversationsPublicPortSource, /useActiveChatThreadBinding.*runtime\/useActiveChatThreadBinding/);
  assert.match(binding, /entities\/workspace-tab\/model\/chat-tabs/);
  assert.doesNotMatch(binding, /shared\/ipc/);
  assert.match(binding, /if \(!activeThread \|\| activeWorkspaceTab\?\.kind !== 'chat'\) return;/);
  assert.match(binding, /if \(activeWorkspaceTab\.threadId === null\) \{[\s\S]*?bindChatThread\(current, activeWorkspaceTab\.id, activeThread\.id\)/);
  assert.match(binding, /if \(activeWorkspaceTab\.threadId === activeThread\.id\) return;/);
  assert.match(binding, /\[\.\.\.current\.tabs\]\.reverse\(\)\.find\([\s\S]*?tab\.kind === 'chat' && tab\.threadId === activeThread\.id/);
  assert.match(binding, /return existing \? activateTab\(current, existing\.id\) : \{ \.\.\.current, activeId: '' \};/);
});

test('saved conversations paint before warming and report failures in their original worktree', () => {
  const openSaved = openSavedConversationSource;

  assert.match(conversationCoreSource, /useOpenSavedConversation/);
  assert.match(conversationCoreSource, /const \{ openSavedConversation \} = useOpenSavedConversation\(\{[\s\S]*?activeThread: workspace\.activeThread,[\s\S]*?activeThreadIdRef: workspace\.activeThreadIdRef,[\s\S]*?setRepositoryFlowError: shell\.setRepositoryFlowError,[\s\S]*?setRestoredConversationSnapshots: root\.setRestoredConversationSnapshots,[\s\S]*?setRouteDirect: root\.setRouteDirect,[\s\S]*?setWorkspaceTabs: workspace\.setWorkspaceTabs,[\s\S]*?warmManagedConversationWhenIdle,[\s\S]*?\}\)/);
  assert.match(conversationsPublicPortSource, /useOpenSavedConversation.*workspace\/useOpenSavedConversation/);
  assert.match(openSaved, /from '\.\.\/\.\.\/\.\.\/platform\/tauri\/harness\/conversations\.js'/);
  assert.doesNotMatch(openSaved, /shared\/ipc/);
  assert.match(openSaved, /if \(!activeThread\) return false;[\s\S]*?const threadId = activeThread\.id;/);
  assert.match(openSaved, /const snapshot = await openHarnessConversation\(item\.conversationId\)/);
  const openAction = openSaved.slice(openSaved.indexOf('const openSavedConversation'));
  const snapshotAt = openAction.indexOf('setRestoredConversationSnapshots');
  const tabAt = openAction.indexOf('openStoredChatTab');
  const warmAt = openAction.indexOf('warmManagedConversationWhenIdle(snapshot.binding.id)');
  assert.ok(snapshotAt >= 0 && snapshotAt < tabAt && tabAt < warmAt, 'snapshot must be stored before tab opening and warm-up');
  assert.match(openSaved, /id: snapshot\.binding\.id,[\s\S]*?threadId: snapshot\.binding\.threadId,[\s\S]*?title: snapshot\.binding\.title,[\s\S]*?harnessId: snapshot\.binding\.harnessId,[\s\S]*?selectedModelId: snapshot\.binding\.selectedModelId,/);
  assert.match(openSaved, /if \(threadId === activeThreadIdRef\.current\) \{[\s\S]*?setRepositoryFlowError\('Conversation history could not be loaded\. Try again\.'\)/);
  assert.match(openSaved, /return false;/);
});

test('Voice claims only the active chat after releasing its prior claim', () => {
  const binding = voiceConversationBindingSource;

  assert.match(voicePublicPortSource, /useVoiceConversationBinding.*runtime\/useVoiceConversationBinding/);
  assert.match(binding, /export function useVoiceConversationBinding\(\{/);
  assert.match(binding, /platform\/tauri\/voice/);
  assert.doesNotMatch(binding, /shared\/ipc/);
  assert.match(binding, /if \(composerOwnerTab\?\.kind !== 'chat'\) return;/);
  assert.match(binding, /maySynchronizeConversation\(coreState, Boolean\(sessionId\), Boolean\(activeThread\)\)/);
  const releaseAt = binding.indexOf('await releaseVoiceInput()');
  const validAt = binding.indexOf('composerOwnerTab.threadId !== null');
  const bindAt = binding.indexOf('await bindVoiceConversation(composerOwnerTab.sessionId)');
  assert.ok(releaseAt >= 0 && releaseAt < validAt && validAt < bindAt, 'Voice must release, validate, then bind');
  assert.match(binding, /const health = await refresh\(\);[\s\S]*?conversationFailureDisposition\(health\) === 'scoped_retry'/);
  assert.match(binding, /return \(\) => \{ cancelled = true; \};/);
});

test('Voice transcript delivery is once-only, keeps its active chat, and cleans up a late listener', () => {
  const delivery = voiceTranscriptDeliverySource;

  assert.match(voicePublicPortSource, /useVoiceTranscriptDelivery.*runtime\/useVoiceTranscriptDelivery/);
  assert.match(delivery, /export function useVoiceTranscriptDelivery<Ready>\(\{/);
  assert.match(delivery, /from '\.\.\/\.\.\/\.\.\/platform\/tauri\/events\.js'/);
  assert.doesNotMatch(delivery, /shared\/ipc/);
  assert.match(delivery, /if \(!text\.trim\(\)\) return;[\s\S]*?if \(composerOwnerTab\?\.kind !== 'chat'\) return;[\s\S]*?if \(!composerOwnerTab\.harnessId\) return;/);
  assert.match(delivery, /if \(delivered\.has\(messageId\)\) return;[\s\S]*?delivered\.add\(messageId\);[\s\S]*?if \(delivered\.size > 256\)/);
  const submission = delivery.slice(delivery.indexOf('const submitVoiceHarnessText'));
  const ensureAt = submission.indexOf('await ensureHarnessSession(request)');
  const submitAt = submission.indexOf('await submitHarnessText(text, [], text, ready)');
  assert.ok(ensureAt >= 0 && ensureAt < submitAt, 'Voice must prepare the named chat before sending its text');
  assert.match(delivery, /conversationId: composerOwnerTab\.sessionId,[\s\S]*?harnessId: composerOwnerTab\.harnessId,[\s\S]*?modelId: composerOwnerTab\.selectedModelId/);
  assert.match(delivery, /setComposerSendFailure\(\(current\) => \({[\s\S]*?id: \(current\?\.id \?\? 0\) \+ 1,[\s\S]*?message: errorMessage\(reason, SEND_FAILURE_FALLBACK\),[\s\S]*?text,/);
  assert.match(delivery, /void on\('voice:transcript', \(payload\) => transcriptHandlerRef\.current\(payload\)\)\.then\(\(stop\) => \{[\s\S]*?if \(disposed\) stop\(\);[\s\S]*?else unlisten = stop;/);
  assert.match(delivery, /return \(\) => \{[\s\S]*?disposed = true;[\s\S]*?unlisten\?\.\(\);/);
});

test('a native close always asks for confirmation and cancel acknowledges the native request', () => {
  assert.match(shellSource, /useQuitConfirmation\(\)/);
  assert.match(shellRegionSource, /<QuitConfirmation[\s\S]*?isOpen=\{shell\.isQuitConfirmOpen\}[\s\S]*?onOpenChange=\{shell\.handleQuitConfirmationOpenChange\}[\s\S]*?onQuit=\{shell\.confirmQuit\}/);
  assert.match(quitConfirmationDialogSource, /<AlertDialog[\s\S]*?isOpen=\{isOpen\}[\s\S]*?onOpenChange=\{onOpenChange\}[\s\S]*?onAction=\{onQuit\}/);
  assert.match(quitConfirmationSource, /useCoreEvent\('window:close-requested', \(\) => setIsQuitConfirmOpen\(true\)\)/);
  assert.match(quitConfirmationSource, /useCoreEvent\('window:close-cancelled', \(\) => setIsQuitConfirmOpen\(false\)\)/);
  assert.match(quitConfirmationSource, /const cancelQuitConfirmation = useCallback\(\(\): void => \{[\s\S]*?setIsQuitConfirmOpen\(false\);[\s\S]*?cancelConsoleClose\(\)/);
  assert.match(quitConfirmationSource, /const confirmQuit = useCallback\(\(\): Promise<void> => \{[\s\S]*?setIsQuitConfirmOpen\(false\);[\s\S]*?quitExec\(\)/);
});
