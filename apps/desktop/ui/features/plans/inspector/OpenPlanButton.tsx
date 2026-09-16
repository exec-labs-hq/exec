import { Icon } from '@astryxdesign/core/Icon';
import { OpenRefGlyph } from '../../../components/icons/index.js';

export function OpenPlanButton({ label, onOpen }: { label: string; onOpen: () => void }): React.JSX.Element {
  return <button type="button" aria-label={`Open ${label}`} title="Open plan" onClick={onOpen}
    className="-mr-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70">
    <Icon icon={OpenRefGlyph} size="xsm" color="inherit" />
  </button>;
}
