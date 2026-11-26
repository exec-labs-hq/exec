import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';

import { PanelToggleGlyph } from '../../../components/icons/index.js';

/** Right-rail toggle docked at the end of the workspace tab strip or right panel header. */
export function FilesPanelToggle({ open, onToggle }: { open: boolean; onToggle: () => void }): React.JSX.Element {
  return (
    <Tooltip content="Toggle files panel" hasHoverIndication={false}>
      <button
        type="button"
        data-files-panel-toggle=""
        className={`flex h-6 w-6 shrink-0 self-center items-center justify-center rounded-sm transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground ${open ? 'bg-muted text-foreground' : 'text-muted-foreground'}`}
        aria-label="Toggle files panel"
        aria-pressed={open}
        onClick={(event) => {
          const doc = event.currentTarget.ownerDocument;
          const wasFocused = doc.activeElement === event.currentTarget;
          onToggle();
          if (!wasFocused) return;
          const view = doc.defaultView ?? window;
          view.requestAnimationFrame(() => {
            doc.querySelector<HTMLButtonElement>('[data-files-panel-toggle]')?.focus();
          });
        }}
      >
        <Icon icon={PanelToggleGlyph} size="sm" color="inherit" />
      </button>
    </Tooltip>
  );
}
