import { useCallback, useEffect, useMemo, useState } from 'react';
import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { subscribeArtifactChanges } from '../../artifacts/runtime/artifact-changes.js';
import { StopConfirmationDialog, useOptionalOrchestration, useRunForParent } from '../../orchestration/public.js';
import { ThreadAssistantMessage, TranscriptViewport, liveTailMessageKey, parseMessageAttachments, surfaceBottomInset, useHarnessThreadView } from '../../conversations/transcript/public.js';
import { IntelligentUiHostContext } from '../../intelligent-ui/public.js';
import { personalOverview } from '../model/personal-overview.js';
import { collectPersonalResults } from '../model/personal-result-collect.js';
import { personalStopCopy } from '../model/personal-stop-copy.js';
import { personalLiveTails } from '../model/personal-live-tail.js';
import { footerMessageId } from '../model/personal-footer.js';
import { forkHistoryText } from '../model/personal-fork.js';
import { projectPersonalContent } from '../model/personal-projection.js';
import { usePersonalFocus } from '../runtime/usePersonalFocus.js';
import { usePersonalStop } from '../runtime/usePersonalStop.js';
import type { LiveTaskChatProps } from './LiveTaskChat.js';
import { PersonalQuestionSource, type PersonalOpenQuestions } from './PersonalQuestionSource.js';
import { PersonalTimeline } from './PersonalTimeline.js';
import type { PersonalRowActions } from './PersonalWorkRowView.js';
import { BotWelcome } from './BotWelcome.js';

const EMPTY_DECISIONS = new Map();

/** The personal surface consumes a projection, never a developer transcript renderer. */
export function PersonalTaskChat(props: LiveTaskChatProps): React.JSX.Element {
  // An archived task cannot take a new message, so the views in it cannot send one.
  const send = props.initialSnapshot?.readOnly === true ? undefined : props.onSendMessage;
  const { conversationId } = props;
  const host = useMemo(() => ({ send, conversationId }), [send, conversationId]);
  return (
    <IntelligentUiHostContext.Provider value={host}>
      <PersonalTaskSurface {...props} />
    </IntelligentUiHostContext.Provider>
  );
}

