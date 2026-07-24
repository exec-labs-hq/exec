/**
 * TerminalView — a terminal instance opened as a center workspace panel.
 * Mirrors the right-panel terminal prompt; the real PTY wiring lands later.
 */
interface TerminalViewProps {
  title: string;
  projectName: string | null;
  branch: string;
}

export function TerminalView({ title, projectName, branch }: TerminalViewProps): React.JSX.Element {
  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border px-3 text-[11.5px] text-muted-foreground">
        <span className="rounded-md bg-muted px-2 py-1 font-mono text-foreground">{title}</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 font-mono text-[12.5px] leading-relaxed">
        <div className="text-foreground">
          <span className="text-success">→</span>{' '}
          <span className="text-agent">{projectName ?? 'workspace'}</span>{' '}
          <span className="text-muted-foreground">git:(</span>
          <span className="text-act">{branch}</span>
          <span className="text-muted-foreground">)</span>{' '}
          <span className="inline-block h-3.5 w-1.5 translate-y-0.5 bg-text-primary/70" />
        </div>
      </div>
    </div>
  );
}
