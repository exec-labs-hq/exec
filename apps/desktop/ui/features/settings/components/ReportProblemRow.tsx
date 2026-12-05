import { useEffect, useRef, useState } from 'react';

import { showErrorToast, showInfoToast } from '../../../components/toast.js';
import { createLogger } from '../../../platform/logging/index.js';
import { isServiceError } from '../../../platform/tauri/client.js';
import { exportDiagnostics, type DiagnosticsExport } from '../../../platform/tauri/diagnostics.js';
import { openExternalUrl } from '../../../platform/tauri/window.js';
import { SettingsButton, SettingsRow } from '../primitives/public.js';

const TOAST_ID = 'report-problem';
const log = createLogger('problem-report');
const SHARE_COPY = 'Attaching uploads the file to GitHub immediately. Anyone with the link can access public attachments. Submit publishes the issue.';
const EXPORT_FAILURES = {
  busy: 'A report is already being prepared.',
  downloads_unavailable: "Exec couldn't find Downloads.",
  host_unresponsive: 'Exec took too long to prepare the report.',
  forbidden: 'Open this action from Exec Console.',
  save_failed: "Exec couldn't save the diagnostics file.",
} as const;

function exportFailure(reason: unknown): string {
  if (isServiceError(reason) && Object.hasOwn(EXPORT_FAILURES, reason.code)) {
    return EXPORT_FAILURES[reason.code as keyof typeof EXPORT_FAILURES];
  }
  return "Exec couldn't prepare the report.";
}

export function ReportProblemRow(): React.JSX.Element {
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const run = async (action: () => Promise<void>): Promise<void> => {
    if (!mounted.current || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      await action();
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  const openIssue = async (saved: DiagnosticsExport): Promise<void> => {
    if (!mounted.current) return;
    try {
      await openExternalUrl(saved.issueUrl);
      log.debug('opened GitHub issue form');
      if (mounted.current) {
        showInfoToast('Opened GitHub and saved ' + saved.fileName + ' in Downloads. ' + SHARE_COPY, TOAST_ID);
      }
    } catch {
      log.warn('could not open GitHub issue form', { code: 'browser_open_failed' });
      if (mounted.current) {
        showErrorToast("Exec couldn't open GitHub.", {
          description: 'Your diagnostics are saved as ' + saved.fileName + ' in Downloads.',
          uniqueID: TOAST_ID,
          action: { label: 'Try again', onClick: () => run(() => openIssue(saved)) },
        });
      }
    }
  };

  const report = (): Promise<void> => run(async () => {
    let saved: DiagnosticsExport;
    try {
      saved = await exportDiagnostics();
    } catch (reason) {
      if (mounted.current) {
        showErrorToast(exportFailure(reason), {
          uniqueID: TOAST_ID,
          action: { label: 'Try again', onClick: report },
        });
      }
      return;
    }
    await openIssue(saved);
  });

  return (
    <SettingsRow
      title="Report a problem"
      description={'Opens GitHub with basic version details and saves a diagnostics zip in Downloads. ' + SHARE_COPY}
      control={<SettingsButton label="Report a problem" ariaLabel="Report a problem" busy={busy} busyLabel="Preparing" onClick={() => void report()} />}
    />
  );
}