function PersonalTaskSurface(props: LiveTaskChatProps): React.JSX.Element {
  const readOnly = props.initialSnapshot?.readOnly === true;
  const view = useHarnessThreadView(props);
  const run = useRunForParent(props.conversationId);
  const refreshRuns = useOptionalOrchestration()?.refresh;
  const [questions, setQuestions] = useState<PersonalOpenQuestions | null>(null);
  const refresh = useCallback(() => { void refreshRuns?.(); }, [refreshRuns]);
  const stop = usePersonalStop(refresh);
  const runThreadId = run?.threadId;
  const hasDraftResource = run?.personalResources?.some((item) => item.state === 'draft') ?? false;
  useEffect(() => {
    if (hasDraftResource) refresh();
  }, [props.conversationId, hasDraftResource, refresh]);
  useEffect(() => {
    const offConversation = subscribeArtifactChanges(props.conversationId, refresh);
    const offThread = runThreadId && runThreadId !== props.conversationId
      ? subscribeArtifactChanges(runThreadId, refresh)
      : undefined;
    return () => { offConversation(); offThread?.(); };
  }, [props.conversationId, runThreadId, refresh]);
  const content = useMemo(() => projectPersonalContent(view.items, {
    conversationId: props.conversationId, run, turns: view.turns, hasOlder: view.hasOlder,
    pending: view.decisionsByItemId, settled: view.settledByItemId, questions: questions?.byWorkerId,
  }), [props.conversationId, run, view.turns, view.hasOlder, view.items, view.decisionsByItemId, view.settledByItemId, questions]);
  const focus = usePersonalFocus(run?.threadId, content);
  const { onResultsObserved } = props;
  useEffect(() => { onResultsObserved?.(collectPersonalResults(content)); }, [content, onResultsObserved]);
  const { onOverviewObserved, onWorkerFocused } = props;
  useEffect(() => { onOverviewObserved?.(personalOverview(content)); }, [content, onOverviewObserved]);
  // The sidebar's request wins over a notification's, and either one is consumed once shown.
  const rowFocused = useCallback(() => { focus.done(); onWorkerFocused?.(); }, [focus.done, onWorkerFocused]);
  const tails = personalLiveTails(view.visibleTails, view.items, props.conversationId);
  const actions: PersonalRowActions = {
    conversationId: props.conversationId, readOnly, focusWorkerId: props.focusWorkerId ?? focus.workerId, onFocused: rowFocused, stopCheckingId: stop.checkingId, questions,
    onStop: (row) => { void stop.request(row.presentationId, row.title); },
    onCompose: props.onCompose, onOpenResource: props.onOpenResource,
  };
  const openAttachment = (messageId: string, index: number): void => {
    const item = view.items.find((candidate) => candidate.id === messageId);
    if (item) void view.actions.openAttachment(item, parseMessageAttachments(item.textContent).attachments, index);
  };
  const { onFork } = props;
  const forkFrom = onFork && ((messageId: string, harnessId: string, displayName: string) => {
    onFork({ harnessId, displayName, text: forkHistoryText(content, messageId, view.hasOlder) });
  });
  return (
    <>
      {run && !readOnly && <PersonalQuestionSource key={run.runId} run={run} onChange={setQuestions} />}
      <TranscriptViewport
        scrollRef={view.liveTail.scrollRef} onScroll={view.liveTail.onScroll}
        scrollPaddingBottom={surfaceBottomInset(props.bottomInset ?? 0)} scrollPaddingRight={props.rightInset} resumeState={props.resumeState}
        onStartNewChat={props.onStartNewChat} onCompose={readOnly ? undefined : props.onCompose}
        error={view.error} conversationUnavailable={view.conversationUnavailable} onRetryLoad={view.retryLoad}
        initialLoading={view.initialLoading} hasTranscriptContent={content.length > 0 || tails.length > 0}
        emptyContent={props.personalIdentity ? <BotWelcome identity={props.personalIdentity} /> : undefined}
        isWorking={view.state === 'working' || view.state === 'creating'} workingSince={view.workingSince}
        hasOlder={view.hasOlder} loadingOlder={view.loadingOlder} onLoadOlder={() => { void view.loadOlder(); }}
        pendingItemCount={view.pendingItems.length} hasLiveTailAway={!view.isAtLatest && tails.length > 0}
        onJumpToLatest={view.jumpToLatest} hasIncompleteOutput={false}
        reconnecting={view.actions.reconnecting} decisionError={view.actions.decisionError}
        transcriptContent={<>
          {readOnly && <p role="status" className="type-caption text-muted-foreground">This bot is archived. You can continue it in a new bot.</p>}
          <PersonalTimeline content={content} actions={actions} pending={view.decisionsByItemId ?? EMPTY_DECISIONS}
            onRespond={view.actions.respond} onOpenAttachment={openAttachment} onFork={forkFrom}
            footerId={footerMessageId(content, view.state === 'working' || view.state === 'creating' || tails.length > 0)} />
          {run?.wakesPausedAtMs != null && <p role="status" aria-label="Work updates" className="type-caption text-muted-foreground">
            Work updates are paused. Send a message to continue.
          </p>}
          {stop.failure && <ErrorNotice title={stop.failure} />}
          <StopConfirmationDialog preview={stop.dialog?.preview ?? null} targetTitle={stop.dialog?.title ?? ''}
            checking={stop.dialog?.refreshing === true && stop.confirming} pending={stop.confirming && !stop.dialog?.refreshing}
            error={stop.dialog?.error ?? null} canConfirm needsPreviewRefresh={stop.dialog?.refreshing ?? false}
            copy={stop.dialog ? personalStopCopy(stop.dialog.preview, stop.dialog.title) : undefined}
            onCancel={stop.cancel} onConfirm={() => { void stop.confirm(); }} />
        </>}
        liveTailContent={<>{tails.map((tail) => <ThreadAssistantMessage key={tail.itemId} content={tail.text} streaming messageKey={liveTailMessageKey(tail)} />)}</>}
      />
    </>
  );
}
