import type { SemanticTokenTone } from '../../../components/SemanticToken.js';
import type { WorkerLiveness } from './contracts.js';

export function resolveWorkerLivenessToken(
  liveness: WorkerLiveness,
): { label: string; tone: SemanticTokenTone } {
  switch (liveness) {
    case 'ready':
      return { label: 'Done', tone: 'success' };
    case 'working':
      return { label: 'Working', tone: 'active' };
    case 'waiting_for_children':
      return { label: 'Waiting', tone: 'active' };
    case 'starting':
      return { label: 'Starting', tone: 'active' };
    case 'needs_parent':
      return { label: 'Needs you', tone: 'warning' };
    case 'stopping':
      return { label: 'Stopping', tone: 'warning' };
    case 'failed':
      return { label: 'Failed', tone: 'danger' };
    case 'queued':
      return { label: 'Queued', tone: 'neutral' };
    case 'quiet':
      return { label: 'Idle', tone: 'neutral' };
    case 'stopped':
      return { label: 'Stopped', tone: 'neutral' };
  }
}
