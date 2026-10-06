# Notification helper integration

This package implements native submission and activation, with no notification store, account authority, Run navigation, or retry ledger.
The lead registers and adapts it after integrating the stored sanitized display snapshot.

## Daemon registration and adapter

Add `pub mod native_notifications;` to `crates/exec-daemon/src/lib.rs`.
Replace the no-op `DaemonNotificationDelivery` with a struct that holds `Arc<NativeNotificationClient>`.
Construct the client using the absolute bundled helper path and the login user's actual home root:

```rust
let client = Arc::new(NativeNotificationClient::new(
    resources.join("exec-notify.app"),
    &home_root,
));
```

Call `ensure_running()` on a blocking worker to establish the authenticated helper socket. Socket connectivity is not notification authorization. Before every durable claim, call `authorization_readiness()` through the daemon readiness gate.
The additive version-1 query is `{"version":1,"request":"readiness"}`; its fixed response status is `ready`, `pending`, `denied`, or `unavailable`.
Pending and denied leave the durable banner unclaimed and perform no OS submission; observe status with at least one-second spacing so later OS settings changes can recover.
Never cache Ready across claim passes. The helper requests initial permission once at launch; readiness queries only read settings and never repeat that prompt.
Startup errors retain their separate three-attempt budget. Each readiness exchange has the existing five-second absolute client deadline, 256-byte reply cap, authenticated peer checks and one request per connection.
An unknown, malformed or missing response fails closed before claim. Ship daemon and helper together; do not fall back to socket connectivity for older helpers.
Skip it in isolated QA and unpackaged development.
Do not tie helper lifetime to Console's child registry: LaunchServices owns the resident login-session app.
The helper does not quit when Console quits and has no windows.

After the store claims a banner, create `NativeNotice::new(&row.id, &snapshot.title, &snapshot.native_body)` and call `deliver_notice` on a blocking worker.
Both copy fields must be the saved sanitized snapshot, at most 120 Unicode scalars each.
Do not reconstruct failure wording or forward raw process output.
Do not send a second native attempt when a notice write, ack, claim, or OS submission fails. A permission status observation is performed before the first claim and cannot consume it.
Only `Ok(())` means the OS submission completion returned success; it does not prove presentation.
The inbox row remains durable on every error.
Claim and offer at most one banner per pass; the client has one admission slot and no work queue.
Process launch waits at most 3 seconds and authenticated socket startup checks at most 4 seconds. Each authorization query and each submission has its own absolute 5-second deadline.
The client returns only `InvalidNotice`, `Unavailable`, or `Busy`, never payload or OS error text.

## Console activation adapter

The warm and cold helper callback uses the same URL:

```text
exec://notification/open?id=<opaque-notification-id>
```

Before calling the OAuth callback receiver, match scheme `exec`, host `notification`, path `/open`, no fragment, and exactly one `id` query item.
Accept 1-128 ASCII letters, digits, underscore, or hyphen only.
Handle both `deep_link().on_open_url` and `get_current()` through that same parser.
Retain only the opaque ID while signed out; after sign-in call the authenticated `exec_resolve_notification_target` operation.
An ID is never authorization and the URL contains no Loop, Run, user, workspace, or path.
Account changes must not reuse saved title/body, and must resolve again under the current user.
Feed the authenticated result to the one `openNotification` action; do not open a workspace.
The helper explicitly launches its enclosing `com.exec.app` Console bundle rather than the system's default URL handler.

## Packaging and release signatures

Build one helper per target architecture before bundling and sign it with the same release identity as Console:

```text
node scripts/build/build-exec-notify.mjs --output <staging>/exec-notify.app --architecture arm64 --identity <Developer ID identity>
```

Copy the complete app into `Exec.app/Contents/Resources/exec-notify.app`.
For Tauri's resource map, add `resources/exec-notify.app` -> `exec-notify.app` and stage the built helper there.
Sign the daemon binary with identifier `com.exec.app.execd`, the helper with `com.exec.app.exec-notify`, and Console with `com.exec.app`.
All three must share a nonempty release TeamIdentifier and satisfy Apple's signing anchor.
Sign nested executables/apps before sealing Console; do not sign with `--deep` as a substitute.
The helper needs no network, app-sandbox, or push entitlement for local notifications.
The helper and daemon independently validate their live socket peer's effective UID, PID, team, and exact code identifier.
An ad hoc build has no release IPC authority and fails closed.

```text
node scripts/build/verify-exec-notify-package.mjs --app <Exec.app> --architecture arm64
```

Runtime data is under the login user's `Library/Application Support/com.exec.app/notify`.
The directory is 0700, socket 0600, owner lock 0600, and symlinks are refused.
No credentials exist in this protocol or enter argv/logs.
The helper accepts four concurrent clients, one <=4 KiB JSON frame each, with absolute two-second reads and three-second OS completion waits.
OS callbacks return immediately and launch Console asynchronously.

## Verification and remaining native proof

```text
node scripts/build/verify-exec-notify-swift.mjs
node scripts/build/verify-exec-notify-rust.mjs
node --test scripts/build/verify-exec-notify-package.test.mjs
node scripts/build/build-exec-notify.mjs --output /tmp/exec-notify-proof.app --architecture arm64 --development
```

The isolated Rust harness compiles these exact modules without editing shared crate registration.
The Swift tests cover asynchronous fresh-install permission readiness, denied and changed settings, strict readiness query/reply frames, opaque activation, copy/size bounds, frame deadlines, single-owner locks, symlink refusal, and absence of release authority for ad hoc code.
Daemon regressions exercise actual delivery and SQLite claims with a test-only authenticated socket seam: pending permission was proven to consume a banner before the fix; pending/denied now defer and later Ready submits exactly once. Ready is rechecked after settings changes, and malformed readiness cannot claim a banner.
The Rust symlink regression was observed failing before validation moved ahead of directory creation.
The Swift ancestor regression also failed before component-level `lstat` validation replaced Foundation URL rewriting.

No valid signing identities were available on the implementation machine.
Compilation, pure tests, an ad hoc bundle, and package verification are not native delivery or activation proof.
Before enabling native Loop notices, a signed packaged build must prove delivery with Console gone, a warm click, and a cold click opening the authenticated Run page.
Repeat with signed out, a changed account, a missing Run, and the active cloud organization changed; the durable inbox remains the recovery path.
If packaged activation fails, keep native Loop offers disabled and fix that failure with a failing regression or a reproducible packaged QA record.

Apple references: [notification delegate](https://developer.apple.com/documentation/usernotifications/unusernotificationcenterdelegate), [live guest code](https://developer.apple.com/documentation/security/seccodecopyguestwithattributes(_:_:_:_:)).
