import { Icon } from '@astryxdesign/core/Icon';

import { TargetGlyph, XGlyph } from '../../../../components/icons/index.js';

interface BrowserInspectorBarProps {
  onCancel: () => void;
}

/**
 * Sub-toolbar displayed when "Grab page element" inspector mode is active.
 *
 * Shows explicit instructions for element picking and provides an immediate
 * escape hatch to cancel hover inspection and dismiss in-page overlays.
 */
export function BrowserInspectorBar({ onCancel }: BrowserInspectorBarProps): React.JSX.Element {
  return (
    <aside
      aria-label="Element Inspector"
      className="flex h-7.5 shrink-0 items-center justify-between border-b border-border/60 bg-muted/40 px-3 text-[11px] text-foreground transition-colors"
    >
      <div className="flex items-center gap-1.5">
        <span className="text-primary flex items-center justify-center">
          <Icon icon={TargetGlyph} size="xsm" color="inherit" />
        </span>
        <span className="font-normal text-foreground">
          Click an element to add feedback for the agent.
        </span>
      </div>
      <button
        type="button"
        onClick={onCancel}
        className="flex items-center gap-1 rounded-sm px-2 py-0.5 text-xs text-muted-foreground transition-colors interactive-surface hover:text-foreground"
        aria-label="Cancel inspection"
      >
        <Icon icon={XGlyph} size="xsm" color="inherit" />
        <span>Cancel</span>
      </button>
    </aside>
  );
}
