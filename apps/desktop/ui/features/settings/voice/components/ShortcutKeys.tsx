/** A row of keycaps, drawn the way the keys are named on a keyboard. */
export function ShortcutKeys({ keys }: { keys: ReadonlyArray<{ symbol: string; name: string }> }): React.JSX.Element {
  return (
    <span className="flex items-center gap-1">
      {keys.map((key) => (
        <kbd
          key={key.name}
          className="inline-flex h-6 items-center gap-1 rounded-sm border border-border bg-muted px-1.5 font-mono type-hint normal-case tracking-normal text-foreground"
        >
          {key.symbol && <span aria-hidden="true">{key.symbol}</span>}
          {key.name}
        </kbd>
      ))}
    </span>
  );
}
