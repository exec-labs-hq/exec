import type { OpenOutputBlock } from '../model/output-open.js';
import type { HarnessLedgerItem } from '../../../../entities/harness/model/ledger.js';
import type { TranscriptAttachment } from '../hooks/useTranscriptActions.js';
import type { WorktreeCompletionSummary } from '../model/completion-summary.js';
import type { PendingHarnessDecision, SettledHarnessDecision } from '../model/harness-decisions.js';
import type { WorkspaceFileLinkPort } from '../model/thread-primitives.js';
import {
  transcriptEntryKey,
  type HarnessTranscriptEntry,
} from '../model/harness-transcript/public.js';
import { liveTailMessageKey, type TurnDeltaTail } from '../model/stream.js';
import type { TaskMarker } from '../model/task-markers.js';
import type { TerminalPromptAgent } from '../../../terminal/public.js';
import { TaskDelimiter } from './TaskDelimiter.js';
import { ThreadAssistantMessage } from './ThreadAssistantMessage.js';
import { ThreadReasoning } from './ThreadReasoning.js';
import { TranscriptItem } from './TranscriptItem.js';
import { TranscriptTurn } from './TranscriptTurn.js';

interface HarnessThreadTimelineProps {
  timeline: readonly HarnessTranscriptEntry[];
  leadingMarkers: readonly TaskMarker[];
  markersAfterEntry: ReadonlyMap<string, readonly TaskMarker[]>;
  incompleteTurns: ReadonlySet<string>;
  completionSummary: WorktreeCompletionSummary | null;
  latestCompletedTurn: string | null;
  conversationId: string;
  worktreePath: string | null | undefined;
  decisionsByItemId: ReadonlyMap<string, PendingHarnessDecision>;
  settledByItemId: ReadonlyMap<string, SettledHarnessDecision>;
  onOpenAttachment?: (item: HarnessLedgerItem, attachments: readonly TranscriptAttachment[], attachmentIndex: number) => Promise<void>;
  onRespond?: (nativeRequestId: string, response: Record<string, unknown>) => Promise<void>;
  onOpenOutput?: OpenOutputBlock;
  onViewChanges?: () => void;
  onReviewChanges?: () => void;
  workspaceFileLinks?: WorkspaceFileLinkPort;
  bottomInset?: number;
  onForkToManaged?: (harnessId: string, displayName: string) => void;
  onForkToTerminal?: (agent: TerminalPromptAgent) => void;
}

export function HarnessThreadTimeline({
  timeline,
  leadingMarkers,
  markersAfterEntry,
  incompleteTurns,
  completionSummary,
  latestCompletedTurn,
  conversationId,
  worktreePath,
  decisionsByItemId,
  settledByItemId,
  onOpenAttachment,
  onRespond,
  onOpenOutput,
  onViewChanges,
  onReviewChanges,
  workspaceFileLinks,
  bottomInset,
  onForkToManaged,
  onForkToTerminal,
}: HarnessThreadTimelineProps): React.JSX.Element {
  return (
    <>
      {leadingMarkers.map((marker) => <TaskDelimiter key={`task:${marker.execTaskId}`} marker={marker} />)}
      {timeline.map((entry) => {
        const entryKey = transcriptEntryKey(entry);
        if (entry.kind === 'standalone') {
          const rendered = (
            <TranscriptItem
              key={entry.item.id}
              item={entry.item}
              decision={decisionsByItemId.get(entry.item.id)}
              settled={settledByItemId.get(entry.item.id)}
              onOpenAttachment={onOpenAttachment}
              onRespond={onRespond}
              workspaceFileLinks={workspaceFileLinks}
              isLastAssistantItem={true}
              turnSettled={true}
              bottomInset={bottomInset}
              onForkToManaged={onForkToManaged}
              onForkToTerminal={onForkToTerminal}
              {...(onOpenOutput ? { onOpenOutput } : {})}
            />
          );
          const trailing = markersAfterEntry.get(entryKey);
          if (!trailing?.length) return rendered;
          return (
            <div key={`entry:${entryKey}`} className="flex w-full min-w-0 flex-col gap-3">
              {rendered}
              {trailing.map((marker) => <TaskDelimiter key={`task:${marker.execTaskId}`} marker={marker} />)}
            </div>
          );
        }
        return (
          <TranscriptTurn
            key={entry.id}
            turn={entry}
            trailingMarkers={markersAfterEntry.get(entryKey)}
            incompleteTurns={incompleteTurns}
            completionSummary={completionSummary}
            latestCompletedTurn={latestCompletedTurn}
            conversationId={conversationId}
            worktreePath={worktreePath}
            decisionsByItemId={decisionsByItemId}
            settledByItemId={settledByItemId}
            onOpenAttachment={onOpenAttachment}
            onRespond={onRespond}
            workspaceFileLinks={workspaceFileLinks}
            bottomInset={bottomInset}
            onForkToManaged={onForkToManaged}
            onForkToTerminal={onForkToTerminal}
            {...(onOpenOutput ? { onOpenOutput } : {})}
            onViewChanges={onViewChanges}
            onReviewChanges={onReviewChanges}
          />
        );
      })}
    </>
  );
}

export function HarnessThreadLiveTail({
  tails,
  workspaceFileLinks,
}: {
  tails: readonly TurnDeltaTail[];
  workspaceFileLinks?: WorkspaceFileLinkPort;
}): React.JSX.Element | null {
  // Reader position controls following, never the lifetime of streaming Markdown.
  if (tails.length === 0) return null;
  return (
    <>
      {tails.map((tail) => (
        <div key={`${tail.reasoning ? 'reasoning' : 'message'}:${tail.itemId}`} className="mx-auto flex w-full min-w-0 flex-col gap-1.5">
          {tail.reasoning
            ? <ThreadReasoning text={tail.text} streaming />
            : <ThreadAssistantMessage content={tail.text} streaming messageKey={liveTailMessageKey(tail)} workspaceFileLinks={workspaceFileLinks} />}
        </div>
      ))}
    </>
  );
}
