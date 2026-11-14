/**
 * Sleek, compact inline error card rendered inside the conversation thread
 * when an agent turn reports a failure.
 */
export function ThreadErrorCard({ message }: { message: string }): React.JSX.Element {
  return (
    <div
      role="alert"
      data-thread-error
      className="flex w-full min-w-0 max-w-full items-start gap-2.5 rounded-card border border-destructive/20 bg-card px-3.5 py-2.5 shadow-inset-hairline"
    >
      <span
        aria-hidden="true"
        className="mt-[6px] size-2 shrink-0 rounded-pill bg-destructive ring-4 ring-destructive/15"
      />
      <p className="min-w-0 flex-1 break-words pr-6 [overflow-wrap:anywhere] [word-break:break-word] text-[13px] leading-snug text-foreground">
        {message}
      </p>
    </div>
  );
}
