import { SettingsButton } from '../../settings/public.js';
import type { ProcessingView } from '../model/processing-view.js';

export interface ProcessingActionsProps {
  view: ProcessingView;
  /** Names the chat in each button's accessible name, such as "Session abc". */
  subject: string;
  /** This chat's action is in flight. */
  busy: boolean;
  /** Another chat's action is in flight; only one runs at a time. */
  disabled: boolean;
  onProcess: () => void;
  onSkip: () => void;
  onOpen: (route: string) => void;
}

/** The buttons a chat's current state allows: follow a link, process, or skip. */
export function ProcessingActions({
  view, subject, busy, disabled, onProcess, onSkip, onOpen,
}: ProcessingActionsProps): React.JSX.Element {
  const { link } = view;
  const name = (label: string): string => `${label}: ${subject}`;
  return (
    <>
      {busy && <span role="status" className="type-caption text-muted-foreground">Updating...</span>}
      {link && (
        <SettingsButton
          label={link.label}
          ariaLabel={name(link.label)}
          disabled={disabled}
          onClick={() => onOpen(link.route)}
        />
      )}
      {view.process && (
        <SettingsButton label={view.process} ariaLabel={name(view.process)} disabled={disabled} onClick={onProcess} />
      )}
      {view.skip && (
        <SettingsButton label="Skip" ariaLabel={name('Skip')} variant="quiet" disabled={disabled} onClick={onSkip} />
      )}
    </>
  );
}
