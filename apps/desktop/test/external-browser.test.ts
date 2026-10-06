import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const root = new URL("../", import.meta.url);

async function source(path: string): Promise<string> {
  return readFile(new URL(path, root), "utf8");
}

test("trusted links use Tauri's external opener instead of WebView navigation", async () => {
  const [windowClient, authPage] = await Promise.all([
    source("ui/platform/tauri/window.ts"),
    source("ui/auth/main.tsx"),
  ]);

  assert.match(windowClient, /from ['"]@tauri-apps\/plugin-opener['"]/);
  assert.match(windowClient, /openUrl\(url\)/);
  assert.match(authPage, /from ['"]\.\.\/platform\/tauri\/auth\.js['"]/);
  assert.match(authPage, /from ['"]\.\.\/platform\/tauri\/window\.js['"]/);
  assert.doesNotMatch(authPage, /window\.location\.(?:assign|replace)|window\.location\s*=/);
});

test("provider sign-in uses Clerk's transport-aware redirect API", async () => {
  const authPage = await source("ui/auth/main.tsx");

  assert.match(
    authPage,
    /import\s*\{\s*useSignIn\s*\}\s*from\s*["']@clerk\/react\/legacy["']/,
  );
  assert.match(authPage, /signIn\.authenticateWithRedirect\(/);
  assert.doesNotMatch(authPage, /signIn\.sso\(/);
});

test("both webviews use Clerk's native desktop contract and shared Tauri bridge", async () => {
  const [authPage, consoleBootstrap, consoleAuthRoot, provider, bridge, packageJson] = await Promise.all([
    source("ui/auth/main.tsx"),
    source("ui/app/console/bootstrap.ts"),
    source("ui/app/console/providers/ConsoleAuthRoot.tsx"),
    source("ui/app/providers/TauriClerkProvider.tsx"),
    source("ui/platform/clerk/clerk-desktop-bridge.ts"),
    source("package.json"),
  ]);

  assert.match(authPage, /<TauriClerkProvider/);
  assert.match(consoleAuthRoot, /<TauriClerkProvider/);
  assert.doesNotMatch(authPage, /__internal_oauthTransport=/);
  assert.match(authPage, /installClerkDesktopBridge\(desktopOAuth\.transport\)/);
  assert.match(consoleBootstrap, /installClerkDesktopBridge\(\)/);
  assert.match(provider, /searchParams\.set\(["']_is_native["'],\s*["']1["']\)/);
  assert.match(provider, /request\.credentials\s*=\s*["']omit["']/);
  assert.match(provider, /standardBrowser=\{false\}/);
  assert.match(bridge, /getToken:\s*\(key\) => getClerkClientToken\(key, publishableKey\)/);
  assert.match(bridge, /saveToken:\s*\(key, value, authEpoch\) => saveClerkClientToken\(key, value, authEpoch, publishableKey\)/);
  assert.match(bridge, /clearToken:\s*\(key\) => clearClerkClientToken\(key, publishableKey\)/);
  assert.equal(JSON.parse(packageJson).dependencies["@clerk/clerk-js"], "6.25.13");
});

test("Clerk initialization can never leave the auth window blank", async () => {
  const [authPage, providerState, storageNotice, bridge] = await Promise.all([
    source("ui/auth/main.tsx"),
    source("ui/auth/AuthProviderState.tsx"),
    source("ui/platform/clerk/ClerkStorageNotice.tsx"),
    source("ui/platform/clerk/clerk-desktop-bridge.ts"),
  ]);

  assert.match(authPage, /ClerkLoading/);
  assert.match(authPage, /ClerkFailed/);
  assert.match(authPage, /Preparing secure sign-in\.\.\./);
  assert.match(authPage, /AuthProviderState/);
  assert.match(providerState, /window\.location\.reload\(\)/);
  assert.doesNotMatch(providerState, /resetClerkDesktopClient|clearClerkClientToken|signOutClerk/);
  assert.match(storageNotice, /resetClerkDesktopClient\(\)/);
  assert.match(storageNotice, /Reset saved sign-in/);
  assert.match(bridge, /const authEpoch = await signOutClerk\(/);
  assert.match(bridge, /await finishClerkSignOut\(authEpoch\)/);
});

test("release auth paths contain no credential diagnostic command or file logger", async () => {
  const [authPage, transport, nativeAuth, nativeBrowser, nativeMain] = await Promise.all([
    source("ui/auth/main.tsx"),
    source("ui/platform/clerk/clerk-fapi-transport.ts"),
    source("src-tauri/src/auth/mod.rs"),
    source("src-tauri/src/auth/browser.rs"),
    source("src-tauri/src/main.rs"),
  ]);
  const releaseAuthSources = [authPage, transport, nativeAuth, nativeBrowser, nativeMain].join("\n");

  assert.doesNotMatch(releaseAuthSources, /auth_diag_log|exec-auth-diag|TEMP DIAGNOSTIC/);
  assert.doesNotMatch(authPage, /JSON\.stringify\(\s*error/);
});

test("auth release-safety gate audits desktop, API, and script sources", async () => {
  const gateUrl = new URL("../../scripts/ci/check-auth-release-safety.mjs", root);
  const gateSource = await readFile(gateUrl, "utf8");

  assert.match(gateSource, /services\/api/);
  assert.match(gateSource, /['"]scripts['"]/);
  assert.match(gateSource, /['"]\.go['"]/);

  const fixtureRoot = await mkdtemp(join(tmpdir(), "exec-auth-release-safety-"));
  try {
    await mkdir(join(fixtureRoot, "services/api"), { recursive: true });
    await mkdir(join(fixtureRoot, "scripts"), { recursive: true });
    await writeFile(join(fixtureRoot, "services/api/debug.go"), "// TEMP DIAGNOSTIC\n");
    await writeFile(join(fixtureRoot, "scripts/debug.mjs"), "// auth_diag_log\n");
    const gate = await import(gateUrl.href);
    assert.deepEqual(gate.findAuthReleaseSafetyFindings(fixtureRoot), [
      "services/api/debug.go:1: temporary release diagnostic",
      "scripts/debug.mjs:1: credential diagnostic command",
    ]);
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true });
  }
});

test("missing Clerk configuration uses user-safe copy", async () => {
  const consoleAuthRoot = await source("ui/app/console/providers/ConsoleAuthRoot.tsx");

  assert.doesNotMatch(consoleAuthRoot, /Add VITE_CLERK_PUBLISHABLE_KEY to continue/);
  assert.match(consoleAuthRoot, /Sign-in isn't available right now\. Please try again\./);
});

test("native shell enables the scoped Tauri opener and has no custom URL process command", async () => {
  const [cargo, main, capability] = await Promise.all([
    source("src-tauri/Cargo.toml"),
    source("src-tauri/src/main.rs"),
    source("src-tauri/capabilities/default.json"),
  ]);

  assert.match(cargo, /tauri-plugin-opener\s*=\s*"2"/);
  assert.match(main, /\.plugin\(tauri_plugin_opener::init\(\)\)/);
  assert.match(capability, /"opener:allow-open-url"/);
  assert.match(capability, /"opener:allow-default-urls"/);
  assert.doesNotMatch(main, /fn open_external_url|\bopen_external_url,/);
});

test("Windows external paths bypass cmd.exe argument reparsing", async () => {
  // Path opening happens in two shell sites: the daemon shell-effect responder
  // (open and reveal of daemon-authorized paths) and the document opener.
  // Neither may reach the OS through cmd.exe, whose argument reparsing is an
  // injection risk; the Windows open path uses ShellExecuteW instead.
  const [effects, documents, windowsShell] = await Promise.all([
    source("src-tauri/src/daemon_supervisor/effects.rs"),
    source("src-tauri/src/doc/mod.rs"),
    source("src-tauri/src/windows_shell.rs"),
  ]);

  assert.doesNotMatch(`${effects}\n${documents}`, /["']cmd["'][\s\S]{0,120}["']\/C["']/);
  assert.match(effects, /windows_shell::open_path/);
  assert.match(windowsShell, /ShellExecuteW/);
});
