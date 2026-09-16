import { expectTypeOf, test } from 'vitest';
import type {
  WorkspaceReviewComment,
  WorkspaceReviewFindingGroup,
} from '../review.js';
import { reviewWorkspaceComments } from '../../../../features/reviews/api.js';
import { groupWorkspaceReviewFindings } from '../../../../features/reviews/model/workspace-review-findings.js';

test('review API and grouping preserve workspace review DTOs', () => {
  expectTypeOf<Awaited<ReturnType<typeof reviewWorkspaceComments>>[number]>().toEqualTypeOf<WorkspaceReviewComment>();
  expectTypeOf<Parameters<typeof groupWorkspaceReviewFindings>[0][number]>().toEqualTypeOf<WorkspaceReviewComment>();
  expectTypeOf<ReturnType<typeof groupWorkspaceReviewFindings>[number]>().toEqualTypeOf<WorkspaceReviewFindingGroup>();
});
