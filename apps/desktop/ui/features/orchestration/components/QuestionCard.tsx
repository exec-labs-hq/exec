import { useState } from 'react';
import { Button } from '@astryxdesign/core/Button';

import type { OrchestrationMessage } from '../model/message.js';

export interface QuestionCardProps {
  question: OrchestrationMessage;
  /** Sends the answer as the person. Resolves once the daemon accepted it. */
  onAnswer: (question: OrchestrationMessage, text: string) => Promise<void>;
}

/**
 * An open question, answered right under it.
 *
 * A terminal agent's permission prompt is not a sentence to write back: only
 * a person may approve or deny it, so it offers exactly those two choices.
 */
export function QuestionCard({ question, onAnswer }: QuestionCardProps): React.JSX.Element {
  const [replying, setReplying] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const send = async (answer: string): Promise<void> => {
    if (busy || !answer.trim()) return;
    setBusy(true);
    setFailed(false);
    try {
      await onAnswer(question, answer.trim());
      setReplying(false);
      setText('');
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  if (question.promptKind === 'permission') {
    return (
      <div className="mt-1 flex items-center gap-1.5">
        <Button label="Approve" size="sm" variant="secondary" isDisabled={busy} clickAction={() => send('Approve')} />
        <Button label="Deny" size="sm" variant="ghost" isDisabled={busy} clickAction={() => send('Deny')} />
        {failed && <span role="alert" className="type-hint normal-case tracking-normal text-destructive">Not sent. Try again.</span>}
      </div>
    );
  }

  if (!replying) {
    return (
      <div className="mt-1">
        <Button label="Answer" size="sm" variant="secondary" onClick={() => setReplying(true)} />
      </div>
    );
  }

  return (
    <form
      className="mt-1 flex items-center gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        void send(text);
      }}
    >
      <input
        autoFocus
        value={text}
        maxLength={4000}
        onChange={(event) => setText(event.target.value)}
        aria-label="Your answer"
        placeholder="Write an answer"
        className="h-6 min-w-0 flex-1 rounded-sm border border-border bg-background px-1.5 type-caption text-foreground outline-none focus-visible:border-border-strong"
      />
      <Button label="Send" size="sm" type="submit" isDisabled={busy || !text.trim()} />
      {failed && <span role="alert" className="type-hint normal-case tracking-normal text-destructive">Not sent. Try again.</span>}
    </form>
  );
}
