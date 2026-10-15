import { useRef, useState } from "react";
import { evaluateNumberExpression } from "@exec-studio/input/controls/number-expression/evaluate";
const shown = (value: number) => String(Math.round(value * 100) / 100);
/**
 * A small numeric draft for one list-entry property. It owns only its text; the preview, the
 * commit and the cancel belong to the caller's useItemPreview, so Enter/blur commit one undo
 * step and invalid text, Escape and a refused edit restore the scene and record nothing.
 */
export function ItemNumber({
  label,
  value,
  min = 0,
  max = Infinity,
  getCanEdit,
  onPreview,
  onCommit,
  onCancel,
}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  getCanEdit: () => boolean;
  onPreview: (value: number) => boolean;
  onCommit: () => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const reset = () => {
    setDraft(null);
    setInvalid(false);
  };
  const change = (text: string) => {
    if (!getCanEdit()) {
      onCancel();
      reset();
      return;
    }
    setDraft(text);
    const parsed = evaluateNumberExpression(text, { current: value, max });
    if (!parsed.ok || parsed.value < min || parsed.value > max) {
      onCancel();
      setInvalid(true);
      return;
    }
    setInvalid(false);
    if (!onPreview(parsed.value)) reset();
  };
  const finish = () => {
    if (draft === null) return;
    if (invalid) onCancel();
    else onCommit();
    reset();
  };
  return (
    <input
      ref={input}
      aria-label={label}
      aria-invalid={invalid}
      disabled={!getCanEdit()}
      value={draft ?? shown(value)}
      onChange={(event) => change(event.target.value)}
      onBlur={finish}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          input.current?.blur();
        } else if (event.key === "Escape") {
          event.preventDefault();
          onCancel();
          reset();
          input.current?.blur();
        }
      }}
      className="h-6 w-12 rounded-compact-control bg-muted px-1 type-caption tabular-nums text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/70 disabled:opacity-40"
    />
  );
}
