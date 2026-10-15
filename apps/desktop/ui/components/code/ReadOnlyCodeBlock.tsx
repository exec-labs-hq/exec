import { useEffect, useRef, useState } from "react";
export function ReadOnlyCodeBlock({
  code,
  language,
  label,
  onCopy,
}: {
  code: string;
  language?: string;
  label: string;
  onCopy: () => Promise<void>;
}) {
  const [feedback, setFeedback] = useState<"idle" | "copied" | "failed">(
    "idle",
  );
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);
  const copy = async () => {
    try {
      await onCopy();
      if (!live.current) return;
      setFeedback("copied");
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        setFeedback("idle");
        timer.current = null;
      }, 1500);
    } catch {
      if (live.current) setFeedback("failed");
    }
  };
  return (
    <section
      className="w-full min-w-0 max-w-full overflow-hidden rounded-card border border-border bg-card shadow-inset-hairline"
      aria-label={label}
    >
      <header className="flex items-center justify-between border-b border-border px-3 py-2">
        <div className="min-w-0">
          <span className="type-button text-foreground">{label}</span>
          {language && (
            <span className="ml-2 type-hint normal-case tracking-normal text-muted-foreground">
              {language}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => void copy()}
          className="rounded-sm px-2 py-1 type-button text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {feedback === "copied" ? "Copied" : "Copy"}
        </button>
      </header>
      <pre className="max-h-80 overflow-auto bg-sidebar px-2.5 py-2 type-mono text-foreground whitespace-pre-wrap [overflow-wrap:anywhere]">
        {code}
      </pre>
      {feedback === "failed" && (
        <p role="alert" className="px-3 py-2 type-caption text-destructive">
          This code could not be copied. Try again.
        </p>
      )}
    </section>
  );
}
