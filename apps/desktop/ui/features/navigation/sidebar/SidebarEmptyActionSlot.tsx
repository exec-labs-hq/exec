import type { ReactNode } from 'react';
import type { IconType } from '@astryxdesign/core/Icon';
import { EmptyStateCard } from '../../../components/EmptyStateCard.js';
import { NewGlyph } from '../../../components/icons/index.js';

export interface SidebarEmptyActionSlotProps {
  icon?: IconType | ReactNode;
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
  icon = NewGlyph,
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
      icon={icon}
      title={title}
      description={description}
      ariaLabel={ariaLabel}
      onClick={onClick}
      trailingAccessory={trailingAccessory}
      className={className}
    />
  );
}
