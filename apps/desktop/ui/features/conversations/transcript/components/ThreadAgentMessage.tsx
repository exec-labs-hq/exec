import type { JSX } from 'react';
import { Bot, ChevronRight } from 'lucide-react';

interface ThreadAgentMessageProps {
  /** The complete text Exec sent, revealed on demand. */
  text: string;
}

/**
 * A message Exec sent on an agent's behalf: a task from a parent, another agent's
 * result, or a reminder.
 *
 * A person did not write it, so it is quiet history rather than their bubble. It
 * explains why the agent started working, and stays collapsed because its text is
 * structured for the agent, not for reading.
 */
export function ThreadAgentMessage({ text }: ThreadAgentMessageProps): JSX.Element {
  return (
    <section className="w-full min-w-0 max-w-full" aria-label="Message from Exec">
      <details className="group/agent-message min-w-0">
        <summary className="-ml-1.5 flex w-fit max-w-full cursor-pointer list-none items-center gap-1.5 rounded-sm px-1.5 py-1 type-hint normal-case tracking-normal text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <Bot aria-hidden="true" className="size-3.5 shrink-0" />
          <span className="truncate">Message from Exec</span>
          <ChevronRight aria-hidden="true" className="size-3 shrink-0 transition-transform duration-(--duration-fast) group-open/agent-message:rotate-90" />
        </summary>
        <pre className="mt-1 max-h-64 overflow-auto rounded-sm border border-border bg-muted/50 p-3 type-mono text-muted-foreground whitespace-pre-wrap break-words [overflow-wrap:anywhere] select-text">
          {text}
        </pre>
      </details>
    </section>
  );
}
