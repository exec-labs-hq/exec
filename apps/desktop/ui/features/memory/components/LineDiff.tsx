export interface LineDiffProps {
  current: string;
  proposed: string;
}

export function LineDiff({ current, proposed }: LineDiffProps): React.JSX.Element {
  const currentLines = new Set(current.split('\n').map((line) => line.trim()).filter(Boolean));
  const additions = proposed.split('\n').filter((line) => line.trim() && !currentLines.has(line.trim()));

  return (
    <div className="rounded-sm border border-border bg-muted/30 px-3 py-2.5">
      {additions.length ? additions.map((line, index) => (
        <p key={`${line}-${index}`} className="type-caption text-foreground">
          <span aria-hidden="true" className="mr-1 text-success">+</span>
          <span className="sr-only">Added: </span>{line}
        </p>
      )) : <p className="type-caption text-muted-foreground">No new lines.</p>}
    </div>
  );
}
