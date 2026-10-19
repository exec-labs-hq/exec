import { SemanticToken } from '../../../components/SemanticToken.js';

export interface ProjectTokenProps {
  /** The project's own name, never an ID. `null` is a chat that belongs to no project. */
  name: string | null;
}

const NO_PROJECT_HINT = 'This chat did not run in a project folder Exec could identify.';

/** Names the project a row belongs to, in lists that span projects. */
export function ProjectToken({ name }: ProjectTokenProps): React.JSX.Element {
  if (name === null) {
    return <span className="inline-flex h-5 shrink-0 items-center px-1 text-xs text-muted-foreground/70" title={NO_PROJECT_HINT}>No project</span>;
  }
  return (
    <span className="inline-flex min-w-0 max-w-40 shrink-0" title={name}>
      <SemanticToken tone="neutral" label={name} className="min-w-0 max-w-full" />
    </span>
  );
}
