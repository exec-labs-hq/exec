import { SettingsGroup, SettingsRow, SettingsSegmented } from '../../settings/public.js';
import type { FeedbackRating } from '../model/types.js';

export type PersonFeedbackChoice = Extract<FeedbackRating, 'helpful' | 'outdated'>;

export interface MemoryFeedbackProps {
  value: FeedbackRating | null;
  busy: boolean;
  onChange: (rating: PersonFeedbackChoice) => void;
}

const OPTIONS: ReadonlyArray<{ value: PersonFeedbackChoice; label: string }> = [
  { value: 'helpful', label: 'Helpful' },
  { value: 'outdated', label: 'Needs review' },
];

function description(value: FeedbackRating | null): string {
  if (value === 'helpful') return 'You marked this helpful. You can change this anytime.';
  if (value === 'outdated') return 'You flagged this for review. You can change this anytime.';
  return 'Your answer helps rank this memory for agents.';
}

/** A person's single, correctable rating for one memory. */
export function MemoryFeedback({ value, busy, onChange }: MemoryFeedbackProps): React.JSX.Element {
  return (
    <SettingsGroup title="Feedback">
      <SettingsRow
        title="Was this memory useful?"
        description={description(value)}
        control={
          <div aria-busy={busy} className={busy ? 'pointer-events-none opacity-70' : undefined}>
            <SettingsSegmented<PersonFeedbackChoice | 'none'>
              value={value === 'helpful' || value === 'outdated' ? value : 'none'}
              options={OPTIONS}
              onChange={(rating) => { if (rating !== 'none' && rating !== value) onChange(rating); }}
              ariaLabel="Memory feedback"
            />
          </div>
        }
      />
    </SettingsGroup>
  );
}
