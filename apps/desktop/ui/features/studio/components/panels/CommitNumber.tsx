import { useRef, useState } from "react";
import { evaluateNumberExpression } from "@exec-studio/input/controls/number-expression/evaluate";
const shown = (value: number) => String(Math.round(value * 100) / 100);
/**
 * A discrete numeric field: it owns only its text draft. Enter or blur commits ONE value through
 * `onCommit`; invalid text and Escape restore the shown value and commit nothing. Edit authority is
 * read synchronously at every change and commit.
 */
export function CommitNumber({
  label,
  value,
  min = 0,
  max = Infinity,
  getCanEdit,
  onCommit,
  className = "w-14",
}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  getCanEdit: () => boolean;
  onCommit: (value: number) => void;
  className?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const cancelled = useRef(false);
  const reset = () => setDraft(null);
  const finish = () => {
    if (cancelled.current) {
      cancelled.current = false;
      return;
    }
    if (draft === null) return;
    const parsed = evaluateNumberExpression(draft, { current: value, max });
    reset();
    if (!getCanEdit()) return;
    if (!parsed.ok || parsed.value < min || parsed.value > max) return;
    onCommit(parsed.value);
  };
  return (
    <input
      ref={input}
      aria-label={label}
      disabled={!getCanEdit()}
      value={draft ?? shown(value)}
      onChange={(event) => (getCanEdit() ? setDraft(event.target.value) : reset())}
      onBlur={finish}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          input.current?.blur();
        } else if (event.key === "Escape") {
          event.preventDefault();
          cancelled.current = true;
          reset();
          input.current?.blur();
        }
      }}
      className={`h-6 rounded-compact-control bg-muted px-1 type-caption tabular-nums text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/70 disabled:opacity-40 ${className}`}
    />
  );
}
