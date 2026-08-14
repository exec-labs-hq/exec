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

## Cloud Organizations (Workspaces)

Clerk is authoritative for organization identity, membership, roles, invitations, and the active organization claim.
Postgres stores the complete organization read model plus every Exec-specific concern: usage ownership, audit trail, verification presentation, and cross-system mutation state.

Authorization uses the verified Clerk session claim only.
A client-supplied organization, role, or actor identity is never trusted, and a Postgres membership row is a read model and foreign-key target, not an authentication authority.
Every organization *administration* route requires that the organization in the request path equals the signed `org_id` claim, and answers `404` rather than `403` when it does not, because confirming that another organization exists would leak membership information.

Routes that act on a person's own data inside an organization are authorized by membership instead, and usage ingestion is the only such route today.
A usage event is stamped with the organization that was active when the work happened and may synchronize long afterwards, including after a Workspace switch or an offline period, so requiring it to match the currently active organization would reject and destroy real usage.
The signed active-organization claim remains the sufficient fast path; anything else is proven against membership.
A membership answer that cannot be verified is a retryable failure, never a terminal denial, and only the dedicated `organization_membership_required` code may cause a client to permanently retire queued work.
Role-to-capability mapping lives in one server policy module.
An unknown provider role resolves to no capabilities and must never be treated as an administrator.
Frontend visibility checks improve UX and never replace server authorization.

The initial product roles are exactly `org:admin` and `org:member`.
The last admin of an organization cannot be removed, demoted, or leave.
The advisory lock must be held across the invariant check, the provider mutation, and the mirror write as one critical section.
Releasing it between the check and the mutation lets two concurrent demotions each observe two administrators and then remove both.
Before any decision that reduces the administrator count, membership state is refreshed from exact provider state, and a provider failure denies the change because refusing a demotion is recoverable while allowing one on unverifiable state is not.

Organization names are not unique and never establish company ownership.
A verified work email may suggest a Workspace name but claims no domain.
Only ownership-grade domain verification may mark an organization as the verified company Workspace for a domain.

No durable organization, membership, invitation, role, domain, or organization-setting record may be stored in SQLite.
Local storage may carry `organization_id` only as ownership metadata on outbox rows that must still reach the cloud.
Local repositories, threads, transcripts, and memory stay keyed by user and are unaffected by switching Workspaces.

React never calls the Go API directly.
It invokes finite Tauri commands, and one bounded Rust cloud client owns the bearer token, the deadlines, the response size limit, and the safe error mapping.
Bearer tokens may only be sent over HTTPS, or over HTTP to a loopback host in local development.
Deadlines must stay ordered: Go route 15 s, Rust request 20 s, React IPC 45 s.

Clerk and Postgres cannot share a transaction.
Every user-initiated mutation records a durable operation keyed by actor, kind, and idempotency key.
A definite provider rejection fails the operation; an uncertain outcome enters reconciliation, returns a pollable operation, and must never be blindly retried.
Reusing an idempotency key with a different request payload is a conflict, not a silent replay.

An unsettled operation is resolved on demand, when it is polled or resubmitted, by observing exact provider state rather than repeating the request.
Creation stamps Exec's own operation identifier into provider private metadata, and that stamp is the only exact link back from a created resource to the request that produced it; both the signed webhook and demand-driven resolution use it.
A provider listing that could be truncated may never be treated as proof of absence, for either operation resolution or membership reconciliation, because acting on a partial page would delete real memberships or report a failure that never happened.

Never store or log an invitation token, invitation URL, provider response body, provider error text, or raw webhook body.
Audit metadata is allowlisted and must never carry credentials, provider payloads, or unrelated profile data.
Clerk Dashboard organization edits are break-glass operator actions and are reconciled through signed webhooks.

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
One verified dispatcher handles every supported event family: `user.*`, `organization.*`, `organizationMembership.*`, and `organizationInvitation.*`.
Each delivery claims its `svix-id` and applies its mirror mutation inside one transaction, so a duplicate delivery is a committed no-op and a failed dispatch rolls back its claim and is redelivered.
Unknown event types are not recorded, which preserves the ability to process a future redelivery once a handler exists.
A missing foreign-key target is repaired from the event itself rather than failing the delivery, and a stale event may never regress a newer mirror version.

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
