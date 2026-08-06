# Security Contract

Rules derived from authentication review, secret-handling audits, and desktop keychain integration.

## Clerk Authentication

Clerk is the only authentication authority for Exec.
The desktop React webviews use Clerk's desktop renderer provider for GitHub and Google sign-in, session refresh, profile management, and sign-out.
The provider runs Clerk Frontend API requests in native mode, omits browser cookies, and shares Clerk's opaque client JWT through a narrow Tauri bridge.
Provider authentication opens through Tauri's scoped Opener plugin in the user's system browser.
The auth WebView must never navigate to Clerk, Google, or GitHub.
Local development returns through `http://127.0.0.1:47821/auth/callback`; packaged builds return through `exec://auth/callback`.
Both transports must validate the exact origin, port, path, absence of credentials and fragments, and presence of Clerk callback parameters before forwarding the URL to the first-party auth WebView.
The Go API verifies Clerk session JWTs with the official Clerk SDK and derives the user ID only from the verified `sub` claim.

The desktop Rust host accepts the current short-lived Clerk session JWT from a first-party Exec webview.
It keeps that JWT only in process memory and passes it to native-owned services that call the API.
Rust does not exchange OAuth codes or mint sessions.
It persists only Clerk's opaque native client JWT in the operating-system keychain so the auth and Console webviews share one Clerk client across windows and restarts when Keychain access is available.
The native auth service also holds that opaque value in memory for the current process so an unsigned development rebuild or temporary Keychain denial cannot block Clerk initialization.
Provider tokens and short-lived Clerk API session JWTs are never persisted.
The native Frontend API proxy derives the exact permitted host from the configured Clerk publishable key, binds that host for the process lifetime, and accepts HTTPS only.
Frontend API URLs, query strings, request bodies, response bodies, and serialized Clerk errors must never be written to a file or diagnostic log.

The Postgres and SQLite `users` tables are profile mirrors, not credential stores.
They may contain the Clerk user ID, primary email and verification state, names, avatar URL, and audit timestamps.
They must never contain provider tokens, Clerk session tokens, refresh tokens, password material, or signing secrets.

## Secrets And Client Bundles

No secret belongs in a `VITE_*` environment variable.
Vite exposes every `VITE_*` value in the compiled JavaScript bundle.

`VITE_CLERK_PUBLISHABLE_KEY` is permitted because Clerk defines the publishable key as public client configuration.
`CLERK_SECRET_KEY` and `CLERK_WEBHOOK_SIGNING_SECRET` are server-only and must never enter the desktop bundle, IPC payloads, logs, committed files, or user-visible errors.

Provider API keys, OAuth client secrets, database credentials, webhook secrets, signing keys, and any other private value remain server-side or in the dedicated native provider-key store.
Never log bearer tokens, webhook bodies containing personal data, OAuth codes, or provider credentials.

## Clerk Webhooks

The public `POST /v1/webhooks/clerk` endpoint must verify the raw request body with the official Svix verifier before decoding JSON or writing data.
Webhook bodies are size-limited.
Supported `user.created`, `user.updated`, and `user.deleted` mutations are committed transactionally with their `svix-id` delivery record.
Duplicate deliveries must be safe no-ops.

Production requires `CLERK_WEBHOOK_SIGNING_SECRET`.
Unsigned, forged, stale, malformed, and oversized webhook requests must fail before any profile mutation.

## Authorized Parties

`CLERK_AUTHORIZED_PARTIES` is a comma-separated allowlist for non-empty Clerk `azp` claims.
It must include the exact origins used by packaged Tauri webviews and approved local development surfaces.
Do not add wildcard or unrelated browser origins.

## Keychain

The macOS keychain stores the opaque Clerk native client JWT and user-supplied Harness Host provider credentials under separate fixed account names.
The Clerk token cache accepts only the `__clerk_client_jwt` key and never exposes generic keychain access to a webview.
Keychain reads and writes for that client token are best-effort: failures fall back to shared process memory, never to a file, browser storage, or logs.

Keychain-backed provider credentials must never be stored in SQLite, localStorage, sessionStorage, URL parameters, logs, errors, or telemetry.
The keychain service name remains `com.exec.app`.

## HTTP Headers

Protected API requests use `Authorization: Bearer <Clerk session JWT>`.
The API validates the JWT before deriving the current user.

`X-Exec-User` is an internal downstream identification header populated only from the verified Clerk subject.
Do not accept a client-supplied `X-Exec-User` value as authentication and do not add user PII to headers.

## Authentication Environment Variables

| Variable | Visibility | Purpose |
|---|---|---|
| `VITE_CLERK_PUBLISHABLE_KEY` | Public desktop bundle | Clerk browser SDK instance configuration. |
| `CLERK_SECRET_KEY` | Server only | Clerk Go SDK server authentication. |
| `CLERK_WEBHOOK_SIGNING_SECRET` | Server only | Svix verification for Clerk user lifecycle webhooks. |
| `CLERK_AUTHORIZED_PARTIES` | Server only, non-secret | Allowed desktop and development origins for Clerk `azp` validation. |

Vendor-defined environment variables retain their official names.
Exec-owned environment variables use the `EXEC_*` prefix.

## Bundle Identifier

The macOS app bundle identifier is `com.exec.app`.
It appears in `apps/desktop/src-tauri/tauri.conf.json` and the native keychain service configuration.
Packaged authentication registers only the `exec` scheme and accepts only `exec://auth/callback`.

## CSP

The Tauri CSP is currently `null` to support local development.
Before a production build, define the narrow Clerk, API, image, and asset origins required by the packaged app.

## File System Permissions

The desktop grants filesystem access through a registered-roots system.
See `apps/desktop/src-tauri/src/fs.rs`.
No path outside a registered root may be read or written by the app.

Atomic saves must preserve destination file permissions.

## Memory Encryption

The `execm` memory daemon supports encryption at rest for local memory storage.
The `VOXM_TEST_NO_ENCRYPT=1` environment variable disables encryption in tests only.
Never disable encryption in production.
