import type { OpenOutputBlock } from '../model/output-open.js';
import { ThreadErrorCard } from './ThreadErrorCard.js';
import type { JSX } from 'react';

import type { HarnessLedgerItem } from '../../../../entities/harness/model/ledger.js';
import type { PendingHarnessDecision, SettledHarnessDecision } from '../model/harness-decisions.js';
import type { WorkspaceFileLinkPort } from '../model/thread-primitives.js';
import { harnessErrorMessage, parseHarnessActivity } from '../model/harness-transcript/public.js';
import { parseMessageAttachments } from '../../composer/attachments/model/attachment-format.js';
import { ArtifactOutputBlock } from './ArtifactOutputBlock.js';
import { AttachmentCard } from './AttachmentCard.js';
import { GenericContentBlocks } from './GenericContentBlocks.js';
import { ThreadApprovalRequest } from './ThreadApprovalRequest.js';
import { ThreadAgentMessage } from './ThreadAgentMessage.js';
import { ThreadAssistantMessage } from './ThreadAssistantMessage.js';
import { ThreadDecisionReceipt } from './ThreadDecisionReceipt.js';
import { ThreadQuestionRequest } from './ThreadQuestionRequest.js';
import { ToolCallRow } from './ToolCallRow.js';
import type { TranscriptAttachment } from '../hooks/useTranscriptActions.js';
import type { TerminalPromptAgent } from '../../../terminal/public.js';
import { AssistantMessageFooter } from './AssistantMessageFooter.js';
import { toolChipText } from '../model/tool-presentation.js';
import { assistantMessageKey } from '../model/stream.js';

interface TranscriptItemProps {
  item: HarnessLedgerItem;
  decision?: PendingHarnessDecision;
  settled?: SettledHarnessDecision;
  turnDurationSeconds?: number | null;
  isLastAssistantItem?: boolean;
  turnSettled?: boolean;
  /** Shown between the message and its action footer, only on the footer-bearing message. */
  beforeFooter?: React.ReactNode;
  bottomInset?: number;
  onOpenAttachment?: (
    item: HarnessLedgerItem,
    attachments: readonly TranscriptAttachment[],
    attachmentIndex: number,
  ) => Promise<void>;
  onRespond?: (nativeRequestId: string, response: Record<string, unknown>) => Promise<void>;
  onOpenOutput?: OpenOutputBlock;
  workspaceFileLinks?: WorkspaceFileLinkPort;
  onForkToManaged?: (harnessId: string, displayName: string) => void;
  onForkToTerminal?: (agent: TerminalPromptAgent) => void;
}

