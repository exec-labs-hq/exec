import type { ReactNode } from 'react';
import { ReviewViewSwitch, type ReviewView } from './ReviewViewSwitch.js';

export interface ReviewToolbarProps {
  projectSelector?: ReactNode;
  view: ReviewView;
  onViewChange: (view: ReviewView) => void;
}

/** The project picker and the Suggested/Processing switch shared by both Preview views. */
export function ReviewToolbar({ projectSelector, view, onViewChange }: ReviewToolbarProps): React.JSX.Element {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      {projectSelector}
      <ReviewViewSwitch value={view} onChange={onViewChange} />
    </div>
  );
}
