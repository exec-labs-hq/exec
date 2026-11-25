import { useState } from 'react';
import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import type { ComposerOperationStatus } from '../model/operation-status.js';

const button = 'h-7 rounded-sm px-3 type-caption outline-none transition-colors duration-(--duration-fast) '
  + 'focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50';
const primary = `${button} bg-primary text-primary-foreground hover:bg-primary/90`;
const secondary = `${button} border border-border text-foreground interactive-surface`;

/** One-tap answers. A failed send keeps the request on screen so the person can try again. */
export function ComposerOperationDecision({ decision, onRespond }: Pick<ComposerOperationStatus, 'decision' | 'onRespond'>) {
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [answer, setAnswer] = useState('');
  if (!decision) return null;
  const send = async (response: Record<string, unknown>): Promise<void> => {
    if (sending) return;
    setError(null);
    setSending(true);
    try { await onRespond(decision.nativeRequestId, response); }
    catch { setError("Couldn't send your answer. Try again."); }
    finally { setSending(false); }
  };
  const firstAllow = decision.kind === 'approval_request' ? decision.options.find((option) => option.allows)?.id : null;
  return <section aria-label="Decision required" role="region" className="flex flex-col gap-2 px-3 py-3">
    <div className="min-w-0">
      <h2 className="type-button text-foreground">{decision.kind === 'approval_request' ? decision.title : 'Question'}</h2>
      <p className="mt-0.5 line-clamp-3 break-words type-caption text-muted-foreground">
        {decision.kind === 'approval_request' ? decision.summary : decision.prompt}
      </p>
    </div>
    {decision.kind === 'approval_request'
      ? <div className="flex flex-wrap gap-2">
        {decision.options.map((option) => <button key={option.id} type="button" disabled={sending}
          onClick={() => void send({ decision: option.id, allow: option.allows })}
          className={option.id === firstAllow ? primary : secondary}>{option.label}</button>)}
      </div>
      : <>
        {(decision.choices?.length ?? 0) > 0 && <div className="flex flex-wrap gap-2">
          {decision.choices!.map((choice) => <button key={choice} type="button" disabled={sending}
            onClick={() => void send({ answer: choice })} className={secondary}>{choice}</button>)}
        </div>}
        <form className="flex gap-2" onSubmit={(event) => { event.preventDefault(); const text = answer.trim(); if (text) void send({ answer: text }); }}>
          <input value={answer} onChange={(event) => setAnswer(event.target.value)} aria-label="Your answer"
            placeholder={decision.choices?.length ? 'Or write an answer' : 'Write an answer'}
            className="h-7 min-w-0 flex-1 rounded-sm border border-border bg-background px-2 type-caption text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring" />
          <button type="submit" disabled={sending || !answer.trim()} className={primary}>Send</button>
        </form>
      </>}
    {error && <ErrorNotice title={error} />}
  </section>;
}
