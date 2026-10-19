import type { SemanticTokenTone } from '../../../components/SemanticToken.js';
import type { SettingsStatusTone } from '../../settings/public.js';

export function resolveTrajectoryTokenTone(
  tone: SettingsStatusTone,
  label?: string,
): SemanticTokenTone {
  const normalized = label?.trim().toLowerCase();
  if (normalized === 'reviewed' || normalized === 'succeeded' || normalized === 'completed') {
    return 'success';
  }
  if (normalized === 'running') {
    return 'warning';
  }
  if (normalized === 'failed' || normalized === 'error') {
    return 'danger';
  }
  if (
    normalized === 'ended' ||
    normalized === 'stopped' ||
    normalized === 'queued' ||
    normalized === 'partial' ||
    normalized === 'metadata' ||
    normalized === 'skipped'
  ) {
    return 'neutral';
  }
  switch (tone) {
    case 'success':
      return 'success';
    case 'attention':
      return 'warning';
    case 'danger':
      return 'danger';
    case 'neutral':
      return 'neutral';
  }
}
