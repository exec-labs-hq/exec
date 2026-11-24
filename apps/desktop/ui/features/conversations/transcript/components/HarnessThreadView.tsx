import { useMemo } from 'react';

import { IntelligentUiHostContext } from '../../../intelligent-ui/public.js';
import { surfaceBottomInset } from '../model/composer-clearance.js';
import { hasCurrentPersistenceFault } from '../model/current-recovery.js';
import type { HarnessThreadViewProps } from '../model/harness-thread-view.js';
import { useHarnessThreadView } from '../hooks/useHarnessThreadView.js';
import { HarnessThreadLiveTail, HarnessThreadTimeline } from './HarnessThreadTimeline.js';
import { SubagentTaskCards } from './SubagentTaskCards.js';
import { TranscriptViewport } from './TranscriptViewport.js';

export type { HarnessThreadViewProps } from '../model/harness-thread-view.js';

/** Canonical durable transcript surface for every live Harness conversation. */
export function HarnessThreadView(props: HarnessThreadViewProps): React.JSX.Element {
  const view = useHarnessThreadView(props);
  // Interactive views in the transcript act through this surface: they send as the person, and open links.
  const { onSendMessage, workspaceFileLinks, conversationId, initialSnapshot, readOnly } = props;
  const send = readOnly || initialSnapshot?.readOnly === true || view.conversationUnavailable ? undefined : onSendMessage;
  const openUrl = workspaceFileLinks?.openBrowserUrl;
  const host = useMemo(() => ({ send, openUrl, conversationId }), [send, openUrl, conversationId]);
  const { actions, liveTail } = view;
  return (
    <IntelligentUiHostContext.Provider value={host}>
    <TranscriptViewport
      scrollRef={liveTail.scrollRef}
      readOnly={readOnly}
      scrollLabelledBy={props.scrollLabelledBy}
      onScroll={liveTail.onScroll}
      scrollPaddingBottom={surfaceBottomInset(props.bottomInset ?? 0)}
      resumeState={props.resumeState}
      onStartNewChat={props.onStartNewChat}
      onCompose={props.onCompose}
      emptyContent={props.emptyContent}
      error={view.error}
      conversationUnavailable={view.conversationUnavailable}
      onRetryLoad={view.retryLoad}
      onCloseConversation={props.onCloseConversation}
      initialLoading={view.initialLoading}
      hasTranscriptContent={view.timeline.length > 0 || view.visibleTails.length > 0 || view.subagentTasks.length > 0}
      isWorking={view.state === 'creating' || view.state === 'working'}
      workingSince={view.workingSince}
      hasOlder={view.hasOlder}
      loadingOlder={view.loadingOlder}
      onLoadOlder={() => { void view.loadOlder(); }}
      pendingItemCount={view.pendingItems.length}
      hasLiveTailAway={!view.isAtLatest && view.visibleTails.length > 0}
      onJumpToLatest={view.jumpToLatest}
      transcriptContent={(
        <>
          <SubagentTaskCards tasks={view.subagentTasks} harnessId={view.harnessId} />
          <HarnessThreadTimeline
            timeline={view.timeline}
            leadingMarkers={view.leadingMarkers}
            markersAfterEntry={view.markersAfterEntry}
            incompleteTurns={view.incompleteTurns}
            completionSummary={view.completionSummary}
            latestCompletedTurn={view.latestCompletedTurn}
            conversationId={props.conversationId}
            worktreePath={props.worktreePath}
            decisionsByItemId={view.decisionsByItemId}
            settledByItemId={view.settledByItemId}
            onOpenAttachment={readOnly ? undefined : actions.openAttachment}
            onRespond={readOnly ? undefined : actions.respond}
            onOpenOutput={view.openOutputBlock}
            onViewChanges={props.onViewChanges}
            onReviewChanges={props.onReviewChanges}
            workspaceFileLinks={props.workspaceFileLinks}
            bottomInset={props.bottomInset}
            onForkToManaged={props.onForkToManaged}
            onForkToTerminal={props.onForkToTerminal}
          />
        </>
      )}
      liveTailContent={<HarnessThreadLiveTail tails={view.visibleTails} workspaceFileLinks={props.workspaceFileLinks} />}
      hasIncompleteOutput={hasCurrentPersistenceFault(view.persistenceFailure, view.turns, view.incompleteTurns)}
      isTurnLocalFault={view.persistenceFaultScope === 'turn' || (view.persistenceFault && view.state !== 'failed')}
      onRetryPersistence={props.onReconnect ? () => { void actions.reconnect(); } : undefined}
      reconnecting={actions.reconnecting}
      decisionError={actions.decisionError}
    />
    </IntelligentUiHostContext.Provider>
  );
}
