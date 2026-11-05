import { useEffect, useRef } from 'react';
import { SemanticToken } from '../../../components/SemanticToken.js';
import { AgentQuestions } from '../../orchestration/public.js';
import type { PersonalResourceOpenPort, PersonalWorkRow } from '../model/personal-types.js';
import { retryText, steerText } from '../model/personal-work-groups.js';
import { PersonalResultCard } from './PersonalResultCard.js';
import type { PersonalOpenQuestions } from './PersonalQuestionSource.js';

export interface PersonalRowActions {
  conversationId: string;
  readOnly?: boolean;
  /** A notification asked for this worker's row. Ephemeral; cleared once shown. */
  focusWorkerId?: string | null;
  onFocused?: () => void;
  stopCheckingId: string | null;
  onStop: (row: PersonalWorkRow) => void;
  /** Fills the normal composer. It never sends and never reuses a native key. */
  onCompose?: (text: string) => void;
  questions: PersonalOpenQuestions | null;
  onOpenResource?: PersonalResourceOpenPort;
}

const BUTTON = 'rounded-sm px-2 py-1 type-caption interactive-surface focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50';

export function PersonalWorkRowView({ row, actions }: { row: PersonalWorkRow; actions: PersonalRowActions }): React.JSX.Element {
  const { onCompose, onFocused } = actions;
  const ref = useRef<HTMLDivElement>(null);
  const focused = actions.focusWorkerId === row.workerId;
  useEffect(() => {
    if (!focused || !ref.current) return;
    ref.current.scrollIntoView?.({ block: 'center' });
    ref.current.focus({ preventScroll: true });
    onFocused?.();
  }, [focused, onFocused]);
  return (
    <div ref={ref} tabIndex={-1} data-worker-id={row.workerId} className="outline-none focus-visible:ring-2 focus-visible:ring-ring" style={{ paddingLeft: row.depth * 16 }}>
      <div className="flex min-w-0 items-center gap-2 py-1">
        <span className="min-w-0 flex-1 break-words type-caption">{row.title}</span>
        <SemanticToken label={row.label} tone={row.tone} />
        {!actions.readOnly && onCompose && row.canSteer && <button type="button" className={BUTTON} aria-label={`Steer ${row.title}`}
          onClick={() => onCompose(steerText(row.title))}>Steer</button>}
        {!actions.readOnly && onCompose && row.canRetry && <button type="button" className={BUTTON} aria-label={`Try again ${row.title}`}
          onClick={() => onCompose(retryText(row.title))}>Try again</button>}
        {!actions.readOnly && row.canStop && <button type="button" className={BUTTON} aria-label={`Stop ${row.title}`}
          disabled={actions.stopCheckingId === row.presentationId} onClick={() => actions.onStop(row)}>Stop</button>}
      </div>
      {row.cause && <p className="pb-1 type-hint normal-case tracking-normal text-muted-foreground">{row.cause}</p>}
      {row.missing.length > 0 && <p className="pb-1 type-hint normal-case tracking-normal text-muted-foreground">
        Could not find: {row.missing.join(', ')}</p>}
      {actions.readOnly && row.questions.map((question) => <p key={question.id} className="type-caption text-muted-foreground">{question.text}</p>)}
      {!actions.readOnly && row.questions.length > 0 && actions.questions && <AgentQuestions questions={row.questions.map((q) => q.message)}
        insetPx={0} onAnswer={actions.questions.answer} />}
      {row.results.length > 0 && <div className="flex flex-col gap-1.5 pb-2">
        {row.results.map((result) => <PersonalResultCard key={result.id} result={result}
          conversationId={actions.conversationId} onOpenResource={actions.onOpenResource} />)}
      </div>}
    </div>
  );
}
