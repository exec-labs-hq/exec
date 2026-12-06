import { useRef, useState, type ChangeEvent, type FocusEvent, type KeyboardEvent } from "react";

/**
 * Inline rename: Enter and blur commit once; Escape cancels, and the blur that follows an
 * Escape (or an unmount) can never commit because the draft is settled first.
 */
export function useRenameDraft(commit: (id: string, value: string) => void) {
  const [target, setTarget] = useState<string | null>(null);
  const [value, setValue] = useState("");
  const settled = useRef(true);
  const latest = useRef({ target, value, commit });
  latest.current = { target, value, commit };
  const close = (save: boolean) => {
    if (settled.current) return;
    settled.current = true;
    const { target: id, value: draft, commit: run } = latest.current;
    setTarget(null);
    if (save && id !== null) run(id, draft);
  };
  return {
    target,
    /** Ends editing without committing. */
    cancel: () => close(false),
    /** Ends editing and commits the typed value now, for a control that must not wait for the blur. */
    commit: () => close(true),
    begin(id: string, current: string) {
      settled.current = false;
      setValue(current);
      setTarget(id);
    },
    inputProps: () => ({
      value,
      autoFocus: true,
      onChange: (event: ChangeEvent<HTMLInputElement>) => setValue(event.target.value),
      onFocus: (event: FocusEvent<HTMLInputElement>) => event.currentTarget.select(),
      onBlur: () => close(true),
      onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key === "Enter") {
          event.preventDefault();
          close(true);
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          close(false);
        }
      },
    }),
  };
}
