import { Icon } from '@astryxdesign/core/Icon';
import { BackGlyph } from '../../../components/icons/index.js';

/**
 * The way back from a Memory detail page. The hover wash is a rounded chip with room
 * around the label, pulled left so the arrow still lines up with the page content.
 */
export function BackLink({ label, onClick }: { label: string; onClick: () => void }): React.JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      className="-ml-2 inline-flex h-7 items-center gap-1.5 self-start rounded-sm px-2 type-button text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <Icon icon={BackGlyph} size="xsm" color="inherit" />
      {label}
    </button>
  );
}
