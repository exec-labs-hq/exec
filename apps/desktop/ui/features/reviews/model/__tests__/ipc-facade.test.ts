import { expectTypeOf, test } from 'vitest';
import type {
  ReviewChanged,
  ReviewOperationStatus,
  ReviewerSelection,
  WorkspaceReviewBatch,
  WorkspaceReviewFindingView,
  WorkspaceReviewRun,
} from '../contracts.js';
import {
  onReviewChanged,
  reviewListWorkspaceBatches,
  reviewOperationStatus,
  reviewStartWorkspaceBatch,
  reviewWorkspaceFindingView,
} from '../../api.js';

test('typed Review API preserves Review DTO identities', () => {
  expectTypeOf<Parameters<typeof reviewStartWorkspaceBatch>[0]['reviewers'][number]>().toEqualTypeOf<ReviewerSelection>();
  expectTypeOf<Awaited<ReturnType<typeof reviewOperationStatus>>>().toEqualTypeOf<ReviewOperationStatus | null>();
  expectTypeOf<Awaited<ReturnType<typeof reviewListWorkspaceBatches>>[number]>().toEqualTypeOf<WorkspaceReviewBatch>();
  expectTypeOf<WorkspaceReviewBatch['runs'][number]>().toEqualTypeOf<WorkspaceReviewRun>();
  expectTypeOf<Awaited<ReturnType<typeof reviewWorkspaceFindingView>>>().toEqualTypeOf<WorkspaceReviewFindingView>();
  expectTypeOf<Parameters<Parameters<typeof onReviewChanged>[0]>[0]>().toEqualTypeOf<ReviewChanged>();
});
