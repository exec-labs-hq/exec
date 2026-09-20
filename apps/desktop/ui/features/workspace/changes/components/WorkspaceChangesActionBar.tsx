import type { JSX } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';

import { AiReviewGlyph, CreatePullRequestGlyph } from '../../../../components/icons/index.js';

export interface WorkspaceChangesActionBarProps {
  onReview: () => void;
}

/** The fixed Changes action bar starts a new review destination every time. */
export function WorkspaceChangesActionBar({ onReview }: WorkspaceChangesActionBarProps): JSX.Element {
  return (
    <div className="flex shrink-0 flex-col gap-1.5 border-t border-border bg-sidebar px-3 py-2">
      <Button
        label="Review"
        icon={<Icon icon={AiReviewGlyph} size="xsm" color="inherit" />}
        size="sm"
        variant="secondary"
        onClick={onReview}
        className="w-full rounded-compact-control"
      />
      <Button
        label="Create a PR"
        icon={<Icon icon={CreatePullRequestGlyph} size="xsm" color="inherit" />}
        size="sm"
        variant="primary"
        className="w-full rounded-compact-control"
      />
    </div>
  );
}