/** Renders one durable ledger item without owning transcript state or native actions. */
export function TranscriptItem({
  item,
  decision,
  settled,
  turnDurationSeconds,
  isLastAssistantItem,
  turnSettled,
  beforeFooter,
  bottomInset,
  onOpenAttachment,
  onRespond,
  onOpenOutput,
  workspaceFileLinks,
  onForkToManaged,
  onForkToTerminal,
}: TranscriptItemProps): JSX.Element | null {
  // Exec wrote this, not the person, so it must not read as their bubble.
  if (item.kind === 'user_message' && item.contentOrigin === 'system_generated') {
    return <ThreadAgentMessage text={item.textContent ?? ''} />;
  }
  if (item.kind === 'user_message' || item.kind === 'command') {
    const parsed = parseMessageAttachments(item.textContent);
    return (
      <div className="flex w-full min-w-0 flex-col gap-2 items-end">
        {parsed.hasAttachments && (
          <div className="flex flex-col gap-1.5 items-end max-w-full">
            {parsed.attachments.map((attachment, attachmentIndex) => (
              <AttachmentCard
                key={`${item.id}-att-${attachmentIndex}`}
                name={attachment.name}
                path={attachment.path}
                isPastedText={attachment.isPastedText}
                onClick={onOpenAttachment && (() => {
                  void onOpenAttachment(item, parsed.attachments, attachmentIndex);
                })}
              />
            ))}
          </div>
        )}
        {parsed.cleanPrompt ? (
          <div className="ml-auto min-w-0 w-fit max-w-[min(100%,520px)] break-words [overflow-wrap:anywhere] [word-break:break-word] whitespace-pre-wrap rounded-card border border-border bg-user-message px-3.5 py-2 text-transcript text-foreground select-text">
            {parsed.cleanPrompt}
          </div>
        ) : !parsed.hasAttachments ? (
          <div className="ml-auto min-w-0 w-fit max-w-[min(100%,520px)] break-words [overflow-wrap:anywhere] [word-break:break-word] whitespace-pre-wrap rounded-card border border-border bg-user-message px-3.5 py-2 text-transcript text-foreground select-text">
            {item.textContent}
          </div>
        ) : null}
        <GenericContentBlocks item={item} ArtifactBlock={ArtifactOutputBlock} />
      </div>
    );
  }
  if (item.kind === 'assistant_message') {
    const showFooter = Boolean(isLastAssistantItem && turnSettled);
    return (
      <div className="mx-auto flex w-full min-w-0 flex-col gap-1.5">
        {item.recovered && (
          <span className="type-hint normal-case tracking-normal text-muted-foreground">Recovered</span>
        )}
        <ThreadAssistantMessage content={item.textContent ?? ''} messageKey={assistantMessageKey(item)} workspaceFileLinks={workspaceFileLinks} />
        <GenericContentBlocks item={item} ArtifactBlock={ArtifactOutputBlock} />
        {showFooter && beforeFooter}
        {showFooter && (
          <AssistantMessageFooter
            content={item.textContent ?? ''}
            createdAt={item.createdAt}
            durationSeconds={turnDurationSeconds}
            bottomInset={bottomInset}
            onForkToManaged={onForkToManaged}
            onForkToTerminal={onForkToTerminal}
          />
        )}
      </div>
    );
  }
  if (item.kind === 'error') {
    return <ThreadErrorCard message={harnessErrorMessage(item)} />;
  }
  const activity = parseHarnessActivity(item);
  if (activity) {
    // A lone tool call renders exactly like one inside a run, so a call does
    // not change shape depending on whether a sibling happened to follow it.
    return (
      <ToolCallRow
        label={activity.label}
        chip={toolChipText(activity.detail, item.contentBlocks)}
        status={activity.status}
        blocks={item.contentBlocks}
        {...(onOpenOutput ? { onOpenOutput } : {})}
      />
    );
  }
  if (!decision) {
    // An answered decision is durable history, not a dead control: render the
    // receipt reconstructed from the ledger rather than removing the item.
    return settled ? (
      <ThreadDecisionReceipt
        kind={settled.kind}
        prompt={settled.prompt}
        {...(settled.summary ? { summary: settled.summary } : {})}
        answer={settled.answer}
      />
    ) : null;
  }
  if (!onRespond) {
    const approval = decision.kind === 'approval';
    return (
      <div role="status" className="min-w-0 space-y-1 rounded-card border border-border bg-card/40 px-3 py-2.5">
        <p className="type-micro text-muted-foreground">{approval ? 'Awaiting approval' : 'Awaiting an answer'}</p>
        <p className="type-caption break-words text-foreground">{approval ? decision.request.title : decision.request.prompt}</p>
        {approval && <p className="type-mono whitespace-pre-wrap break-words text-muted-foreground">{decision.request.summary}</p>}
      </div>
    );
  }
  return decision.kind === 'approval' ? (
    <ThreadApprovalRequest
      title={decision.request.title}
      description={decision.request.summary}
      choices={decision.request.options.map((option) => ({ id: option.id, label: option.label }))}
      submitLabel="Continue"
      onSubmit={async ([choiceId]) => {
        const choice = decision.request.options.find((option) => option.id === choiceId);
        if (!choice) return;
        await onRespond(decision.request.nativeRequestId, { decision: choice.id, allow: choice.allows });
      }}
    />
  ) : (
    <ThreadQuestionRequest
      prompt={decision.request.prompt}
      choices={decision.request.choices}
      onSubmit={(answer) => onRespond(decision.request.nativeRequestId, { answer })}
    />
  );
}
