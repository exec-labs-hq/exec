# Desktop authentication: Superset, ORCA, and a file-based Exec design

Research date: 2026-10-06. Scope: local source, authentication contracts, and relevant tests. The findings below record the pre-implementation source snapshot.

Implementation now uses native private files and a shared cache for Exec login.
Current modules, lifecycle rules, platform limits and manual QA are documented in
[desktop sign-in persistence](../architecture/auth-persistence.md). Exec links
below identify the original implementation and may refer to modules since replaced
or extracted.

Examined revisions:

- Superset: `d944abbc08181a0f1ef5f3d0b9ea6609993cadc8`.
- ORCA: `da6d483ab9aae8aa81eaf773bcf0fda9fc4e3495`.
- Exec: `296950f05ebc25143284e9d6532c27825544cc1d`, including existing uncommitted auth and signing changes.

## Recommendation

For the user's preference of no Keychain dependency for Exec-owned authentication, use a native-owned, owner-only credential file and a memory cache. Keep Clerk as the authentication authority. Save Clerk's supported restoration credential, keep short-lived API JWTs in memory, and preserve durable background-account revocation separately.

The shared pattern is file persistence plus coordinated session lifecycle. Superset and ORCA do not use the same encryption mechanism: Superset derives a key from the machine ID; ORCA's desktop cloud login uses Electron safeStorage, which relies on macOS Keychain. Neither is memory-only during normal persistent login.

Plaintext owner-only storage is the simplest explicit choice under the accepted trust model: programs running as the same OS user are trusted. Adding a key file beside the credential file or deriving a key from a machine identifier does not establish protection against such programs. This design does not claim Keychain-equivalent isolation.

## Comparison

| Concern | Superset desktop | ORCA desktop | Proposed Exec |
| --- | --- | --- | --- |
| Authentication authority | Better Auth and server session database | First-party OAuth endpoints; auth server is private | Existing Clerk instance |
| Saved credential | Opaque desktop session, initial 30-day expiry | Access token, refresh token, expiry, account capabilities | Opaque Clerk client token for restoration |
| Storage | `auth-token.enc`, AES-256-GCM, machine-ID-derived key | Per-profile `account-session.json.enc`, Electron safeStorage | Versioned owner-only file in native app data |
| Keychain for app login on macOS | No | Yes, indirectly through safeStorage | No |
| Runtime cache | Session and short-lived JWTs in memory | Native bounded cache of decrypted sessions | One native cache shared by both windows |
| Ordinary access-token persistence | Separate JWTs stay in memory | Access and refresh tokens both saved | Session JWTs stay in memory |
| Refresh coordination | Deduplicated on-demand JWT refresh, generation guard | One refresh per profile/store, identity and epoch guard | Retain Clerk refresh; guard native publication |
| Logout | Server revocation plus disk deletion; deletion errors surfaced | Invalidate attempts, persist logout fence, revoke, delete | Durable invalidation, provider logout, confirmed local cleanup |

Provider integration credentials and coding CLI credentials are separate from application login. A credential storage choice for Exec cannot dictate how independently installed coding tools store their own credentials.

## Superset: end-to-end behavior

```text
Desktop opens browser with a random login state
                      |
          Google / GitHub + Better Auth
                      |
       Server creates a desktop session
                      |
       App callback includes session + state
                      |
        Native validates state and saves
                      |
          Successful save event -> UI
                      |
       Session bearer -> ordinary API calls
                      |
         Short-lived JWT -> relay / hosts

Restart: saved session -> restore -> request fresh JWT
```

