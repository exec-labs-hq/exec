import { useCallback, useState } from 'react';

import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { StandaloneWindowFrame } from '../../../components/standalone-window/StandaloneWindowFrame.js';
import type { BrowserWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import { browserReattach } from '../../../platform/tauri/browser.js';
import { BrowserView } from './BrowserView.js';

interface StandaloneBrowserAppProps {
  /** The workspace tab's webview label; the page is moved here, not reloaded. */
  webviewLabel: string;
  initialUrl: string;
}

/**
 * Standalone Exec Browser window face.
 *
 * Hosts a workspace browser tab's own webview, moved here unchanged, under a
 * title bar matching the console. Back (or the window's close button) moves
 * the page back into its workspace pane.
 */
export function StandaloneBrowserApp({
  webviewLabel,
  initialUrl,
}: StandaloneBrowserAppProps): React.JSX.Element {
  const [tab] = useState<BrowserWorkspaceTab>(() => ({
    id: `standalone-${webviewLabel}`,
    kind: 'browser',
    title: initialUrl || 'about:blank',
    // Empty when the tab has no page yet, so the window opens on the start page.
    url: initialUrl,
    webviewLabel,
  }));

  const [returnError, setReturnError] = useState<string | null>(null);

  const handleReturnToWorkspace = useCallback((): void => {
    setReturnError(null);
    void browserReattach(webviewLabel).catch((err) => {
      console.error('[browser] failed to return to workspace:', err);
      setReturnError("Couldn't return this tab to Exec Console. Try again.");
    });
  }, [webviewLabel]);

  return (
    <StandaloneWindowFrame title="Exec Browser" onReturn={handleReturnToWorkspace}>
      {returnError && (
        <ErrorNotice
          title="Couldn't return browser tab"
          description={returnError}
          action={{ label: 'Try again', onClick: handleReturnToWorkspace }}
          onDismiss={() => setReturnError(null)}
        />
      )}
      <BrowserView tab={tab} isStandalone />
    </StandaloneWindowFrame>
  );
}
