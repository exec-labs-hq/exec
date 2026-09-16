import assert from "node:assert/strict";
import test from "node:test";

import {
  clerkOAuthFlowParams,
  createClerkOAuthTransport,
} from "../ui/platform/clerk/clerk-oauth.js";

test("Clerk completes desktop OAuth in the client that started the attempt", async () => {
  const opened: string[] = [];
  const oauth = createClerkOAuthTransport({
    getRedirectUrl: async () =>
      "http://127.0.0.1:47821/auth/callback",
    openExternalUrl: async (url) => opened.push(url),
  });

  const result = oauth.transport.open(
    new URL("https://accounts.example/authorize"),
  );
  await Promise.resolve();

  assert.deepEqual(opened, ["https://accounts.example/authorize"]);
  assert.equal(
    oauth.acceptCallback(
      "http://127.0.0.1:47821/auth/callback?__clerk_status=verified&rotating_token_nonce=nonce",
    ),
    true,
  );
  assert.deepEqual(await result, {
    callbackUrl:
      "http://127.0.0.1:47821/auth/callback?__clerk_status=verified&rotating_token_nonce=nonce",
  });
});

test("desktop OAuth permits only one pending browser handoff", async () => {
  const oauth = createClerkOAuthTransport({
    getRedirectUrl: async () => "exec://auth/callback",
    openExternalUrl: async () => undefined,
  });
  const first = oauth.transport.open(new URL("https://accounts.example/first"));
  await Promise.resolve();

  await assert.rejects(
    oauth.transport.open(new URL("https://accounts.example/second")),
    /oauth_in_progress/,
  );
  assert.equal(oauth.acceptCallback("exec://auth/callback?state=first"), true);
  await first;
});

test("reset cancels a stale desktop OAuth handoff before a new attempt", async () => {
  const oauth = createClerkOAuthTransport({
    getRedirectUrl: async () => "exec://auth/callback",
    openExternalUrl: async () => undefined,
  });
  const stale = oauth.transport.open(new URL("https://accounts.example/stale"));
  await Promise.resolve();

  oauth.reset();
  await assert.rejects(stale, /oauth_cancelled/);
  const current = oauth.transport.open(
    new URL("https://accounts.example/current"),
  );
  await Promise.resolve();
  assert.equal(oauth.acceptCallback("exec://auth/callback?state=current"), true);
  await current;
});

test("desktop OAuth ignores callbacks outside Exec-owned routes", async () => {
  const oauth = createClerkOAuthTransport({
    getRedirectUrl: async () => "exec://auth/callback",
    openExternalUrl: async () => undefined,
  });
  const pending = oauth.transport.open(new URL("https://accounts.example/first"));
  await Promise.resolve();

  for (const callback of [
    "https://attacker.example/auth/callback?state=x",
    "exec://attacker/callback?state=x",
    "exec://auth/wrong?state=x",
    "exec://auth/callback",
    "exec://auth/callback?state=x#fragment",
  ]) {
    assert.equal(oauth.acceptCallback(callback), false, callback);
  }

  assert.equal(oauth.acceptCallback("exec://auth/callback?state=valid"), true);
  await pending;
});

test("Clerk redirect params return both the callback and its completion to the native callback", () => {
  const callback = "http://127.0.0.1:47821/auth/callback";
  const params = clerkOAuthFlowParams("google", callback);

  assert.equal(params.strategy, "oauth_google");
  // Both must be the native callback so Clerk's `rotating_token_nonce` returns to
  // the transport the desktop app is waiting on, not a web page it never sees.
  assert.equal(params.redirectUrl, callback);
  assert.equal(params.redirectUrlComplete, callback);
});
