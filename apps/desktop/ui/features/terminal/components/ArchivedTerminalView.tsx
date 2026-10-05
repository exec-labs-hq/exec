interface ArchivedTerminalViewProps {
  title: string;
  onClose?: () => void;
}

/** Archive preserves agent histories, but a stopped process cannot be reopened. */
export function ArchivedTerminalView({
  title,
  onClose,
}: ArchivedTerminalViewProps): React.JSX.Element {
  return (
    <div className="flex h-full items-center justify-center bg-background p-6">
      <div role="status" className="flex max-w-sm flex-col gap-3 text-center">
        <p className="type-button text-foreground">{title}</p>
        <p className="type-hint leading-relaxed text-muted-foreground">
          This terminal stopped when the work tree was archived. Resume its conversation from Agent
          sessions.
        </p>
        {onClose ? (
          <button
            type="button"
            onClick={onClose}
            className="self-center rounded-sm px-3 py-1.5 type-hint text-muted-foreground hover:bg-muted focus-visible:bg-muted"
          >
            Close tab
          </button>
        ) : null}
      </div>
    </div>
  );
}
