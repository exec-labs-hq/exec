import { useCallback, useMemo, useRef, useState } from 'react';

import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { StandaloneWindowFrame } from '../../../components/standalone-window/StandaloneWindowFrame.js';
import { showErrorToast } from '../../../components/toast.js';
import { studioPopoutReportTabChange, studioPopoutReturn } from '../../../platform/tauri/studio/popout.js';
import type { CanvasTabChange } from '../model/contracts.js';
import { applyTabChange, type CanvasPopoutPayload } from '../runtime/popout-payload.js';
import { useStudioWorkspace } from '../runtime/workspace-context.js';
import { usePopoutReturnRequests } from '../runtime/usePopoutReturnRequests.js';
import { CanvasView } from './CanvasView.js';
import { StudioWorkspaceProvider } from './StudioWorkspaceProvider.js';

const noop = (): void => {};
const hasFocus = (): boolean => document.hasFocus();

/**
 * Standalone Exec Canvas window face.
 *
 * Admits the popped-out canvas on its own - the console has already closed its
 * session - and reports renames and saves back to the console's tab. Returning
 * settles and closes the canvas here first, so the console can admit it again.
 */
export function StandaloneCanvasApp({ payload }: { payload: CanvasPopoutPayload }): React.JSX.Element {
  const [tab, setTab] = useState(payload.tab);
  const tabs = useMemo(() => [tab], [tab]);
  const onTabChange = useCallback((change: CanvasTabChange): void => {
    const { tabId: _tabId, ...fields } = change;
    setTab((current) => applyTabChange(current, fields));
    void studioPopoutReportTabChange(change).catch(() => {
      showErrorToast("Couldn't sync canvas tab changes. Try again.", 'canvas:tab-sync');
    });
  }, []);
  return (
    <StudioWorkspaceProvider
      tabs={tabs}
      accountKey={payload.accountKey}
      lifetimeKey={JSON.stringify([payload.accountKey, tab.threadId])}
      onTabChange={onTabChange}
    >
      <CanvasWindow tab={tab} />
    </StudioWorkspaceProvider>
  );
}

function CanvasWindow({ tab }: { tab: CanvasPopoutPayload['tab'] }): React.JSX.Element {
  const owner = useStudioWorkspace();
  const returning = useRef(false);
  const [returnError, setReturnError] = useState<string | null>(null);
  const returnToWorkspace = useCallback(async (): Promise<void> => {
    if (returning.current) return;
    returning.current = true;
    setReturnError(null);
    try {
      // A canvas that will not close stays here, with its recovery notice, rather than being lost.
      if (!(await owner.closeTab(tab.id))) return;
      await studioPopoutReturn();
    } catch {
      setReturnError("Canvas couldn't return to the workspace. Try again.");
    } finally {
      returning.current = false;
    }
  }, [owner, tab.id]);
  usePopoutReturnRequests(returnToWorkspace);
  return (
    <StandaloneWindowFrame title={tab.title} onReturn={() => void returnToWorkspace()}>
      <div className="flex h-full min-h-0 flex-col">
        {returnError && (
          <ErrorNotice
            title={returnError}
            action={{ label: 'Try again', onClick: returnToWorkspace }}
            onDismiss={() => setReturnError(null)}
          />
        )}
        <div className="min-h-0 flex-1">
          <CanvasView
            tab={tab}
            bottomInset={0}
            isVisible
            onActivate={noop}
            onClose={() => void returnToWorkspace()}
            isFocused={hasFocus}
          />
        </div>
      </div>
    </StandaloneWindowFrame>
  );
}
