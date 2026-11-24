import { useCallback, useEffect, useRef, useState } from 'react';

import type { BrowserWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import { BrowserChrome } from './components/BrowserChrome.js';
import { DetachedWindowPane } from '../../../components/standalone-window/DetachedWindowPane.js';
import { showErrorToast } from '../../../components/toast.js';
import { BrowserInspectorBar } from './components/BrowserInspectorBar.js';
import { BrowserStartPage } from './components/BrowserStartPage.js';
import { PasswordButton } from './components/PasswordButton.js';
import { buildInspectorScript } from './model/inspector-script.js';
import { VIEWPORT_PRESETS, type ViewportPreset } from './model/types.js';
import { useBrowserProfiles } from './runtime/useBrowserProfiles.js';
import { useBrowserSurface } from './runtime/useBrowserSurface.js';
import {
  browserDetach,
  browserEval,
  browserOpenDevTools,
  browserReattach,
} from '../../../platform/tauri/browser.js';

interface BrowserViewProps {
  tab: BrowserWorkspaceTab;
  onOpenSettings?: () => void;
  onNewProfile?: () => void;
  /** The page the tab is on changed (address or title). */
  onPageChange?: (page: { url: string; title: string }) => void;
  isStandalone?: boolean;
  /** False while the panel holding this tab is hidden. Defaults to shown, as project tabs are. */
  isVisible?: boolean;
  /**
   * A Personal Task's page. Hiding or switching away keeps its native page and in-page state, and
   * only `releaseTaskBrowserPages` (Task close or teardown) releases it. A page that closed is not
   * recreated here. Never set for project tabs, and unrelated to `tab.agentOwned`.
   */
  taskPage?: boolean;
}

/**
 * The built-in browser tab.
 *
 * Combines the native child webview with Exec toolbar controls, in-page element
 * inspector ("Grab page element"), native detachable WebKit developer console,
 * and responsive/device viewport presets. Cookie import lives in Browser settings.
 */
export function BrowserView(props: BrowserViewProps): React.JSX.Element {
  return props.tab.detached && !props.isStandalone
    ? <DetachedBrowserView tab={props.tab} />
    : <AttachedBrowserView {...props} />;
}

/** The pane of a tab whose page is in its own window. */
function DetachedBrowserView({ tab }: { tab: BrowserWorkspaceTab }): React.JSX.Element {
  return (
    <DetachedWindowPane
      detail={tab.url}
      onReturn={() => {
        void browserReattach(tab.webviewLabel).catch((err) => {
          console.error('[browser] failed to bring the browser back:', err);
          showErrorToast("Couldn't bring the browser tab back. Try again.", 'browser:reattach');
        });
      }}
    />
  );
}

function AttachedBrowserView({
  tab,
  onOpenSettings,
  onNewProfile,
  onPageChange,
  isStandalone = false,
  isVisible = true,
  taskPage = false,
}: BrowserViewProps): React.JSX.Element {
  const surface = useBrowserSurface(tab.webviewLabel, tab.url, tab.agentOwned === true, isVisible, taskPage);
  const profiles = useBrowserProfiles();
  const [inspectorActive, setInspectorActive] = useState(false);
  const [viewportPreset, setViewportPreset] = useState<ViewportPreset>('responsive');

  // A ref, so a new callback identity each render never re-reports the page.
  const onPageChangeRef = useRef(onPageChange);
  onPageChangeRef.current = onPageChange;
  useEffect(() => {
    if (surface.state.url) {
      onPageChangeRef.current?.({ url: surface.state.url, title: surface.state.title });
    }
  }, [surface.state.url, surface.state.title]);

  // Grabbing elements, the console, and a window of its own all need a page.
  const toggleInspector = useCallback((): void => {
    if (!surface.opened) return;
    const next = !inspectorActive;
    setInspectorActive(next);
    const script = next
      ? buildInspectorScript()
      : '(() => { if (window.__exec_inspector_teardown) window.__exec_inspector_teardown(); })()';
    void browserEval(tab.webviewLabel, script).catch(() => {
      setInspectorActive(!next);
      showErrorToast("Couldn't toggle element inspector. Try again.", 'browser:inspector');
    });
  }, [inspectorActive, surface.opened, tab.webviewLabel]);

  const cancelInspector = useCallback((): void => {
    setInspectorActive(false);
    void browserEval(
      tab.webviewLabel,
      '(() => { if (window.__exec_inspector_teardown) window.__exec_inspector_teardown(); })()',
    ).catch(() => {});
  }, [tab.webviewLabel]);

  const openDevTools = useCallback((): void => {
    if (!surface.opened) return;
    void browserOpenDevTools(tab.webviewLabel).catch((err) => {
      console.error('[browser] failed to open native devtools console:', err);
      showErrorToast("Couldn't open developer tools. Try again.", 'browser:devtools');
    });
  }, [surface.opened, tab.webviewLabel]);

  const moveBrowserToSeparateWindow = useCallback((): void => {
    void browserDetach(tab.webviewLabel, tab.url).catch((err) => {
      console.error('[browser] failed to move browser view to separate window:', err);
      showErrorToast("Couldn't move tab to a separate window. Try again.", 'browser:detach');
    });
  }, [tab.webviewLabel, tab.url]);

  const activeDimensions = VIEWPORT_PRESETS[viewportPreset];
  const isConstrained = activeDimensions.width !== null;

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      {/* Top Chrome Toolbar */}
      <BrowserChrome
        state={surface.state}
        onNavigate={surface.navigate}
        onBack={surface.back}
        onForward={surface.forward}
        onReload={surface.reload}
        inspectorActive={inspectorActive}
        onToggleInspector={toggleInspector}
        onOpenDevTools={openDevTools}
        onOpenWindow={isStandalone || !surface.opened ? undefined : moveBrowserToSeparateWindow}
        onOpenSettings={() => onOpenSettings?.()}
        onNewProfile={onNewProfile ? () => onNewProfile() : onOpenSettings ? () => onOpenSettings() : undefined}
        viewportPreset={viewportPreset}
        onSelectViewportPreset={setViewportPreset}
        isStandalone={isStandalone}
        addressAccessory={(
          <PasswordButton label={tab.webviewLabel} url={surface.state.url} onManage={() => onOpenSettings?.()} />
        )}
        profiles={profiles}
      />

      {/* Element Inspector Instruction Bar */}
      {inspectorActive && (
        <BrowserInspectorBar onCancel={cancelInspector} />
      )}

      {/* Main Viewport Container */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <div
          className={`flex min-h-0 flex-1 items-center justify-center overflow-auto ${
            isConstrained ? 'bg-muted/20 p-4' : ''
          }`}
        >
          <div
            style={
              isConstrained && activeDimensions.width && activeDimensions.height
                ? {
                    width: `${activeDimensions.width}px`,
                    height: `${activeDimensions.height}px`,
                    maxWidth: '100%',
                    maxHeight: '100%',
                  }
                : undefined
            }
            className={`min-h-0 ${
              isConstrained
                ? 'overflow-hidden rounded-card border border-border shadow-panel'
                : 'h-full w-full flex-1'
            }`}
          >
            <div ref={surface.holeRef} className="relative h-full w-full">
              {!surface.opened && surface.unavailable && (
                <p role="status" className="flex h-full items-center justify-center px-6 text-center type-caption text-muted-foreground">
                  This page closed. Open it again from the Task&apos;s resources.
                </p>
              )}
              {!surface.opened && !surface.unavailable && <BrowserStartPage profile={profiles.active} />}
              {surface.freeze.snapshot && (
                <img
                  src={surface.freeze.snapshot}
                  alt=""
                  aria-hidden="true"
                  draggable={false}
                  onLoad={surface.freeze.onSnapshotShown}
                  onError={surface.freeze.onSnapshotShown}
                  className="pointer-events-none absolute inset-0 size-full select-none"
                />
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
