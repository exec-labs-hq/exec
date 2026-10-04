import type { ReviewSeverity } from '../model/review-report.js';

/** How each severity reads: its word and, while the finding is open, its tone. */
export const SEVERITY: Record<ReviewSeverity, { label: string; tone: string }> = {
  high: { label: 'High', tone: 'text-danger' },
  medium: { label: 'Medium', tone: 'text-warning' },
  low: { label: 'Low', tone: 'text-muted-foreground' },
};