The desktop success page creates an independent random session with an initial 30-day expiry. Main validates a state issued by the running app. A failed credential save restores that state so the callback can be retried. Ordinary requests use the opaque session; separately minted JWTs have a one-hour lifetime. [Desktop session creation](</Users/abdulmaajith/Desktop/Repo's/superset/apps/web/src/app/auth/desktop/success/page.tsx:126>), [callback validation](</Users/abdulmaajith/Desktop/Repo's/superset/apps/desktop/src/lib/trpc/routers/auth/utils/auth-functions.ts:335>), [JWT configuration](</Users/abdulmaajith/Desktop/Repo's/superset/packages/auth/src/server.ts:434>).

The file contains the session, expiry, and optional cached organization metadata. The default home is `~/.superset`, with overrides. Directory and sensitive-file modes are `0700` and `0600`. [Storage and permissions](</Users/abdulmaajith/Desktop/Repo's/superset/apps/desktop/src/main/lib/app-environment.ts:8>).

Writes serialize in-process and take a bounded cross-process lock. They create a unique temporary file, write and sync it, set permissions, and rename over the previous file. Save events occur after successful writes; clear events occur after deletion. Corrupt payloads are quarantined. Token/revision checks prevent stale organization results from recreating an old session. [Atomic writer](</Users/abdulmaajith/Desktop/Repo's/superset/apps/desktop/src/lib/trpc/routers/auth/utils/auth-functions.ts:168>), [write coordination](</Users/abdulmaajith/Desktop/Repo's/superset/apps/desktop/src/lib/trpc/routers/auth/utils/auth-functions.ts:204>).

Its encryption uses `scrypt(machineId, randomSalt)` as an AES-256-GCM key. On macOS, the machine ID is IOPlatformUUID obtained through ioreg. Assessment from source: this binds data to a machine but provides no independently protected secret against code running there. [Encryption](</Users/abdulmaajith/Desktop/Repo's/superset/packages/shared/src/auth-token-crypto.ts:15>), [machine ID](</Users/abdulmaajith/Desktop/Repo's/superset/packages/shared/src/host-info.ts:14>).

Boot hydrates from saved native storage, checks its expiry, and fetches server session/JWT state. On-demand JWT refresh shares one promise and ignores results superseded by a newer generation. Logout bounds server revocation, then performs local cleanup and surfaces deletion failure. [Boot and periodic refresh](</Users/abdulmaajith/Desktop/Repo's/superset/apps/desktop/src/renderer/providers/AuthProvider/AuthProvider.tsx:17>), [guarded JWT refresh](</Users/abdulmaajith/Desktop/Repo's/superset/apps/desktop/src/renderer/lib/auth-client.ts:87>), [logout](</Users/abdulmaajith/Desktop/Repo's/superset/apps/desktop/src/renderer/hooks/useSignOut/useSignOut.ts:17>).

Transfer limitations: do not copy reusable credentials in callback URLs; retain Clerk's callback contract. The shown atomic writer syncs the temporary file but does not sync its parent directory. Its periodic JWT refresh does not show the same explicit guard as its on-demand path. Do not promise indefinite silent login: the originally saved expiry can eventually require authentication again.

## ORCA: end-to-end behavior

```text
Native creates random state + nonce + PKCE verifier
                      |
         Browser authenticates with ORCA
                      |
       Loopback callback returns an auth code
                      |
      Native exchanges code + verifier over HTTPS
                      |
       Access token + refresh token + expiry
                      |
      safeStorage -> atomic per-profile file
                      |
             Native memory cache
                      |
       API request -> refresh when needed
                      |
        Guard identity/epoch -> save replacement

macOS: safeStorage encryption key lives in Keychain
```

ORCA binds a temporary callback listener to 127.0.0.1 on a random port. It uses random state/nonce, S256 PKCE, and a five-minute browser-flow timeout. The callback contains a code; the native process exchanges it for credentials. Packaged builds default to first-party HTTPS endpoints under login.onorca.dev. [PKCE flow](</Users/abdulmaajith/Desktop/Repo's/orca/src/main/orca-profiles/profile-cloud-pkce.ts:43>), [code exchange](</Users/abdulmaajith/Desktop/Repo's/orca/src/main/orca-profiles/profile-cloud-client.ts:201>), [configuration](</Users/abdulmaajith/Desktop/Repo's/orca/src/main/orca-profiles/profile-cloud-auth-config.ts:42>).

The auth and API server implementations are absent: ORCA documents that they live in private `stablyai/orca-cloud`. Server-side token hashing, expiry policy, and refresh-family revocation cannot be established from this checkout. [Repository boundary](</Users/abdulmaajith/Desktop/Repo's/orca/cloud/README.md:98>).

Its session file is `<userData>/profiles/<profileId>/account-session.json.enc`. The payload includes access token, refresh token, expiry, capabilities, and optional organizations. Normal desktop saves use safeStorage. Explicit plaintext is restricted to unpackaged nonproduction development. Otherwise unavailable encryption gives memory-only persistence, which disappears after quitting. [Save behavior](</Users/abdulmaajith/Desktop/Repo's/orca/src/main/orca-profiles/profile-cloud-session-store.ts:121>), [plaintext gate](</Users/abdulmaajith/Desktop/Repo's/orca/src/main/orca-profiles/profile-cloud-auth-config.ts:115>).

A native 64-entry cache avoids repeated file reads and decryption. Missing, corrupt/decryption-failed, and unreadable files are distinct outcomes. An unreadable credential is preserved during automatic recovery. UI authentication status exposes account metadata and persistence status rather than credential values. [Read/cache](</Users/abdulmaajith/Desktop/Repo's/orca/src/main/orca-profiles/profile-cloud-session-store.ts:186>), [UI status](</Users/abdulmaajith/Desktop/Repo's/orca/src/main/orca-profiles/profile-cloud-auth-status.ts:39>).

Electron documents safeStorage's macOS Keychain, Windows DPAPI, and Linux keyring behavior. Linux can fall back to a built-in password (`basic_text`); encryption availability alone does not establish protected key storage. ORCA's host wrapper reports that gap, but its cloud-session store checks availability alone. [Electron documentation](https://www.electronjs.org/docs/latest/api/safe-storage), [host protection reporting](</Users/abdulmaajith/Desktop/Repo's/orca/src/main/host/electron-secret-store.ts:21>).

ORCA deliberately fixes the development app name to `Orca Dev` before Electron is ready, keeping the Safe Storage item name stable across branches. This addresses changing identities without removing Keychain. [Development identity](</Users/abdulmaajith/Desktop/Repo's/orca/src/main/startup/dev-instance-identity.ts:91>).

Its secure-file writer stages a unique file, applies POSIX permissions or Windows ACL restrictions, then renames. The cloud session uses its ordinary writer, not the separate durable writer: fsync is optional and is not selected here. The session store also ignores the writer's boolean indicating permission-hardening failure. Exec should propagate that outcome and sync before declaring the credential saved. [File writer](</Users/abdulmaajith/Desktop/Repo's/orca/src/shared/secure-file.ts:102>).

Refresh starts when expiry is within 60 seconds. One in-flight refresh is shared per profile/data root. Successful rotation saves access token, refresh token, and expiry together. A persisted epoch and identity snapshot prevent an outdated response from surviving logout or a profile/account or organization change. A losing failed request cannot delete a newer credential. [Refresh coordination](</Users/abdulmaajith/Desktop/Repo's/orca/src/main/orca-profiles/profile-cloud-session-refresh.ts:159>), [conditional clear](</Users/abdulmaajith/Desktop/Repo's/orca/src/main/orca-profiles/profile-cloud-session-refresh.ts:65>).

Refresh calls have a 60-second bound and forbid redirects. A lost response does not prove the server left a rotating token untouched. ORCA suppresses an immediate replay for 30 seconds; this is bounded suppression, not permanent replay prevention. Its assertion that a definitive 5xx permits retry is a client assumption whose server guarantee is unavailable here. Retain provider-owned refresh semantics in Exec. [HTTP policy](</Users/abdulmaajith/Desktop/Repo's/orca/src/main/orca-profiles/profile-cloud-client.ts:160>), [replay delay](</Users/abdulmaajith/Desktop/Repo's/orca/src/main/orca-profiles/profile-cloud-refresh-replay-guard.ts:79>).

Logout invalidates browser attempts and writes a persisted destructive fence before network revocation. This fence uses the ordinary atomic writer without fsync, so crash durability is not established. It then deletes saved credentials and unlinks the account. Normal token rotation preserves account identity; relay connections distinguish account changes from temporary connectivity failures. [Logout](</Users/abdulmaajith/Desktop/Repo's/orca/src/main/orca-profiles/profile-cloud-service.ts:128>), [relay identity](</Users/abdulmaajith/Desktop/Repo's/orca/src/main/runtime/relay/relay-auth-coordinator.ts:47>).

## Common approach to implement in Exec

```text
                    Exec native session owner
                     /                     \
                    v                       v
        Private Clerk client file     Runtime memory cache
        restores login next launch    fresh Clerk session JWTs
                    |                       |
                    v                       v
        Existing Clerk native SDK       Protected API calls
                                            |
                                     Go verifies Clerk claims

        Separate private account record + durable epoch
                              |
                 Background work checks current account

Logout: persist invalidation -> discard old work -> clear credentials
```

The minimum design has these invariants:

1. One native owner writes restoration credentials; both windows use the same cache. React performs no filesystem access. Ordinary requests read memory.
2. Persist only Clerk's supported opaque client token. Let Clerk obtain and refresh session JWTs. Do not invent an ORCA-style refresh token or change the Go authentication authority.
3. Scope the versioned record to the configured Clerk instance and Exec environment. Include saved-at metadata, not a fabricated expiry. Clerk remains authoritative for restoration validity; short-lived JWTs use their actual expiry.
4. Use a private native app-data directory: `0700` directories and `0600` credential files on POSIX, equivalent explicitly checked ACLs on Windows. Keep development and QA separate. Refuse symlinks and validate owner, type, size, and permissions.
5. Create an exclusive temporary file, set permissions before publication, write and sync, rename in the same directory, then sync the directory. Preserve the old record if preparation fails. Report permission/storage failure explicitly.
6. Skip unchanged-token writes. Serialize mutations with a bounded native work lane. If multiple writers share a root, add a bounded cross-process lock; never let completion order decide account ownership.
7. Distinguish missing, invalid, and temporarily unreadable storage. A timeout or network outage preserves login. An ordinary API permission denial is not grounds to erase the session.
8. Share refresh work and reject delayed results from older login/logout generations. Token refresh preserves background account identity; genuine account/workspace transitions invalidate old authority.
9. Persist logout/account invalidation before asynchronous external work. Stale refresh, browser callback, or queued save cannot republish after logout. Confirm disk cleanup instead of silently reporting success.
10. Restore authentication independently of daemon readiness. Replay the current account to a ready daemon, preserving authorization checks and revocation.

The saved credential is intentionally not placed in browser localStorage or profile-mirror databases. Owner-only files protect against other nonprivileged OS accounts; they do not protect against trusted-user programs or privileged access. This is the user's chosen scope, not a claim that encryption or access tokens are unimportant.

## Exec changes required for genuinely removing Keychain dependency

There are two Exec-owned storage paths today. Moving only the Clerk token will leave the other Keychain access in place:

- Clerk client persistence: replace the backend in [auth/mod.rs](/Users/abdulmaajith/Desktop/vox/apps/desktop/src-tauri/src/auth/mod.rs:695), preserving its narrow existing adapter and memory cache.
- Background account authority: replace [accounts/keychain.rs](/Users/abdulmaajith/Desktop/vox/apps/desktop/src-tauri/crates/exec-daemon/src/accounts/keychain.rs:25) with a private-file RecordStore. This record contains version, epoch, and user ID, not an API credential.

Keep AuthSessionPort and account revocation semantics. Exec already has private, no-symlink, durable writes and a bounded account lock in [accounts/fence.rs](/Users/abdulmaajith/Desktop/vox/apps/desktop/src-tauri/crates/exec-daemon/src/accounts/fence.rs:12). Reuse those policies where appropriate rather than build a second generic secret framework. Check the full durable transition before publication; a memory-only generation check after publication is insufficient.

Do not cancel a waiting daemon credential request when the same account merely receives a new JWT. The present [native publication](/Users/abdulmaajith/Desktop/vox/apps/desktop/src-tauri/src/daemon_supervisor.rs:191) advances its connection session epoch on every synchronization, while [daemon session updates](/Users/abdulmaajith/Desktop/vox/apps/desktop/src-tauri/crates/exec-daemon/src/capabilities/session.rs:96) cancel pending work. ORCA's stable account identity is the relevant reference pattern. These native sequences were reviewed from source, not reproduced at runtime.

Keep a clear migration: begin using the new private file and require one fresh login if it is absent. Do not silently probe old Keychain credentials during startup. Old items need not be read or removed to implement the new backend. Update Exec's security contract alongside implementation, since it currently specifies Keychain persistence.

Extract storage/session policy into small focused modules under existing native auth/account boundaries, keeping new files below 300 lines. Preserve existing Clerk callback validation and the Go API verifier. Superset's Better Auth server or ORCA's custom auth service are unnecessary for this change.

## Validation and implementation acceptance criteria

This research inspected source and relevant tests; it did not access real credentials, launch either reference app, or run their suites. Neither supplied reference checkout has installed root dependencies. The earlier Exec review ran 33 existing auth-focused TypeScript tests successfully; that does not validate a new file backend or real macOS Keychain behavior.

Before implementing reliability fixes, prove each regression fails with the current behavior and passes after the change. Required coverage:

- Login survives an actual quit/relaunch using the private file, and Exec-owned auth performs no Keychain operations.
- Unchanged-token sync does not write; a changed restoration credential becomes the next startup credential.
- Failed write or permission restriction preserves the previous valid record and reports unsaved state.
- Missing storage starts sign-in; unreadable storage is preserved; corrupted storage has an explicit recovery path.
- Concurrent refresh shares one operation; delayed refresh/callback/save after logout cannot recreate login.
- Account and workspace switches invalidate old background authority; ordinary JWT refresh does not cancel its waiting caller.
- Logout cleanup failures are visible, and durable invalidation prevents old background work after restart.
- Authentication can restore while the daemon reconnects, then reconciles the correct principal.
- File permissions, symlink defenses, environment separation, token redaction, and cross-process ordering are checked.

Implementation gates: desktop TypeScript typecheck/UI and legacy tests, native Rust tests and clippy, and applicable Core/API gates for changed contracts or consumers. Documentation-only research does not establish those implementation gates as passed.
