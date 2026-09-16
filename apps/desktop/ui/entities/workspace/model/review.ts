/** One immutable finding. Title and body are bounded plain text. */
export interface WorkspaceReviewComment {
  id: string;
  runId: string;
  path: string | null;
  startLine: number | null;
  endLine: number | null;
  severity: 'low' | 'med' | 'high';
  title: string;
  body: string;
  harnessId: string;
  modelId: string;
}

/** Presentation-only consensus groups for one workspace review batch. */
export interface WorkspaceReviewFindingGroup {
  /** Stable for the same reports regardless of their display order. */
  id: string;
  /** The intact reports that corroborate this one displayed finding. */
  reports: WorkspaceReviewComment[];
  /** The first report in the store's stable order opens the captured source. */
  representative: WorkspaceReviewComment;
  path: string | null;
  startLine: number | null;
  endLine: number | null;
  /** The highest severity assigned by any corroborating reviewer. */
  severity: WorkspaceReviewComment['severity'];
}
