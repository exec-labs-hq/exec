import { Icon } from '@astryxdesign/core/Icon';
import { FolderGlyph, NewGlyph } from '../../../components/icons/index.js';

const action = 'flex h-7 items-center gap-1.5 rounded-sm px-2.5 type-caption outline-none interactive-surface focus-visible:ring-2 focus-visible:ring-ring';

/**
 * Shown under the Home prompt when there is nowhere to send it. Every chat belongs to a bot or a
 * project, so the way forward is always to create one, and each action is one click away.
 */
export function HomeDestinationNotice({ reason, onCreateBot, onOpenProject }: {
  reason: 'nothing-yet' | 'choose';
  onCreateBot?: () => void;
  onOpenProject: () => void;
}): React.JSX.Element {
  const text = reason === 'nothing-yet'
    ? 'Create a bot or add a project to get started.'
    : 'Choose a project, or create a bot, to send this to.';
  return (
    <div role="status" className="mt-2 flex min-w-0 items-center justify-between gap-3 rounded-card border border-border bg-muted/40 px-3 py-2">
      <p className="min-w-0 type-caption text-muted-foreground">{text}</p>
      <div className="flex shrink-0 items-center gap-1">
        {onCreateBot && (
          <button type="button" className={`${action} bg-primary text-primary-foreground hover:bg-primary/90`} onClick={onCreateBot}>
            <Icon icon={NewGlyph} size="xsm" color="inherit" />Create bot
          </button>
        )}
        {reason === 'nothing-yet' && (
          <button type="button" className={`${action} text-foreground`} onClick={onOpenProject}>
            <Icon icon={FolderGlyph} size="xsm" color="inherit" />Add project
          </button>
        )}
      </div>
    </div>
  );
}
