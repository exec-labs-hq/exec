import { Avatar } from '@astryxdesign/core/Avatar';

import type { PlanComment } from '../../../model/contracts.js';
import { relativeAgeIso } from '../../../model/status.js';
import { PlanCommentBody } from './PlanCommentBody.js';

/** A reply is always rendered one level below its root comment. */
export function PlanCommentReply({
  comment,
  name,
}: {
  comment: PlanComment;
  name: string;
}): React.JSX.Element {
  return (
    <div>
      <div className="flex items-center gap-1.5">
        <Avatar name={name} size={16} />
        <span className="min-w-0 truncate type-micro font-medium text-foreground">{name}</span>
        <span className="shrink-0 type-micro tabular-nums text-muted-foreground">
          {relativeAgeIso(comment.createdAt)}
        </span>
      </div>
      <PlanCommentBody body={comment.body} />
    </div>
  );
}
