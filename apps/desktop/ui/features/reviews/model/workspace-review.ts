import type { HarnessInventoryItem, HarnessModel } from '../../../../../../packages/core/src/harness-host/protocol.js';
import type {
  WorkspaceReviewComment,
  WorkspaceReviewFindingGroup,
} from '../../../entities/workspace/model/review.js';
import type { WorkspaceReviewBatch } from './contracts.js';
import type { ReviewerChoice } from './reviewer-selection.js';

/** Per-user reviewer convenience state and native provider-consent projection. */
export interface ReviewPreferences {
  saved: ReviewerChoice[];
  remember: (choices: readonly ReviewerChoice[]) => void;
  hasConsent: (harnessId: string) => boolean;
  grantConsent: (harnessId: string) => Promise<void>;
}

export interface WorkspaceReview {
  batches: WorkspaceReviewBatch[];
  latest: WorkspaceReviewBatch | null;
  comments: WorkspaceReviewComment[];
  findings: WorkspaceReviewFindingGroup[];
  displayed: WorkspaceReviewBatch | null;
  runCommentCounts: Record<string, number>;
  current: WorkspaceReviewBatch | null;
  countsByPath: Record<string, number>;
  currentCommentCount: number;
  isReviewing: boolean;
  choices: ReviewerChoice[];
  setChoice: (index: number, next: ReviewerChoice) => void;
  addChoice: () => void;
  removeChoice: (index: number) => void;
  agents: HarnessInventoryItem[];
  modelsFor: (harnessId: string) => HarnessModel[];
  isValid: boolean;
  isSubmitting: boolean;
  isPreparing: boolean;
  error: string | null;
  refusal: 'secret_paths' | 'consent' | null;
  clearRefusal: () => void;
  submit: (options?: { secretsAcknowledged?: boolean }) => void;
  stop: () => void;
  secretShapedPaths: string[];
  flagSecretShapedPaths: (paths: readonly string[]) => void;
  preferences: ReviewPreferences;
}
