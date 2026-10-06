import { Clerk } from "@clerk/clerk-js";
import type { ClerkProviderProps as ReactClerkProviderProps } from "@clerk/react";
import { InternalClerkProvider } from "@clerk/react/internal";
import { ALLOWED_PROTOCOLS } from "@clerk/shared/internal/clerk-js/windowNavigate";
import { loadClerkUIScript } from "@clerk/shared/loadClerkJsScript";
import type { ReactNode } from "react";
import { CLERK_CLIENT_TOKEN_KEY } from "../../platform/clerk/clerk-desktop-bridge.js";
import { getClerkAuthEpoch } from '../../platform/tauri/auth.js';
import { clerkLogoutCredential } from '../../platform/clerk/clerk-sign-out.js';
import { CLERK_AUTH_EPOCH_HEADER, CLERK_AUTH_LOGOUT_HEADER } from '../../platform/clerk/clerk-fapi-transport.js';
import { ClerkStorageNotice } from '../../platform/clerk/ClerkStorageNotice.js';

type TauriClerkProviderProps = Omit<
  ReactClerkProviderProps,
  | "Clerk"
  | "children"
  | "publishableKey"
  | "standardBrowser"
  | "ui"
  | "__internal_oauthTransport"
> & {
  children: ReactNode;
  publishableKey: string;
  __internal_clerkUIUrl?: string;
  __internal_clerkUIVersion?: string;
};

type ClerkUiOptions = Pick<
  TauriClerkProviderProps,
  | "proxyUrl"
  | "domain"
  | "nonce"
  | "__internal_clerkUIUrl"
  | "__internal_clerkUIVersion"
>;

let cachedClerk:
  | { publishableKey: string; instance: InstanceType<typeof Clerk> }
  | undefined;
let cachedClerkUi:
  | { publishableKey: string; promise: Promise<NonNullable<typeof window.__internal_ClerkUICtor>> }
  | undefined;

function createClerkInstance(
  publishableKey: string,
): InstanceType<typeof Clerk> {
  if (cachedClerk?.publishableKey === publishableKey) {
    return cachedClerk.instance;
  }

  const clerk = new Clerk(publishableKey);
  clerk.__internal_onBeforeRequest(async (request) => {
    request.credentials = "omit";
    request.url?.searchParams.set("_is_native", "1");
    const authEpoch = await getClerkAuthEpoch();
    const logoutToken = request.url ? clerkLogoutCredential(request.method ?? 'GET', request.url) : null;
    const token = logoutToken ?? await window.__exec_clerk_desktop?.tokenCache.getToken(
      CLERK_CLIENT_TOKEN_KEY,
    );
    const headers = new Headers(request.headers);
    headers.set(CLERK_AUTH_EPOCH_HEADER, String(authEpoch));
    if (logoutToken) headers.set(CLERK_AUTH_LOGOUT_HEADER, '1');
    if (token) {
      headers.set("Authorization", `Bearer ${token}`);
    }
    request.headers = headers;
  });

  cachedClerk = { publishableKey, instance: clerk };
  return clerk;
}

function loadClerkUi(
  publishableKey: string,
  props: ClerkUiOptions,
): Promise<NonNullable<typeof window.__internal_ClerkUICtor>> {
  if (cachedClerkUi?.publishableKey === publishableKey) {
    return cachedClerkUi.promise;
  }
  const promise = loadClerkUIScript({
    publishableKey,
    proxyUrl: typeof props.proxyUrl === "string" ? props.proxyUrl : undefined,
    domain: typeof props.domain === "string" ? props.domain : undefined,
    nonce: props.nonce,
    __internal_clerkUIUrl: props.__internal_clerkUIUrl,
    __internal_clerkUIVersion: props.__internal_clerkUIVersion,
  }).then(() => {
    if (!window.__internal_ClerkUICtor) {
      throw new Error("Clerk UI could not be loaded");
    }
    return window.__internal_ClerkUICtor;
  });
  cachedClerkUi = { publishableKey, promise };
  return promise;
}

function oauthTransport() {
  const bridge = window.__exec_clerk_desktop?.oauthTransport;
  if (!bridge) return undefined;
  return {
    getRedirectUrl: bridge.getRedirectUrl,
    open: (url: URL) => bridge.open(url.href),
  };
}

function defaultAllowedRedirectProtocols(): string[] | undefined {
  const protocol = window.location?.protocol;
  if (!protocol || ALLOWED_PROTOCOLS.includes(protocol) || protocol === "file:") {
    return undefined;
  }
  return [protocol];
}

/**
 * Clerk's native desktop request contract adapted to Tauri.
 *
 * Browser cookies are intentionally disabled. Clerk's opaque client token and
 * external OAuth transport are supplied by the narrow native bridge instead.
 */
export function TauriClerkProvider({
  children,
  publishableKey,
  allowedRedirectProtocols,
  ...props
}: TauriClerkProviderProps): React.JSX.Element {
  return (
    <InternalClerkProvider
      {...props}
      Clerk={createClerkInstance(publishableKey)}
      __internal_oauthTransport={oauthTransport()}
      allowedRedirectProtocols={
        allowedRedirectProtocols ?? defaultAllowedRedirectProtocols()
      }
      publishableKey={publishableKey}
      standardBrowser={false}
      ui={{ ClerkUI: loadClerkUi(publishableKey, props) }}
    >
      <ClerkStorageNotice />
      {children}
    </InternalClerkProvider>
  );
}
