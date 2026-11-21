import { useCallback, useState } from 'react';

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

  const handleReturnToWorkspace = useCallback((): void => {
    void browserReattach(webviewLabel).catch((err) => {
      console.error('[browser] failed to return to workspace:', err);
    });
  }, [webviewLabel]);

  return (
    <StandaloneWindowFrame title="Exec Browser" onReturn={handleReturnToWorkspace}>
      <BrowserView tab={tab} isStandalone />
    </StandaloneWindowFrame>
  );
}
