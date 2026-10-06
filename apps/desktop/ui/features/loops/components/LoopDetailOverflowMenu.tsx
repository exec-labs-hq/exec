import type { LoopView } from '../model/contracts.js';
import { OverflowMenu } from './LoopOverflowMenu.js';

/** Detail-specific actions retain their existing order and labels. */
export function LoopDetailOverflowMenu({ loop, onTogglePause, onDelete }: {
  loop: LoopView;
  onTogglePause: () => void;
  onDelete: () => void;
}): React.JSX.Element {
  return (
    <OverflowMenu
      label={`More actions for ${loop.name}`}
      items={[
        ...(loop.schedule ? [{ id: 'pause', label: loop.state === 'paused' ? 'Resume Loop' : 'Pause Loop', onSelect: onTogglePause }] : []),
        { id: 'delete', label: 'Delete Loop', destructive: true, onSelect: onDelete },
      ]}
    />
  );
}
