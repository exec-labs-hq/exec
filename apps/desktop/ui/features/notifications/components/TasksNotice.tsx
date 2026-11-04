import { useEffect, useState } from 'react';
import { subscribeTasksNotice } from '../runtime/tasks-notice.js';

/** One quiet, dismissible line on Home when a notice pointed at a task that is gone. */
export function TasksNotice(): React.JSX.Element | null {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => subscribeTasksNotice(setText), []);
  if (!text) return null;
  return (
    <p role="status" className="mt-4 flex items-center justify-between gap-3 rounded-sm border border-border bg-card px-3 py-2 type-caption text-foreground">
      <span>{text}</span>
      <button type="button" className="text-muted-foreground interactive-surface hover:text-foreground" onClick={() => setText(null)}>Dismiss</button>
    </p>
  );
}
