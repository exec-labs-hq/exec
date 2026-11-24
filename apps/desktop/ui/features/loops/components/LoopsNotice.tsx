/** One quiet line, dismissible, never a modal: none of these interrupt work. */
export function LoopsNotice({
  text,
  onDismiss,
}: {
  text: string | null;
  onDismiss: () => void;
}): React.JSX.Element | null {
  if (!text) return null;
  return (
    <div className="pointer-events-auto absolute bottom-4 left-1/2 z-30 -translate-x-1/2 rounded-sm border border-border bg-background px-3 py-2 text-[11.5px] text-foreground shadow-panel">
      <span>{text}</span>
      <button
        type="button"
        className="ml-3 text-muted-foreground interactive-surface hover:text-foreground"
        onClick={onDismiss}
      >
        Dismiss
      </button>
    </div>
  );
}
