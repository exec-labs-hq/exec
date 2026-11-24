import { createContext, useContext, useState, type ReactNode } from 'react';
import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import type { PullRequestSnapshot } from '../../../../platform/tauri/git/pull-request-types.js';
import { resolvePullRequestHosting, safeProviderLink, safeCheckLink } from '../model/hosted-providers.js';
import { openExternalUrl } from '../../../../platform/tauri/window.js';
const ProviderContext = createContext(resolvePullRequestHosting(null));
export const usePullRequestProvider = () => useContext(ProviderContext);
export function PullRequestProvider({
  snapshot,
  children,
}: {
  snapshot: PullRequestSnapshot | null;
  children: ReactNode;
}): React.JSX.Element {
  return <ProviderContext.Provider value={resolvePullRequestHosting(snapshot)}>{children}</ProviderContext.Provider>;
}
export function ProviderLink({
  url,
  children,
  check = false,
  className,
  fallbackClassName,
}: {
  url: string;
  children: ReactNode;
  check?: boolean;
  className?: string;
  fallbackClassName?: string;
  errorClassName?: string;
}): React.JSX.Element {
  const { webBase } = usePullRequestProvider();
  const [failed, setFailed] = useState(false);
  return (check ? safeCheckLink(url) : safeProviderLink(url, webBase)) ? (
    <>
      <a
        className={className ?? 'text-primary underline underline-offset-2'}
        href={url}
        target="_blank"
        rel="noreferrer"
        onClick={(event) => {
          event.preventDefault();
          setFailed(false);
          void openExternalUrl(url).catch(() => setFailed(true));
        }}
      >
        {children}
      </a>
      {failed && (
        <ErrorNotice
          title="Couldn't open this link. Try again."
          onDismiss={() => setFailed(false)}
        />
      )}
    </>
  ) : (
    <span className={fallbackClassName}>{children}</span>
  );
}
