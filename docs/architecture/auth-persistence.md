# Desktop sign-in persistence

Exec keeps Clerk as its authentication authority. Native code owns the saved
restoration credential and shares one cache across Exec windows. A restart uses
that credential to ask Clerk for a valid session. Short-lived API session JWTs
stay in memory.

```text
System browser
    | GitHub / Google sign-in
    v
Exec auth window + Clerk SDK
    | native HTTPS request, bound to configured Clerk instance
    v
Rust auth service
    | save rotated restoration credential before returning response
    +--> private credential file + shared memory cache
    |
    | verified short-lived session JWT
    +--> native session memory --> Go API verifies JWT
    |
    +--> private active-account record --> background services

Restart --> credential file --> Clerk validates --> fresh JWT in memory
Logout  --> fence old work --> clear both stores --> provider logout
```

## Storage and trust

The native app-data folder contains:

```text
auth/<development|production|qa>/<sha256-Clerk-host>/
    clerk-client.json       opaque Clerk restoration credential
    client.lock            bounded cross-process write admission

<background account root>/
    active-account.json    account identity and session epoch, no API JWT
    active-account.epoch   durable revocation epoch
```

The directories use owner-only permissions and files use mode `0600`.
Native operations reject unsafe ownership, permissions, symlinks, hard links,
oversized files and malformed records. Writes use an exclusive temporary file,
synchronize it, atomically replace the destination, then synchronize its directory.
On macOS, granting ACLs are also disallowed. The file implementation supports
macOS and Linux; other operating systems fail closed.

This design explicitly trusts programs running under the same OS account. It
does not provide Keychain isolation or encryption at rest. Exec login neither
uses Keychain nor migrates old Keychain entries. Other features, such as browser
password access and coding-tool provider credentials, retain their own policies.

Clerk decides whether the opaque restoration credential is valid. The saved
timestamp is diagnostic metadata, not an invented expiry. No API JWT, OAuth
provider token, Clerk secret key or profile credential is stored in these files.

## Reliability rules

- A missing file means no saved credential. An unreadable file reports a visible
  error and automatic requests preserve it.
- Explicit reset can replace an unsafe credential or account file through its
  verified parent directory without opening the old file. Symlink targets and
  other hardlink names remain untouched; ordinary writes keep their checks.
- Account logout recovers a damaged epoch from the safely readable account record,
  or repairs the account record using its valid epoch. If both epoch sources are
  unusable, cleanup stays denied because wall-clock time cannot establish the
  previous revocation epoch. Recovery requires restoring a trustworthy source
  and safe permissions; automatic code must not invent epoch zero.
- A changed credential reaches disk before the cache changes. Unchanged values
  do not write. All windows share the same cache, including a known-missing value.
- Sign-in, account/Workspace changes and logout fence outstanding work. An old
  response cannot republish a session or restore a credential after logout.
- Ordinary JWT refresh keeps the account epoch and waiting background requests.
  Background-service startup replays the latest durably published account.
- Local background-service writes share a three-second deadline for waiting on
  another writer and sending the frame. A failed write closes the connection;
  shutdown does not wait for the writer. Publication stays ordered with logout,
  and reconnect replays the latest account.
- Logout invalidates live authority first and attempts both persisted stores even
  if one fails. Credential cleanup commits an empty tombstone before deletion.
  A cleanup failure stays visible so the person can retry.
- Provider logout is best effort after successful local cleanup. Its response
  cannot save another credential. Completion is tied to its original operation.
- Incomplete logout reports a finish-signout action and pauses automatic refresh.
  Recovery retries explicit cleanup; a stale completion cannot hide that failure.
- Filesystem work runs on bounded workers, away from native callbacks and async
  runtime threads. Locks, queues, credential waits and network calls are bounded.

## Manual QA

Use the normal development stack (`make dev`) or a newly built app. Development,
production and QA credentials are intentionally separate. Sign in once after
this change because old Keychain credentials are not imported.

1. Sign in with each supported provider. Confirm the Console opens and settings
   show the correct account.
2. Quit Exec completely, then reopen it. Confirm login restores without a
   Keychain prompt. Repeat several times.
3. Leave Exec running through a session-token refresh, then perform an
   authenticated action. Confirm it succeeds without a new login.
4. Switch Workspaces repeatedly and confirm subsequent actions use the selected
   Workspace. Sign out while a request or refresh is running; reopening Exec must
   show the sign-in window.
5. Sign out, quit and reopen. Sign in with a different account and confirm no
   previous account or Workspace authority remains.
6. Temporarily disconnect the network after signing in. Retry a failed request
   without resetting saved sign-in. Reconnect and confirm normal recovery.
   Also sign out while offline, then reopen and confirm local login stays cleared.
7. Exercise a save/read failure in a disposable QA app-data directory, for
   example by removing write access while it runs. Confirm Exec explains the
   failure and retry works after restoring permissions. Do not modify real
   credentials or print their contents.

Automated regression tests cover permissions and path attacks, atomic storage,
cache behavior, stale responses, logout completion, session publication, refresh
waiters and the storage error UI. Actual provider sign-in and packaged browser
callbacks still require the manual checks above.

## Automated verification

- Repository verification covers Core and Desktop typechecks and tests, line
  budgets and agent-context validation.
- The Desktop legacy suite includes import-boundary checks.
- Native Rust workspace tests and Clippy cover the native implementation.
  Platform, performance and opt-in test exclusions remain explicit; the opt-in
  TLS parity fixture runs separately.
- Native auth tests cover corrupted-token recovery and lifecycle failures.
- The production UI build and authentication release-safety gate are checked.

The source comparison that motivated this approach is in
[the Superset and ORCA research](../research/desktop-auth-superset-orca.md).
