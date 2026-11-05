import { ThreadApprovalRequest, ThreadDecisionReceipt, ThreadQuestionRequest, type PendingHarnessDecision } from '../../conversations/transcript/public.js';
import type { PersonalDecision } from '../model/personal-types.js';

/** Coordinator questions and permissions reuse the transcript decision components. First answer wins. */
export function PersonalDecisionCard({ entry, pending, onRespond, readOnly = false }: {
  entry: PersonalDecision;
  pending: PendingHarnessDecision | undefined;
  readOnly?: boolean;
  onRespond: (nativeRequestId: string, response: Record<string, unknown>) => Promise<void>;
}): React.JSX.Element | null {
  if (entry.state === 'answered') {
    return <ThreadDecisionReceipt kind={entry.decision} prompt={entry.prompt} answer={entry.answer} />;
  }
  if (readOnly) return <p className="text-transcript text-muted-foreground">{entry.prompt}</p>;
  if (!pending) return null;
  const id = pending.request.nativeRequestId;
  return pending.kind === 'approval' ? (
    <ThreadApprovalRequest title={pending.request.title} description={pending.request.summary}
      choices={pending.request.options.map((o) => ({ id: o.id, label: o.label }))} submitLabel="Continue"
      onSubmit={async ([choiceId]) => {
        const choice = pending.request.options.find((o) => o.id === choiceId);
        if (choice) await onRespond(id, { decision: choice.id, allow: choice.allows });
      }} />
  ) : (
    <ThreadQuestionRequest prompt={pending.request.prompt} choices={pending.request.choices}
      onSubmit={(answer) => onRespond(id, { answer })} />
  );
}
