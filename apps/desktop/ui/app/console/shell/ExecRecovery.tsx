import { ErrorNotice } from '../../../components/ErrorNotice.js';

interface ExecRecoveryProps {
  state: 'recovering' | 'unavailable' | 'incompatible';
  message: string;
  onRestart: () => Promise<void>;
  onQuit: () => Promise<void>;
}

/** The application-level recovery actions after core-dependent work cannot run. */
export function ExecRecovery({ state, message, onRestart, onQuit }: ExecRecoveryProps): React.JSX.Element {
  const recovering = state === 'recovering';
  const incompatible = state === 'incompatible';
  return (
    <ErrorNotice
      placement="inline"
      className="w-full max-w-[400px] shadow-panel"
      status={recovering ? 'info' : 'error'}
      title={recovering ? 'Exec is reconnecting.' : incompatible ? 'Update Exec to continue' : 'Exec needs to restart.'}
      description={incompatible ? 'Install the latest version of Exec, then reopen it to continue.' : message}
      action={incompatible ? { label: 'Quit Exec', onClick: onQuit,
        failureMessage: "Exec couldn't quit. Try again." } : !recovering ? { label: 'Restart Exec', onClick: onRestart,
        failureMessage: "Exec couldn't restart. Try again, or quit Exec and reopen it." } : undefined}
      secondaryAction={!recovering && !incompatible ? { label: 'Quit Exec', onClick: onQuit,
        failureMessage: "Exec couldn't quit. Try again." } : undefined}
    />
  );
}
