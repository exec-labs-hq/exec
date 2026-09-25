import { useEffect, useState } from 'react';

import { browserMcpStatus } from '../../../../platform/tauri/browser.js';
import { SettingsGroup, SettingsRow, SettingsStatus } from '../../primitives/public.js';
import { managedBrowserControlState, terminalBrowserControlState } from '../model/browser-control.js';

/** Displays an agent's browser-control route without inferring capability. */
export function ManagedBrowserControlStatus({ harnessId }: { harnessId: string }): React.JSX.Element {
  const [available, setAvailable] = useState<boolean | null>(null);

  useEffect(() => {
    let current = true;
    void browserMcpStatus()
      .then((status) => { if (current) setAvailable(status.available); })
      .catch(() => { if (current) setAvailable(false); });
    return () => { current = false; };
  }, []);

  return <BrowserControlRow {...managedBrowserControlState(harnessId, available)} />;
}

/** Displays status only for terminal agents with a verified injection route. */
export function TerminalBrowserControlStatus({ harnessId }: { harnessId: string }): React.JSX.Element {
  const [available, setAvailable] = useState<boolean | null>(null);

  useEffect(() => {
    let current = true;
    void browserMcpStatus()
      .then((status) => {
        if (current) {
          const isCursor = harnessId === 'terminal:curated:cursor';
          setAvailable(isCursor ? status.terminalCursorAvailable : status.available);
        }
      })
      .catch(() => { if (current) setAvailable(false); });
    return () => { current = false; };
  }, [harnessId]);

  return <BrowserControlRow {...terminalBrowserControlState(harnessId, available)} />;
}

function BrowserControlRow({
  label,
  tone,
  description,
}: ReturnType<typeof managedBrowserControlState>): React.JSX.Element {
  return (
    <SettingsGroup title="Browser control" labelledBy="agent-browser-control-heading">
      <SettingsRow
        title="Built-in browser"
        description={description}
        control={<SettingsStatus label={label} tone={tone} />}
      />
    </SettingsGroup>
  );
}
