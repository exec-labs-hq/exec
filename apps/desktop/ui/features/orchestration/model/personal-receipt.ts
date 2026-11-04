/** Native metadata proof only: no provider text or filesystem paths. */
export interface PersonalWorkerReceipt {
  generation: number;
  reportRevision: number | null;
  source: 'explicit' | 'fallback' | null;
  status: 'checking' | 'ready' | 'partly_finished' | 'finished_without_report';
  declaredArtifacts: number;
  resolvedArtifacts: number;
}
