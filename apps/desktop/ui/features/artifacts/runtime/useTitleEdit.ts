import { useRef, useState } from 'react';

/**
 * Inline title editing. Enter and blur commit; Escape cancels and the blur that follows it
 * must not commit what the person just discarded.
 */
export function useTitleEdit(title: string, onCommit: (next: string) => void) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title);
  const cancelled = useRef(false);

  const begin = () => {
    cancelled.current = false;
    setDraft(title);
    setEditing(true);
  };
  const finish = () => {
    setEditing(false);
    const next = draft.trim();
    if (!cancelled.current && next && next !== title) onCommit(next);
  };
  const cancel = () => {
    cancelled.current = true;
    setEditing(false);
  };
  return { editing, draft, setDraft, begin, finish, cancel };
}
