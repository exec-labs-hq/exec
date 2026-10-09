import { SettingsStatus } from '../../settings/public.js';
import type { CandidateRelation } from '../model/types.js';

const LABELS: Readonly<Record<CandidateRelation, string>> = {
  new: 'New',
  adds_detail: 'Adds to',
  replaces: 'Replaces',
};

/** An unrecognised relation is left out rather than failing the row. */
export function RelationBadge({ relation }: { relation: CandidateRelation }): React.JSX.Element | null {
  const label = LABELS[relation];
  return label ? <SettingsStatus label={label} tone="neutral" /> : null;
}
