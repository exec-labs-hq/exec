import { useEffect, useState, type JSX } from 'react';

import type { HarnessContentBlock } from '../../../../entities/harness/model/content.js';
import type { HarnessLedgerItem } from '../../../../entities/harness/model/ledger.js';
import type { PendingHarnessDecision, SettledHarnessDecision } from '../model/harness-decisions.js';
import type { WorkspaceFileLinkPort } from '../model/thread-primitives.js';
import {
  formatTurnOutcome,
  turnOutcome,
  type HarnessTranscriptTurn,
} from '../model/harness-transcript/public.js';
import { LoadingIndicator } from '../../../../components/LoadingIndicator.js';
import type { TerminalPromptAgent } from '../../../terminal/public.js';
import type { TranscriptAttachment } from '../hooks/useTranscriptActions.js';
import type { WorktreeCompletionSummary } from '../model/completion-summary.js';
import type { TaskMarker } from '../model/task-markers.js';
import { toolChipText } from '../model/tool-presentation.js';
import { TaskDelimiter } from './TaskDelimiter.js';
import { TaskCompletionSummary } from './TaskCompletionSummary.js';
import { TranscriptItem } from './TranscriptItem.js';
import { ToolCallRow } from './ToolCallRow.js';

const FINALIZING_WATCHDOG_MS = 4000;

interface TranscriptTurnProps {
  turn: HarnessTranscriptTurn;
  trailingMarkers?: readonly TaskMarker[];
  incompleteTurns: ReadonlySet<string>;
  completionSummary: WorktreeCompletionSummary | null;
  latestCompletedTurn: string | null;
  conversationId: string;
  worktreePath: string | null | undefined;
  decisionsByItemId: ReadonlyMap<string, PendingHarnessDecision>;
  settledByItemId: ReadonlyMap<string, SettledHarnessDecision>;
  onOpenAttachment: (
    item: HarnessLedgerItem,
    attachments: readonly TranscriptAttachment[],
    attachmentIndex: number,
  ) => Promise<void>;
  onRespond: (nativeRequestId: string, response: Record<string, unknown>) => Promise<void>;
  onOpenOutput?: (block: HarnessContentBlock, title: string) => void;
  onViewChanges?: () => void;
  onReviewChanges?: () => void;
  workspaceFileLinks?: WorkspaceFileLinkPort;
  bottomInset?: number;
  onForkToManaged?: (harnessId: string, displayName: string) => void;
  onForkToTerminal?: (agent: TerminalPromptAgent) => void;
}

