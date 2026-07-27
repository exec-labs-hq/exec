# Security Contract

Rules derived from auth implementation review, secret handling audit, and keychain integration work.

## Secrets - Never in Client Bundles

**The hard line:** No secret belongs in a `VITE_*` environment variable.
Vite exposes every `VITE_*` variable in the compiled JavaScript bundle.
Anyone who opens DevTools or reads the bundle can extract it.

**Allowed in `VITE_*`:** Only values that are intentionally public.
Examples: `VITE_GITHUB_CLIENT_ID` (OAuth client ID is public), `VITE_DESKTOP_PERMISSION_BYPASS` (dev flag).

**Never in `VITE_*`:**
- API keys (Anthropic, OpenAI, Deepgram, Cartesia)
- OAuth client secrets
- JWT signing secrets
- Cookie encryption keys
- Database credentials
- Any value you would not post publicly

**Server secrets** (JWT signing, cookie keys, database credentials) belong only in the server environment and must never be sent to any client, even over a local loopback.

**Access tokens** are issued by the API server and stored in the macOS keychain via `keyring`. They must never be written to disk in plaintext, localStorage, or sessionStorage.

## Keychain

Auth tokens live in the macOS keychain via the `keyring` crate.

- Service name: `com.exec.app`
- The keychain entry key: `refresh-token`
- Managed by `apps/desktop/src-tauri/src/auth/keychain.rs`
- Tokens are memory-only during the session. They are read from keychain on startup and written back on refresh.

**Do not:**
- Store tokens in localStorage, sessionStorage, or any WebView-accessible store.
- Log token values anywhere.
- Pass tokens through URL query strings.
- Include tokens in error messages or telemetry.

## Deep Link Validation

The `exec://` deep link scheme is the OAuth callback entry point.
Every incoming deep link URL must be validated before any token or code is extracted.

**Validation rules** (enforced in `apps/desktop/src-tauri/src/auth/mod.rs` and `services/api/internal/config/config.go`):
- Scheme must be exactly `exec`.
- Host must be exactly `auth`.
- Path must be exactly `/complete`.
- No query parameters other than `code` and `error` are permitted.
- No fragment is permitted.
- The `code` parameter must appear exactly once.

A URL that fails any of these checks must be rejected entirely. Do not attempt to extract partial data from a malformed callback URL.

**Dev override:** During local development, `make dev` overrides `EXEC_APP_AUTH_CALLBACK_URL` to the fixed loopback receiver (`http://127.0.0.1:47821/auth/complete`) because macOS cannot register an unsigned `tauri dev` binary with LaunchServices for the `exec://` scheme.

## OAuth Exchange

OAuth code exchange (code → tokens) happens in the Go API, not in the desktop app.

**The contract:**
- The desktop app receives a one-time code via the `exec://auth/complete` deep link.
- It calls the API with that code via a native Tauri command, not from the WebView.
- The API exchanges the code for tokens and returns a session token.
- The desktop app stores the session token in the keychain.

**Do not:**
- Exchange OAuth codes in the browser/WebView JavaScript layer.
- Pass OAuth codes as URL fragments or localStorage values to JavaScript.
- Let the WebView see provider tokens (Google/GitHub access tokens).

## HTTP Headers

Internal request identification header: `X-Exec-User`.
This header carries the authenticated user ID on inference and API requests.

The Bifrost inference gateway requires this header. See `services/api/internal/inference/client.go`.

Do not add user PII to other headers.

## Go API Environment Variables

All server-side environment variables use the `EXEC_*` prefix.

| Variable | Purpose |
|---|---|
| `EXEC_PUBLIC_URL` | API origin URL |
| `EXEC_APP_AUTH_CALLBACK_URL` | OAuth callback URL (exec://auth/complete or loopback) |
| `EXEC_AUTH_JWT_SECRET` | HS256 signing key, minimum 32 bytes |
| `EXEC_AUTH_COOKIE_HASH_KEY` | HMAC key for secure cookies |
| `EXEC_AUTH_COOKIE_BLOCK_KEY` | AES-256 encryption key, exactly 32 bytes |
| `EXEC_API_POSTGRES_*` | Postgres connection parameters |

None of these belong anywhere near a Vite build or a client bundle.

## Bundle Identifier

The macOS app bundle identifier is `com.exec.app`.
This appears in:
- `apps/desktop/src-tauri/tauri.conf.json` (`identifier`)
- `apps/desktop/src-tauri/Info.plist` (`CFBundleURLName`, `CFBundleURLSchemes`)
- `apps/desktop/src-tauri/src/auth/keychain.rs` (keychain service name)

If the bundle identifier ever changes, all three locations must change together or auth breaks.

## CSP

The Tauri CSP is currently `null` (disabled) to allow local development flexibility.
Before shipping a production build, this must be tightened. See `apps/desktop/src-tauri/tauri.conf.json`.

## File System Permissions

The desktop grants filesystem access through a registered roots system.
See `apps/desktop/src-tauri/src/fs.rs`.
No path outside a registered root may be read or written by the app.

The atomic save implementation must preserve file permissions.
A save must never change the permission bits of the destination file.

## Memory Encryption

The `execm` memory daemon supports encryption-at-rest for local memory storage.
This is controlled by the `memoryEncrypt` config flag.
The `VOXM_TEST_NO_ENCRYPT=1` env var disables encryption in tests only.
Never disable encryption in production.
