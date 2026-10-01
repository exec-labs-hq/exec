import { SettingsStatus } from '../../settings/public.js';
import type { CandidateRelation } from '../model/types.js';

const LABELS: Readonly<Record<CandidateRelation, string>> = {
  new: 'New',
  adds_detail: 'Adds to',
  replaces: 'Replaces',
  possible_duplicate: 'Possible duplicate',
};

export function RelationBadge({ relation }: { relation?: CandidateRelation | null }): React.JSX.Element | null {
  if (!relation) return null;
  return <SettingsStatus label={LABELS[relation]} tone={relation === 'possible_duplicate' ? 'attention' : 'neutral'} />;
}
