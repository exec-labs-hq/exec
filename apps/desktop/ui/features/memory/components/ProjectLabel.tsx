import { Icon } from '@astryxdesign/core/Icon';
import { FolderGlyph } from '../../../components/icons/index.js';

const NO_PROJECT_HINT = 'This chat did not run in a project folder Exec could identify.';

/**
 * The project a row belongs to, as quiet text in the row's own meta line: same type and
 * colour as the facts beside it, so a long name or a missing one never changes the row's look.
 * `null` is a chat that belongs to no project.
 */
export function ProjectLabel({ name }: { name: string | null }): React.JSX.Element {
  if (name === null) {
    return (
      <span
        className="inline-flex h-5 shrink-0 items-center rounded-compact-control border border-border/50 bg-muted/30 px-1.5 type-hint normal-case tracking-normal text-muted-foreground/70"
        title={NO_PROJECT_HINT}
      >
        No project
      </span>
    );
  }
  return (
    <span
      className="inline-flex h-5 min-w-0 max-w-44 shrink items-center gap-1 rounded-compact-control border border-border/60 bg-muted/55 px-1.5 type-hint normal-case tracking-normal font-medium text-foreground/85"
      title={name}
    >
      <span className="shrink-0 text-muted-foreground">
        <Icon icon={FolderGlyph} size="xsm" color="inherit" />
      </span>
      <span className="truncate">{name}</span>
    </span>
  );
}
