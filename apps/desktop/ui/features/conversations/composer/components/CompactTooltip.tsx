import { Tooltip } from '@astryxdesign/core/Tooltip';

/**
 * The hover and focus label of an icon-only picker. A full-width picker already shows its text, so it adds none.
 * `suppressed` hides the label while the picker's own menu is open. The wrapper stays mounted either way, so opening
 * or closing a menu never replaces the trigger button (which would drop its hover, focus and press state).
 */
export function CompactTooltip({ compact, suppressed = false, content, children }: {
  compact: boolean; suppressed?: boolean; content: string; children: React.ReactElement;
}): React.JSX.Element {
  if (!compact) return children;
  return <Tooltip content={content} hasHoverIndication={false} isEnabled={!suppressed}>{children}</Tooltip>;
}
