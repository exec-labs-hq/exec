import type { ReactNode } from 'react';
import { EmptyStateCard } from '../../../components/EmptyStateCard.js';
import { NewGlyph } from '../../../components/icons/index.js';

export interface SidebarEmptyActionSlotProps {
  title: string;
  description: string;
  ariaLabel: string;
  onClick: () => void;
  trailingAccessory?: ReactNode;
  className?: string;
}

/**
 * A crafted "Studio Slot" action for empty drawers and project disclosures.
 * Delegates to centralized EmptyStateCard (variant="slot").
 */
export function SidebarEmptyActionSlot({
  title,
  description,
  ariaLabel,
  onClick,
  trailingAccessory,
  className = '',
}: SidebarEmptyActionSlotProps): React.JSX.Element {
  return (
    <EmptyStateCard
      variant="slot"
      icon={NewGlyph}
      title={title}
      description={description}
      ariaLabel={ariaLabel}
      onClick={onClick}
      trailingAccessory={trailingAccessory}
      className={className}
    />
  );
}
