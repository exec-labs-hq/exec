import type { ReactNode } from 'react';
import type { IconType } from '@astryxdesign/core/Icon';
import { EmptyStateCard } from '../../../components/EmptyStateCard.js';

export interface MemoryEmptyStateProps {
  icon: IconType;
  title: string;
  description: string;
  action?: ReactNode;
  trailingAccessory?: ReactNode;
  className?: string;
}

export function MemoryEmptyState({
  icon,
  title,
  description,
  action,
  trailingAccessory,
  className,
}: MemoryEmptyStateProps): React.JSX.Element {
  return (
    <EmptyStateCard
      variant="hero"
      icon={icon}
      title={title}
      description={description}
      action={action}
      trailingAccessory={trailingAccessory}
      className={`min-h-[340px] w-full flex-1 ${className ?? ''}`.trim()}
    />
  );
}
