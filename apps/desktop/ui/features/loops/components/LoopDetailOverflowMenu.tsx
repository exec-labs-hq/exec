import { ForgetGlyph, PlayGlyph, StopGlyph } from '../../../components/icons/index.js';
import type { LoopView } from '../model/contracts.js';
import { OverflowMenu } from './LoopOverflowMenu.js';

/** Detail-specific actions retain their existing order and labels. */
export function LoopDetailOverflowMenu({ loop, disabled = false, onTogglePause, onDelete }: {
  loop: LoopView;
  disabled?: boolean;
  onTogglePause: () => void;
  onDelete: () => void;
}): React.JSX.Element {
  return (
    <OverflowMenu
      label={`More actions for ${loop.name}`}
      disabled={disabled}
      items={[
        ...(loop.schedule
          ? [{
              id: 'pause',
              label: loop.state === 'paused' ? 'Resume Loop' : 'Pause Loop',
              glyph: loop.state === 'paused' ? PlayGlyph : StopGlyph,
              onSelect: onTogglePause,
            }]
          : []),
        { id: 'delete', label: 'Delete Loop', glyph: ForgetGlyph, destructive: true, onSelect: onDelete },
      ]}
    />
  );
}
