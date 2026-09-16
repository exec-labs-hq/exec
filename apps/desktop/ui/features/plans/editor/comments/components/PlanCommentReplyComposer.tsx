import { useEffect, useRef, useState } from 'react';

import { TextAction } from './PlanCommentActions.js';

/** Focused, keyboard-operable reply input for the sole permitted reply level. */
export function PlanCommentReplyComposer({
  isPending,
  onCancel,
  onSubmit,
}: {
  isPending: boolean;
  onCancel: () => void;
  onSubmit: (body: string) => void;
}): React.JSX.Element {
  const [value, setValue] = useState('');
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => ref.current?.focus(), []);

  const submit = (): void => {
    const body = value.trim();
    if (!body || isPending) return;
    onSubmit(body);
  };

  return (
    <div className="mt-2">
      <textarea
        ref={ref}
        rows={2}
        value={value}
        aria-label="Reply"
        placeholder="Reply..."
        onChange={(event) => setValue(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            onCancel();
            return;
          }
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            submit();
          }
        }}
        className="block w-full resize-none rounded-sm border border-border bg-background px-2 py-1.5 type-caption leading-[1.5] text-foreground outline-none transition-colors duration-(--duration-fast) placeholder:text-muted-foreground/70 focus:border-border-strong"
      />
      <div className="mt-1.5 flex items-center gap-2">
        <span aria-hidden="true" className="min-w-0 flex-1 truncate type-micro text-muted-foreground">
          Return to send
        </span>
        <TextAction label="Cancel" onClick={onCancel} />
        <button
          type="button"
          onClick={submit}
          disabled={!value.trim() || isPending}
          className="flex h-6 shrink-0 items-center rounded-sm bg-primary px-2 type-micro font-medium text-primary-foreground outline-none transition-colors duration-(--duration-fast) focus-visible:ring-2 focus-visible:ring-ring/70 enabled:hover:bg-primary/90 disabled:bg-muted disabled:text-muted-foreground"
        >
          Reply
        </button>
      </div>
    </div>
  );
}
