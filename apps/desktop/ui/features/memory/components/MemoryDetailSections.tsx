import type { MemoryDetail, FeedbackRating } from '../model/types.js';
import { SettingsButton, SettingsGroup, SettingsRow, SettingsStatus } from '../../settings/public.js';
import { EvidenceList } from './EvidenceList.js';
import { MemoryFeedback, type PersonFeedbackChoice } from './MemoryFeedback.js';
import { MemoryHistory } from './MemoryHistory.js';
import { MemoryLines } from './MemoryLines.js';
import { MemoryLocationRows } from './MemoryLocationRows.js';

interface Props {
  data: MemoryDetail; scopeLabel: string; userImageUrl?: string | null;
  feedback: FeedbackRating | null; feedbackBusy: boolean; disabled: boolean;
  onFeedback: (rating: PersonFeedbackChoice) => void;
  onArchive: () => void; onOpenTrajectory: (id: string) => void;
}

export function MemoryDetailSections({ data, scopeLabel, userImageUrl, feedback, feedbackBusy, disabled, onFeedback, onArchive, onOpenTrajectory }: Props): React.JSX.Element {
  const { memory, events, evidence } = data;
  return (
    <>
      <SettingsGroup title="Details">
        <SettingsRow title="Scope" control={<SettingsStatus label={scopeLabel} tone="neutral" />} />
        <SettingsRow title="Labels" control={<MemoryLines lines={memory.labels} emptyLabel="None" />} />
        {memory.applies_when && <SettingsRow title="Applies when" control={<span className="type-caption text-foreground">{memory.applies_when}</span>} />}
        <SettingsRow title="References" control={<MemoryLines lines={memory.refs} emptyLabel="None" />} />
        <MemoryLocationRows path={memory.path} />
      </SettingsGroup>
      {events.length > 0 && <SettingsGroup title="History"><MemoryHistory events={events} userImageUrl={userImageUrl} /></SettingsGroup>}
      <EvidenceList evidence={evidence} onOpenTrajectory={onOpenTrajectory} />
      {memory.status !== 'archived' && <>
        <MemoryFeedback value={feedback} busy={feedbackBusy} onChange={onFeedback} />
        {memory.status !== 'superseded' && <SettingsGroup title="Manage">
          <SettingsRow title="Archive memory" description="Agents stop seeing it."
            control={<SettingsButton label="Archive" variant="primary" disabled={disabled} onClick={onArchive} />} />
        </SettingsGroup>}
      </>}
    </>
  );
}
