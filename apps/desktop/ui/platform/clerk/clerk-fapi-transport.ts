import { clerkFapiRequest } from "../tauri/auth.js";
import { createLogger } from '../logging/index.js';

const log = createLogger('auth');

/**
 * Clerk runs here in its native contract (`standardBrowser: false`,
 * `_is_native=1`, and an `Authorization` bearer client token). WebKit, however,
 * automatically attaches an `Origin` header to every cross-origin request the
 * webview makes, and Clerk's Frontend API rejects any request that carries both
 * `Origin` and `Authorization` with HTTP 400 `origin_authorization_headers_conflict`.
 * That breaks sign-in and, once a client token is cached, Clerk load itself.
 *
 * Tauri's WebKit view gives us no hook to drop `Origin`, and `tauri-plugin-http`
 * force-adds it too. So Clerk Frontend API requests are proxied through a narrow,
 * host-locked native command (`clerk_fapi_request`) backed by reqwest, which
 * sends only the headers we set - never `Origin`. Every other request keeps
 * using WebKit `fetch` untouched.
 */

const INSTALLED_MARKER = "__exec_clerk_fapi_transport__";
export const CLERK_AUTH_EPOCH_HEADER = 'X-Exec-Auth-Epoch';
export const CLERK_AUTH_LOGOUT_HEADER = 'X-Exec-Auth-Logout';

type FetchFn = typeof fetch;

/**
 * Decode the Clerk Frontend API host from a publishable key. Keys are
 * `pk_test_<base64>` / `pk_live_<base64>`, where the base64 payload is the
 * Frontend API host followed by a trailing `$`.
 */
export function clerkFrontendApiHost(publishableKey: string): string | null {
  const encoded = /^pk_(?:test|live)_(.+)$/.exec(publishableKey.trim())?.[1];
  if (!encoded) return null;
  try {
    const decoded = atob(encoded);
    if (!decoded.endsWith("$")) return null;
    const host = decoded.slice(0, -1);
    const probe = new URL(`https://${host}/`);
    return host.length > 0 && probe.host === host && probe.hostname === host
      ? host
      : null;
  } catch {
    return null;
  }
}

/** Absolute URL of a `fetch` argument, whether string, URL, or Request. */
export function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

/** Whether a request targets the Clerk Frontend API host exactly. */
export function isClerkFrontendApiRequest(url: string, fapiHost: string): boolean {
  try {
    return new URL(url).host === fapiHost;
  } catch {
    return false;
  }
}

/**
 * Perform one Clerk Frontend API request over the native reqwest bridge. A
 * `Request` is built first so Clerk's method, headers (including the
 * `Authorization` bearer), and body are read exactly as issued; the browser
 * drops the forbidden `Origin` header here, and reqwest never re-adds it.
 */
async function nativeFapiFetch(
  publishableKey: string,
  input: RequestInfo | URL,
  init: RequestInit | undefined,
): Promise<Response> {
  const request = new Request(input as RequestInfo, init);
  const epochHeader = request.headers.get(CLERK_AUTH_EPOCH_HEADER);
  if (epochHeader === null || !/^\d+$/.test(epochHeader) || !Number.isSafeInteger(Number(epochHeader))) {
    throw new Error("Sign-in changed while this request was being prepared. Try again.");
  }
  const authEpoch = Number(epochHeader);
  const logout = request.headers.get(CLERK_AUTH_LOGOUT_HEADER) === '1';
  request.headers.delete(CLERK_AUTH_EPOCH_HEADER);
  request.headers.delete(CLERK_AUTH_LOGOUT_HEADER);
  const headers: [string, string][] = [];
  request.headers.forEach((value, name) => headers.push([name, value]));
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  const body = hasBody ? await request.text() : null;

  const response = await clerkFapiRequest({
    method: request.method,
    url: request.url,
    publishableKey,
    authEpoch,
    logout,
    headers,
    body,
  });
  return new Response(response.body, {
    status: response.status,
    headers: response.headers,
  });
}

/**
 * Wrap the webview `fetch` so Clerk Frontend API requests travel over the native
 * reqwest bridge (no `Origin` header) while everything else keeps the standard
 * WebKit path. Idempotent, and a no-op outside the Tauri runtime so the
 * plain-browser dev harness keeps its normal fetch. Returns whether the native
 * transport was installed.
 */
export function installClerkFapiTransport(
  publishableKey: string,
  deps: {
    scope?: typeof globalThis;
    isNative?: boolean;
    nativeFetch?: FetchFn;
  } = {},
): boolean {
  const scope = deps.scope ?? globalThis;
  const isNative = deps.isNative ?? "__TAURI_INTERNALS__" in scope;
  if (!isNative) return false;
  if (Reflect.get(scope, INSTALLED_MARKER)) return true;

  const fapiHost = clerkFrontendApiHost(publishableKey);
  if (!fapiHost) {
    log.error('Could not derive the Clerk Frontend API host');
    return false;
  }

  const nativeFetch =
    deps.nativeFetch ??
    (((input: RequestInfo | URL, init?: RequestInit) =>
      nativeFapiFetch(publishableKey, input, init)) as FetchFn);
  const browserFetch = scope.fetch.bind(scope);
  scope.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    isClerkFrontendApiRequest(requestUrl(input), fapiHost)
      ? nativeFetch(input, init)
      : browserFetch(input, init)) as FetchFn;
  Reflect.set(scope, INSTALLED_MARKER, true);
  return true;
}
