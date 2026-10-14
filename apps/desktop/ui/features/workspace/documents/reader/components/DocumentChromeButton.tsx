export function DocumentChromeButton({
  ref,
  label,
  onClick,
  pressed,
  children,
}: {
  ref?: React.Ref<HTMLButtonElement>;
  label: string;
  onClick: () => void;
  pressed?: boolean;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <button
      ref={ref}
      type="button"
      onClick={onClick}
      aria-label={label}
      aria-pressed={pressed}
      title={label}
      className={
        'grid size-6 shrink-0 place-items-center rounded-compact-control type-caption transition-colors ' +
        'interactive-surface hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring ' +
        (pressed ? 'bg-muted text-foreground' : 'text-muted-foreground')
      }
    >
      {children}
    </button>
  );
}
