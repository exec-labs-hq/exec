import assert from "node:assert/strict";
import test from "node:test";

import {
  clerkFrontendApiHost,
  installClerkFapiTransport,
  isClerkFrontendApiRequest,
  requestUrl,
} from "../ui/platform/clerk/clerk-fapi-transport.js";

const DEV_PUBLISHABLE_KEY =
  "pk_" + "test_cHJvdWQtcmF5LTYwLmNsZXJrLmFjY291bnRzLmRldiQ";
const FAPI_HOST = "proud-ray-60.clerk.accounts.dev";

test("Clerk Frontend API host decodes from the publishable key", () => {
  assert.equal(clerkFrontendApiHost(DEV_PUBLISHABLE_KEY), FAPI_HOST);
  assert.equal(clerkFrontendApiHost("pk_" + "live_" + btoa("clerk.exec.com$")), "clerk.exec.com");
  assert.equal(clerkFrontendApiHost("pk_" + "live_" + btoa("clerk.exec.com")), null);
  assert.equal(clerkFrontendApiHost("pk_" + "live_" + btoa("clerk.exec.com/path$")), null);
  assert.equal(clerkFrontendApiHost("not-a-key"), null);
  assert.equal(clerkFrontendApiHost(""), null);
});

test("only exact Frontend API host requests are matched", () => {
  assert.equal(isClerkFrontendApiRequest(`https://${FAPI_HOST}/v1/client`, FAPI_HOST), true);
  assert.equal(isClerkFrontendApiRequest(`https://${FAPI_HOST}/v1/client/sign_ins`, FAPI_HOST), true);
  assert.equal(isClerkFrontendApiRequest("https://evil.example/", FAPI_HOST), false);
  assert.equal(
    isClerkFrontendApiRequest(`https://${FAPI_HOST}.evil.example/`, FAPI_HOST),
    false,
  );
  assert.equal(isClerkFrontendApiRequest("not a url", FAPI_HOST), false);
});

test("requestUrl reads string, URL, and Request inputs", () => {
  assert.equal(requestUrl("https://a.example/x"), "https://a.example/x");
  assert.equal(requestUrl(new URL("https://a.example/x")), "https://a.example/x");
  assert.equal(requestUrl(new Request("https://a.example/x")), "https://a.example/x");
});

test("Frontend API requests use the native transport; everything else keeps WebKit fetch", async () => {
  const nativeCalls: string[] = [];
  const browserCalls: string[] = [];
  const scope = {
    __TAURI_INTERNALS__: {},
    fetch: (input: RequestInfo | URL) => {
      browserCalls.push(requestUrl(input));
      return Promise.resolve(new Response("browser"));
    },
  } as unknown as typeof globalThis;

  const installed = installClerkFapiTransport(DEV_PUBLISHABLE_KEY, {
    scope,
    nativeFetch: ((input: RequestInfo | URL) => {
      nativeCalls.push(requestUrl(input));
      return Promise.resolve(new Response("native"));
    }) as typeof fetch,
  });
  assert.equal(installed, true);

  await scope.fetch(`https://${FAPI_HOST}/v1/client/sign_ins`);
  await scope.fetch("https://cdn.example/asset.js");

  assert.deepEqual(nativeCalls, [`https://${FAPI_HOST}/v1/client/sign_ins`]);
  assert.deepEqual(browserCalls, ["https://cdn.example/asset.js"]);
});

test("the transport is a no-op outside the Tauri runtime", () => {
  const scope = {
    fetch: () => Promise.resolve(new Response("browser")),
  } as unknown as typeof globalThis;
  const originalFetch = scope.fetch;

  const installed = installClerkFapiTransport(DEV_PUBLISHABLE_KEY, { scope });

  assert.equal(installed, false);
  assert.equal(scope.fetch, originalFetch, "WebKit fetch must be untouched");
});

test("installation is idempotent under StrictMode and HMR re-runs", () => {
  const scope = {
    __TAURI_INTERNALS__: {},
    fetch: () => Promise.resolve(new Response("browser")),
  } as unknown as typeof globalThis;
  const nativeFetch = (() => Promise.resolve(new Response("native"))) as typeof fetch;

  assert.equal(installClerkFapiTransport(DEV_PUBLISHABLE_KEY, { scope, nativeFetch }), true);
  const wrapped = scope.fetch;
  assert.equal(installClerkFapiTransport(DEV_PUBLISHABLE_KEY, { scope, nativeFetch }), true);
  assert.equal(scope.fetch, wrapped, "fetch must not be re-wrapped");
});
