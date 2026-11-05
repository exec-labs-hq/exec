import { ContextToken } from '../../../components/ContextToken.js';
import { ActivityGlyph, LoopGlyph, RepositoriesGlyph, TasksGlyph } from '../../../components/icons/index.js';

const SOURCE_ICONS = {
  tasks: TasksGlyph,
  loops: LoopGlyph,
  projects: RepositoriesGlyph,
  project: RepositoriesGlyph,
} as const;

/** Where a notification came from, as a token rather than loose text. */
export function NotificationSourceToken({ label }: { label: string }): React.JSX.Element {
  const icon = SOURCE_ICONS[label.trim().toLowerCase() as keyof typeof SOURCE_ICONS] ?? ActivityGlyph;
  return <span className="shrink-0"><ContextToken kind="Source" label={label} icon={icon} /></span>;
}
