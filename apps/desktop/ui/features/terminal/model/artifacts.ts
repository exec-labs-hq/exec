/** An artifact written in the active worktree thread, surfaced on a terminal agent session. */
export interface TerminalArtifact {
  readonly artifactId: string;
  readonly slug: string;
  readonly title: string;
  readonly draft: boolean;
}

/**
 * Port supplied by the workspace composition layer so `features/terminal` never imports
 * `features/artifacts` or `features/conversations`.
 */
export interface TerminalArtifactsPort {
  readonly subscribe?: (listener: () => void) => () => void;
  readonly changedSince: (since: number) => Promise<readonly TerminalArtifact[]>;
  readonly open: (artifact: TerminalArtifact) => Promise<void>;
  readonly save: (artifact: TerminalArtifact) => Promise<'saved' | 'needs-name'>;
}
