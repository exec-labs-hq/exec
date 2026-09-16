/** One repository's explicit local data-sharing state. */
export interface RepositorySharingStatus {
  repositoryId: string;
  mode: 'local_only' | 'share_for_improvement';
  policyId: string | null;
  effectiveAt: number | null;
}
