import { useCallback, useMemo, useRef, useState } from 'react';

import { StandaloneWindowFrame } from '../../../components/standalone-window/StandaloneWindowFrame.js';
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
    void studioPopoutReportTabChange(change).catch((error: unknown) => {
      console.error('[canvas] could not report a change to the workspace:', error);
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
  const returnToWorkspace = useCallback(async (): Promise<void> => {
    if (returning.current) return;
    returning.current = true;
    try {
      // A canvas that will not close stays here, with its recovery notice, rather than being lost.
      if (!(await owner.closeTab(tab.id))) return;
      await studioPopoutReturn();
    } catch (error) {
      console.error('[canvas] failed to return to the workspace:', error);
    } finally {
      returning.current = false;
    }
  }, [owner, tab.id]);
  usePopoutReturnRequests(returnToWorkspace);
  return (
    <StandaloneWindowFrame title={tab.title} onReturn={() => void returnToWorkspace()}>
      <CanvasView
        tab={tab}
        bottomInset={0}
        isVisible
        onActivate={noop}
        onClose={() => void returnToWorkspace()}
        isFocused={hasFocus}
      />
    </StandaloneWindowFrame>
  );
}
