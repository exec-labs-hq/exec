export interface MemoryLinesProps {
  lines: string[];
  emptyLabel?: string;
}

export function MemoryLines({ lines, emptyLabel }: MemoryLinesProps): React.JSX.Element | null {
  if (lines.length === 0) {
    return emptyLabel ? <span className="type-caption text-muted-foreground">{emptyLabel}</span> : null;
  }
  return (
    <div className="flex flex-wrap gap-1.5">
      {lines.map((line) => (
        <span key={line} className="rounded-sm bg-muted px-1.5 py-0.5 type-hint normal-case tracking-normal text-foreground">
          {line}
        </span>
      ))}
    </div>
  );
}
