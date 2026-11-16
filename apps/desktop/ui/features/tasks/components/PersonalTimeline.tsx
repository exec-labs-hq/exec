import { ThreadErrorCard, type PendingHarnessDecision } from '../../conversations/transcript/public.js';
import type { PersonalContent } from '../model/personal-types.js';
import { PersonalDecisionCard } from './PersonalDecisionCard.js';
import { PersonalMessageRow } from './PersonalMessageRow.js';
import { PersonalResultCard } from './PersonalResultCard.js';
import { PersonalWorkGroup } from './PersonalWorkGroup.js';
import type { PersonalRowActions } from './PersonalWorkRowView.js';

/** Renders the closed projection union. There is no fallthrough for raw ledger rows. */
export function PersonalTimeline({ content, actions, pending, onRespond, onOpenAttachment, onFork, footerId = null }: {
  content: readonly PersonalContent[];
  actions: PersonalRowActions;
  pending: ReadonlyMap<string, PendingHarnessDecision>;
  onRespond: (nativeRequestId: string, response: Record<string, unknown>) => Promise<void>;
  onOpenAttachment: (messageId: string, index: number) => void;
  onFork?: (messageId: string, harnessId: string, displayName: string) => void;
  /** The assistant message that shows the copy and fork footer. */
  footerId?: string | null;
}): React.JSX.Element {
  return (
    <>
      {content.map((entry) => {
        switch (entry.kind) {
          case 'message': return <PersonalMessageRow key={entry.id} message={entry} onOpenAttachment={onOpenAttachment} onFork={onFork} showFooter={entry.id === footerId} />;
          case 'work': return <PersonalWorkGroup key={`work:${entry.id}`} group={entry} actions={actions} />;
          case 'decision': return <PersonalDecisionCard key={`decision:${entry.id}`} entry={entry}
            pending={pending.get(entry.id)} onRespond={onRespond} readOnly={actions.readOnly} />;
          case 'result': return <PersonalResultCard key={entry.id} result={entry}
            conversationId={actions.conversationId} onOpenResource={actions.onOpenResource} />;
          case 'error': return <ThreadErrorCard key={entry.id} message={entry.message} />;
        }
      })}
    </>
  );
}
