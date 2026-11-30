import { BrowserChrome } from '../../../workspace/browser/public.js';

const noop = (): void => undefined;
const unavailable = (): Promise<boolean> => Promise.resolve(false);
const PROFILES = {
  profiles: null, active: null, pending: null, error: null, lastSync: null,
  switchTo: unavailable, create: unavailable, sync: unavailable, remove: unavailable,
};

/** Browser controls act as scenery while the page below them stays interactive. */
export function SceneBrowserChrome({ url, title, canGoBack = false }: {
  url: string; title: string; canGoBack?: boolean;
}): React.JSX.Element {
  return (
    <div aria-hidden="true" inert>
      <BrowserChrome
        state={{ url, title, loading: false, canGoBack, canGoForward: false }}
        onNavigate={noop} onBack={noop} onForward={noop} onReload={noop}
        inspectorActive={false} onToggleInspector={noop} onOpenDevTools={noop} onOpenSettings={noop}
        viewportPreset="responsive" onSelectViewportPreset={noop} profiles={PROFILES}
      />
    </div>
  );
}