/** Renders one projected conversation turn without owning transcript state or lifecycle. */
export function TranscriptTurn({
  turn,
  trailingMarkers,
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
}: TranscriptTurnProps): JSX.Element {
  const [finalizingTimedOut, setFinalizingTimedOut] = useState(false);
  const lifecycle = turn.projection?.lifecycleState;

  useEffect(() => {
    if (lifecycle !== 'finalizing') {
      setFinalizingTimedOut(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setFinalizingTimedOut(true);
    }, FINALIZING_WATCHDOG_MS);
    return () => window.clearTimeout(timer);
  }, [lifecycle]);

  const isSaving = lifecycle === 'finalizing' && !finalizingTimedOut;
  const materializedOutcome = turn.projection
    ? formatTurnOutcome(turn.projection.terminalState, turn.projection.outputDisposition)
    : null;
  const legacyOutcome = !materializedOutcome && turn.status && turn.status !== 'working'
    ? turnOutcome(turn.status, incompleteTurns.has(turn.id))
    : null;
  const summaryForTurn = completionSummary?.conversationId === conversationId &&
    completionSummary.turnId === turn.id &&
    completionSummary.worktreePath === worktreePath
    ? completionSummary.summary
    : null;
  // Do not hide integrity-sensitive terminal states such as a partial or
  // missing saved response behind a Git summary.
  const showsChangeSummary = turn.id === latestCompletedTurn &&
    materializedOutcome?.primary === 'Task completed' &&
    summaryForTurn !== null && summaryForTurn.filesChanged > 0;

  const isTurnSettled = Boolean(
    turn.projection?.terminalState ||
    (turn.status && turn.status !== 'working' && !incompleteTurns.has(turn.id))
  );

  let lastAssistantItemId: string | null = null;
  for (let i = turn.rows.length - 1; i >= 0; i--) {
    const row = turn.rows[i];
    if (row && row.kind === 'item' && row.item.kind === 'assistant_message') {
      lastAssistantItemId = row.item.id;
      break;
    }
  }

  const renderItem = (item: HarnessLedgerItem): JSX.Element => {
    const turnDurationSeconds = turn.userItem?.createdAt
      ? Math.max(0, Math.round(((turn.projection?.completedAt ?? turn.projection?.settledAt ?? item.createdAt) - turn.userItem.createdAt) / 1000))
      : null;
    return (
      <TranscriptItem
        key={item.id}
        item={item}
        decision={decisionsByItemId.get(item.id)}
        settled={settledByItemId.get(item.id)}
        turnDurationSeconds={turnDurationSeconds}
        isLastAssistantItem={item.id === lastAssistantItemId}
        turnSettled={isTurnSettled}
        bottomInset={bottomInset}
        onOpenAttachment={onOpenAttachment}
        onRespond={onRespond}
        workspaceFileLinks={workspaceFileLinks}
        onForkToManaged={onForkToManaged}
        onForkToTerminal={onForkToTerminal}
        {...(onOpenOutput ? { onOpenOutput } : {})}
      />
    );
  };
  const content = (
    <section className="flex w-full min-w-0 flex-col gap-2" aria-label="Coding task">
      {turn.userItem && renderItem(turn.userItem)}
      {turn.rows.map((row) => row.kind === 'item' ? renderItem(row.item) : (
        <div key={`activity:${row.items[0]?.id ?? turn.id}`} className="flex w-full min-w-0 flex-col gap-1">
          {row.activities.map((activity, index) => {
            // Activities and their items are built in step, so the payload for
            // one call is the item at the same index.
            const source = row.items[index] ?? row.items[0];
            const blocks = source?.contentBlocks ?? [];
            return (
              <ToolCallRow
                key={activity.id}
                label={activity.label}
                chip={toolChipText(activity.detail, blocks)}
                status={activity.status}
                blocks={blocks}
                {...(onOpenOutput ? { onOpenOutput } : {})}
              />
            );
          })}
        </div>
      ))}
      {isSaving && (
        <LoadingIndicator
          label="Saving the latest response"
          className="type-hint normal-case tracking-normal text-muted-foreground"
        />
      )}
      {materializedOutcome && !isSaving && (
        showsChangeSummary ? (
          <TaskCompletionSummary summary={summaryForTurn} onViewChanges={onViewChanges} onReviewChanges={onReviewChanges} />
        ) : (
          <div className={`type-hint normal-case tracking-normal ${materializedOutcome.tone === 'danger' ? 'text-danger' : 'text-muted-foreground'}`}>
            <p>{materializedOutcome.primary}</p>
            {materializedOutcome.secondary && <p>{materializedOutcome.secondary}</p>}
          </div>
        )
      )}
      {legacyOutcome && !isSaving && (
        <p className={`type-hint normal-case tracking-normal ${turn.status === 'completed' ? 'text-muted-foreground' : 'text-danger'}`}>
          {legacyOutcome}
        </p>
      )}
    </section>
  );
  if (!trailingMarkers?.length) return content;
  return (
    <div className="flex w-full min-w-0 flex-col gap-3">
      {content}
      {trailingMarkers.map((marker) => (
        <TaskDelimiter key={`task:${marker.execTaskId}`} marker={marker} />
      ))}
    </div>
  );
}
