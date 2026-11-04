import { useCallback, useEffect, useMemo, useState } from 'react';
import { StopConfirmationDialog, useOptionalOrchestration, useRunForParent } from '../../orchestration/public.js';
import { ThreadAssistantMessage, TranscriptViewport, parseMessageAttachments, useHarnessThreadView, useOutputCopy } from '../../conversations/transcript/public.js';
import { collectPersonalResults } from '../model/personal-result-collect.js';
import { personalStopCopy } from '../model/personal-stop-copy.js';
import { personalLiveTails } from '../model/personal-live-tail.js';
import { projectPersonalContent, serializePersonalContent } from '../model/personal-projection.js';
import { usePersonalFocus } from '../runtime/usePersonalFocus.js';
import { usePersonalStop } from '../runtime/usePersonalStop.js';
import type { LiveTaskChatProps } from './LiveTaskChat.js';
import { PersonalQuestionSource, type PersonalOpenQuestions } from './PersonalQuestionSource.js';
import { PersonalTimeline } from './PersonalTimeline.js';
import type { PersonalRowActions } from './PersonalWorkRowView.js';

const EMPTY_DECISIONS = new Map();

/** The personal surface consumes a projection, never a developer transcript renderer. */
export function PersonalTaskChat(props: LiveTaskChatProps): React.JSX.Element {
  const view = useHarnessThreadView(props);
  const run = useRunForParent(props.conversationId);
  const refreshRuns = useOptionalOrchestration()?.refresh;
  const [questions, setQuestions] = useState<PersonalOpenQuestions | null>(null);
  const refresh = useCallback(() => { void refreshRuns?.(); }, [refreshRuns]);
  const stop = usePersonalStop(refresh);
  const content = useMemo(() => projectPersonalContent(view.items, {
    conversationId: props.conversationId, run, hasOlder: view.hasOlder, pending: view.decisionsByItemId,
    settled: view.settledByItemId, questions: questions?.byWorkerId,
  }), [props.conversationId, run, view.hasOlder, view.items, view.decisionsByItemId, view.settledByItemId, questions]);
  const focus = usePersonalFocus(run?.threadId, content);
  const { onResultsObserved } = props;
  useEffect(() => { onResultsObserved?.(collectPersonalResults(content)); }, [content, onResultsObserved]);
  const sources = useMemo(() => [{ body: serializePersonalContent(content), artifactId: null }], [content]);
  const clipboard = useOutputCopy(sources);
  const tails = personalLiveTails(view.visibleTails, view.items, props.conversationId);
  const actions: PersonalRowActions = {
    conversationId: props.conversationId, focusWorkerId: focus.workerId, onFocused: focus.done, stopCheckingId: stop.checkingId, questions,
    onStop: (row) => { void stop.request(row.presentationId, row.title); },
    onCompose: props.onCompose, onOpenResource: props.onOpenResource,
  };
  const openAttachment = (messageId: string, index: number): void => {
    const item = view.items.find((candidate) => candidate.id === messageId);
    if (item) void view.actions.openAttachment(item, parseMessageAttachments(item.textContent).attachments, index);
  };
  return (
    <>
      {run && <PersonalQuestionSource key={run.runId} run={run} onChange={setQuestions} />}
      <TranscriptViewport
        scrollRef={view.liveTail.scrollRef} onScroll={view.liveTail.onScroll}
        scrollPaddingBottom={props.bottomInset} resumeState={props.resumeState}
        onStartNewChat={props.onStartNewChat} onCompose={props.onCompose}
        error={view.error} conversationUnavailable={view.conversationUnavailable} onRetryLoad={view.retryLoad}
        initialLoading={view.initialLoading} hasTranscriptContent={content.length > 0 || tails.length > 0}
        isWorking={view.state === 'working' || view.state === 'creating'} workingSince={view.workingSince}
        hasOlder={view.hasOlder} loadingOlder={view.loadingOlder} onLoadOlder={() => { void view.loadOlder(); }}
        pendingItemCount={view.pendingItems.length} hasLiveTailAway={!view.isAtLatest && tails.length > 0}
        onJumpToLatest={view.jumpToLatest} hasIncompleteOutput={false}
        reconnecting={view.actions.reconnecting} decisionError={view.actions.decisionError}
        transcriptContent={<>
          <PersonalTimeline content={content} actions={actions} pending={view.decisionsByItemId ?? EMPTY_DECISIONS}
            onRespond={view.actions.respond} onOpenAttachment={openAttachment} />
          {run?.wakesPausedAtMs != null && <p role="status" aria-label="Work updates" className="type-caption text-muted-foreground">
            Work updates are paused. Send a message to continue.
          </p>}
          {stop.failure && <p role="alert" className="type-caption text-destructive">{stop.failure}</p>}
          {content.length > 0 && <button type="button" aria-label="Copy conversation"
            className="self-end rounded-sm px-2 py-1 type-caption text-muted-foreground interactive-surface focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => { void clipboard.copy(); }}>{clipboard.state === 'copied' ? 'Copied' : 'Copy'}</button>}
          {clipboard.error && <p role="alert" className="type-caption text-destructive">{clipboard.error}</p>}
          <StopConfirmationDialog preview={stop.dialog?.preview ?? null} targetTitle={stop.dialog?.title ?? ''}
            checking={stop.dialog?.refreshing === true && stop.confirming} pending={stop.confirming && !stop.dialog?.refreshing}
            error={stop.dialog?.error ?? null} canConfirm needsPreviewRefresh={stop.dialog?.refreshing ?? false}
            copy={stop.dialog ? personalStopCopy(stop.dialog.preview, stop.dialog.title) : undefined}
            onCancel={stop.cancel} onConfirm={() => { void stop.confirm(); }} />
        </>}
        liveTailContent={<>{tails.map((tail) => <ThreadAssistantMessage key={tail.itemId} content={tail.text} streaming />)}</>}
      />
    </>
  );
}
