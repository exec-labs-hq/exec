/** Descriptor authority only: an id to look up natively, never a path or URL. */
export interface PersonalResource {
  resourceId: string;
  kind: 'file' | 'document' | 'artifact' | 'canvas' | 'browser';
  surface?: 'editor';
  title: string;
  version: string;
  state: 'saved' | 'draft';
}

/** Native metadata proof only: no provider text or filesystem paths. */
export interface PersonalWorkerReceipt {
  generation: number;
  reportRevision: number | null;
  source: 'explicit' | 'fallback' | null;
  status: 'checking' | 'ready' | 'partly_finished' | 'finished_without_report';
  declaredArtifacts: number;
  resolvedArtifacts: number;
  /** Resolved results plus manifests the worker's own declared file points into. */
  resources?: PersonalResource[];
  /** Bounded display names of declared results that did not resolve. */
  missingArtifacts?: string[];
}
