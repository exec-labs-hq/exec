import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { restartExec } from '../../../platform/tauri/app.js';

export type OssStartupFailure = 'mode_mismatch' | 'startup_unavailable';

const COPY: Readonly<Record<OssStartupFailure, { title: string; description: string; summary: string }>> = {
  mode_mismatch: {
    title: 'Exec is set up two different ways',
    description: 'The app window and the rest of Exec disagree about self-hosted mode. Rebuild or relaunch Exec with the same EXEC_OSS_MODE value everywhere.',
    summary: 'This copy of Exec was started with mismatched settings.',
  },
  startup_unavailable: {
    title: "Exec couldn't finish starting",
    description: "Your local setup didn't answer in time. Restart Exec to try again.",
    summary: "Exec couldn't finish starting.",
  },
};

/**
 * Shown instead of a blank window when self-hosted startup cannot complete. A neutral line stays on
 * screen and the cause is projected into the toast layer with the one action that can help.
 */
export function OssStartupNotice({ failure }: { failure: OssStartupFailure }): React.JSX.Element {
  const copy = COPY[failure];
  return (
    <main
      className="grid h-full place-items-center px-6 text-center type-caption text-muted-foreground"
      data-testid="oss-startup-notice"
    >
      <p role="status">{copy.summary}</p>
      <ErrorNotice
        title={copy.title}
        description={copy.description}
        persistent
        action={{ label: 'Restart Exec', onClick: () => restartExec(), failureMessage: "Exec couldn't restart. Quit and open it again." }}
      />
    </main>
  );
}
