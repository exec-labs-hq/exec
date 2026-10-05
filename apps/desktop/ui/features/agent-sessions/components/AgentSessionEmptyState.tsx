import type { JSX, ReactNode } from 'react';
import { EmptyStateCard } from '../../../components/EmptyStateCard.js';
import { AgentGlyph } from '../../../components/icons/index.js';

export interface AgentSessionEmptyStateProps {
  title: string;
  detail?: string;
  children?: ReactNode;
}

/** Presents the empty state while the pane retains action ownership. */
export function AgentSessionEmptyState({
  title,
  detail,
  children,
}: AgentSessionEmptyStateProps): JSX.Element {
  return (
    <div className="p-3">
      <EmptyStateCard
        variant="hero"
        icon={AgentGlyph}
        title={title}
        description={detail}
        action={children}
        className="px-4 py-8"
      />
    </div>
  );
}
