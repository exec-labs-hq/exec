import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { EyeClosedGlyph, EyeOpenGlyph } from '../../../../../components/icons/index.js';
import type { DocumentMode } from '../model.js';

/** A single control that names its destination: Edit while reading, Preview while writing. */
export function DocumentModeButton({
  mode,
  onChange,
}: {
  mode: DocumentMode;
  onChange: (mode: DocumentMode) => void;
}): React.JSX.Element {
  const writing = mode === 'developer';
  const label = writing ? 'Preview' : 'Edit';
  return (
    <Tooltip content={label} hasHoverIndication={false}>
      <button
        type="button"
        aria-label={label}
        aria-pressed={writing}
        onClick={() => onChange(writing ? 'preview' : 'developer')}
        className="grid h-7 w-7 shrink-0 place-items-center rounded-compact-control bg-muted text-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted-foreground/15 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-agent"
      >
        <Icon icon={writing ? EyeOpenGlyph : EyeClosedGlyph} size="xsm" color="inherit" />
      </button>
    </Tooltip>
  );
}
