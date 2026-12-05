# External MCP connections

This contract extends [Agent tools over MCP](mcp.md) for local standard stdio clients. The existing relay, hub and providers remain the only MCP stack.

```text
person approves exact checkout and permissions in Exec Settings
                    |
IDE -> stdio -> exec-mcp --connection <public-id> --workspace <checkout>
                        --toolsets <approved,toolsets> [--read-only]
                    |
        OS credential store -> same-user private socket
                    |
       authenticated ExternalClient + durable external session
                    |
      permitted providers / optional external swarm control run
                    |
              real managed child conversations
```

## Local trust boundary

A registration credential identifies an approved local connection, not a cryptographically verified IDE executable. Generic MCP clientInfo, labels, process ancestry and signatures cannot grant permissions. The existing same-OS-user trust boundary remains: another process of that user able to run the relay with the public connection ID may use the stored credential. Strong per-application isolation requires a separate IDE integration.

Settings approval is explicit and native-owned. The person selects an owned registered checkout, toolsets, allowed effects, personal-memory access and expiry. Configuration contains the executable path, public ID and restrictions. It never contains a raw credential. The native process generates a random credential and sends it through a private stdin pipe to the installed relay's credential-write helper. That executable stores and later reads its own OS credential, using service `com.exec.mcp.clients`, account equal to the public connection ID. SQLite retains its SHA-256 digest only. Secrets never pass through React, argv, environment, MCP results or logs.

An agent cannot approve its own connection. Grant-management operations require the authenticated native connection; the ordinary MCP socket has no access to daemon operations. Missing, locked or invalid credentials fail closed.
A failed read is never remembered, so unlocking the credential store recovers on the next request without restarting the relay.
At most one read can be blocked in a relay process, and a later request reports its timeout at once instead of starting another. The relay reads its credential before connecting, outside the existing two-second Hello deadline. macOS reads and deletion are non-interactive: an unavailable approval produces a fixed failure reason rather than password dialogs from IDE connections.

The private write/delete helper modes cannot open the MCP socket or return a secret. Write accepts at most 256 graphic ASCII bytes followed by EOF; arguments contain only a public connection ID. Cleanup after revocation is best-effort and is not retried.
A leftover item is inert, because its digest is removed from the database.
Native approval serializes helper work, bounds creation to 30 seconds and cleanup to 250 milliseconds, and kills/reaps its owned subprocess on timeout. The existing native account recheck and database rollback remain authoritative. Key replacement alone cannot create a grant because the stored digest must still match. No unrestricted Keychain ACL is installed.

## Admission and compatibility

Private Hello requests `required_principal: "external"` with a credential in the existing token field and an external request containing `connection_id`, `workspace_path`, `toolsets` and `read_only`. Welcome must confirm `principal: "external"`. An older hub which ignores the requested restriction cannot satisfy this proof. Explicit external mode never consumes an ambient managed conversation token or falls back to tokenless access.

Unknown/repeated/conflicting options fail before connection. Canvas-only restrictions cannot be widened by external flags. Existing managed conversations and fixed Canvas turns retain their private launch credentials. A production authority denies unpaired LocalUser tools, including guessed calls to cached tool names. Removing external flags cannot recover broader access.

Existing path-only terminal registrations are no longer authorization for external tools. Use Settings to approve external use. Do not silently replace a person's existing IDE configuration. Exec-owned delegated workers continue to use their issued conversation credentials. A third-party SDK's global configuration discovery is not an isolation mechanism; scoped launch adapters retain their existing explicit configuration and environment restrictions.

## Policy

Effective permissions are the intersection of the approved grant, requested toolsets, effects and current account/domain policies. Existing delegation and isolated-swarm rules remain authoritative. No generic cloud per-domain permission API is introduced.

Curated toolsets are `browser`, `computer`, `canvas`, `video`, `artifacts`, `memory` and `swarm`.
`video` lists 20 first-class video tools: `video_open`, `video_models`, `video_generation_status`, `video_timeline_verify`, `video_generate_audio`, `video_generate`, `video_timeline_read`, `video_timeline_edit`, `video_motion_write`, `video_motion_blocks`, `video_motion_check`, `video_timeline_look`, `video_render_start`, `video_render_status`, `video_render_cancel`, `video_media_probe`, `video_media_transcribe`, `video_media_frame`, `video_media_import` and `video_project_package`.
It is additive to `canvas` (which still lists every Canvas tool), grants no discovery doors, drawing or design tools, and carries no listing tool, so pair it with `canvas` when the client has to list canvases.
Read-only mode drops its write and external tools (`video_timeline_edit`, `video_motion_write`, `video_media_frame`, `video_media_import`, `video_render_cancel`, `video_generate_audio`, `video_generate`, `video_media_transcribe`, `video_render_start`, `video_project_package`); external tools also need write permission. Unknown future tool names deny until explicitly classified. Listing, invocation, inherited child capabilities and retained native calls share authorization. External initialization guidance must not advertise disabled domains.
`video_motion_write` accepts exactly one of `html`, `from_block`, `from_preset` (`"product-orbit" | "cards-in-depth" | "audio-pulse"`), `scene3d` (`version: 1`, `rendererAbi: "motion3d-v1"`), or `patch_3d` (`1..64` typed scene/keyframe patch ops on an existing `clip` with `expected_version`), plus an optional `assets` map (`Record<string, string>`) binding logical keys to 40-hex SHA-1 hashes of registered project `.glb` models or image textures (`path` and `url` keys are refused); `video_media_import` imports worktree-confined `.glb`, audio, image, or video files into the project; `video_open` with `create.import_motion` imports a worktree-confined `.exec-motion` package; `video_timeline_read` with `{clip, source: true}` returns `.motion3d` `scene3d`, `assets`, `cues`, `audio_binding`, and `version` under the existing read grant.

Read-only is a server-enforced restriction, not an MCP annotation. It disables write and external effects, paid generation, delegation, messaging, stop and lease tools. Mixed-action tools remain conservatively unavailable. `memory_overview` is unavailable while it may repair generated indexes. Read-only status must not acknowledge the inbox. Internal authentication and read-reference bookkeeping do not authorize mutations to notes, indexes or documents.

Read-only does not create browser tabs, launch computer apps, open Canvas projects or use mutating artifact inspection. It is therefore not a promise that every domain can bootstrap a fresh usable session in read-only mode.

Memory is bound to the approved checkout/project; personal memory requires explicit consent. `all`, named projects, IDs and paths cannot expand that data scope. Memory remember can purchase a cloud classification decision, so it requires both write and external-effect permission. Current external-effect tools also mutate owned session/project state and require both permissions. Canvas discovery and generic nested tool doors retain exact worktree and effect checks. Existing paid-generation ownership, accounting and uncertain-outcome rules remain unchanged; an accepted purchase cannot be undone by revocation and is not automatically retried.

## External sessions and swarm

Each admitted stdio connection receives a restart-unique durable external session ID. A client may reuse one server process across multiple IDE chats; stdio does not establish a portable chat identity. Separate connections provide separate resource ownership. Workspace changes require new admission; they cannot silently retarget an existing session.

Only an effective swarm grant creates an external control run and passive `/root`. It has explicit external ownership, `trigger: external_mcp`, no parent conversation and no fabricated harness. The root attempt uses `interface_mode: external`. External is never an eligible child launch mode or role candidate. Real children are normal managed/terminal workers with real conversations where required.

The same canonical checkout uses the same lease/conflict key across connections. Two external sessions have different runs and mailboxes but cannot acquire independent writer authority for the same checkout through duplicate thread mappings. Outside IDE filesystem writes remain cooperative with those leases; MCP does not sandbox arbitrary IDE behavior.

Every service derives its actor from verified session ownership. Caller-provided run, worker, repository or conversation IDs never establish authority. Queue rows for an external parent bind its run/worker without pretending an external ID is a conversation FK. Queued work remains bounded by the run budget and owner deadline.

Children inherit the external owner's toolset/effect/data ceiling and revocation lineage. Missing or failed lineage lookup denies rather than producing unrestricted Conversation access. Issue, retry, recovery, discovery and effect-time authorization retain that ceiling.

Workers report to the durable Exec mailbox. External clients poll `orchestration_status`, wait and read reports. Generic MCP does not guarantee unsolicited model-turn injection into an IDE. An external swarm root does not confer Loop control; `loop_*` requires real Loop authority.

## Starting Exec for Canvas tools

On macOS an external stdio client with a saved `canvas` or `video` grant can
start Exec in the background. The relay considers startup only after receiving
the client's MCP `initialize` and then a `tools/list` or a `tools/call` in the
requested Canvas or video scope. Initialization itself can be answered offline.

- **Admission.** When execd is running but the native app is absent, execd
  validates the persisted registration, credential digest, checkout, expiry and
  effective toolsets. A valid grant awaiting the native principal receives
  `exec_unavailable`. Unknown, expired, revoked and mismatched grants are
  terminal refusals. If the installed socket is unavailable, the relay uses
  the packaged sibling execd's read-only grant verification with the credential
  on private stdin. An unavailable or invalid proof prevents launch. This
  startup check confers no service access. Native sign-in and normal
  authenticated external Hello remain required for tool access.
- **Launch.** The relay resolves symlinks and only accepts a canonical
  `Exec.app/Contents/MacOS/exec-mcp` executable. It launches that bundle
  with `/usr/bin/open -g -a <Exec.app>` and bounds the launcher process
  with the same deadline as the startup wait. Ordinary, per-run Canvas,
  and non-macOS sessions never auto-launch.
- **Readiness.** The relay completes MCP initialization replay before asking
  the authenticated hub for native Canvas/video provider readiness. The app
  publishes its provider after Studio state is managed. A tool excluded by
  scope or effects remains unavailable even with the provider ready.
- **Deadline.** Startup connect, writes, probes and launch share a 20-second
  deadline. A full expiry starts a 60-second backoff. During backoff, a
  subsequent request can check readiness with a single bounded probe and
  cannot relaunch. If an authenticated hub link is available at the deadline,
  the relay forwards the original list request and returns the hub's filtered
  catalog. A reachable hub that is waiting for native sign-in or that refused
  admission yields JSON-RPC -32000 with the corresponding message. A transient
  disconnect preserves a verified sign-in status for the current response,
  while launch still requires fresh proof. An unreachable hub with no verified
  startup status yields the empty offline list. A Canvas/video invocation
  still waiting for the provider returns retryable `provider_unavailable`.

The startup wait occupies the relay's stdio request loop, so other requests
from that client queue behind it for up to 20 seconds. Opening an IDE can
trigger startup when the IDE automatically lists tools. The stub has no
metrics sink for start or timeout counters.

## Revocation and lifecycle

Revoke, expiry, account change, stop and disconnect fence new effects. Durable descendant-stop intent is recorded before cleanup; active/queued calls are cancelled and native effects recheck current authority after waits and before dispatch. Dropping a pending response alone is not cancellation. Real work/resource ownership is retained until actual settlement.

The native browser, computer, artifact and Canvas adapters recheck the exact retained call and account epoch. An already accepted outside-world effect may finish after cancellation; the product must not claim it was rolled back. External root settlement proves Exec-owned work quiescence, not that an unrelated IDE stopped its own turn or stopped editing files.

Reconnect is fresh admission and a new session/run. It does not resurrect old roots. Startup reconciles old external sessions as disconnected. Completed results remain in existing history/retention paths. New sessions cannot assume ownership from a label or old process-local hub session number.

Browser, computer, Canvas and artifact tools require the native Exec provider. Daemon-backed tools retain their host availability rules. A remote IDE process cannot reach a local Unix socket automatically; remote transport and external Loop execution are outside this slice.

## Qualification

The Python stdio client under `scripts/mcp/` exercises standard client names and protocol negotiation. A passed protocol profile is not certification of that vendor's UI or native integration. Every real functional tool test needs valid disposable fixture inputs. Unavailable providers, denied tools and untested effects must be reported separately from successful calls.

Run touched test files while developing, then the repository's single full `scripts/agents/agent-verify` gate. Record actual native functional coverage separately from mock-provider and socket-contract coverage.

## Native work recovery limitation

A durable external work receipt follows the actual retained native task, host request or generation owner. The original authenticated native connection can complete its opaque receipt after grant revocation, account switch or sign-out; this cleanup grants no account or tool access. An external run cannot settle or be acknowledged while an unfinished receipt, queued child or unconfirmed child write lease remains.

A native connection loss, daemon restart or unconfirmed host exit is uncertainty, not proof that work finished. Unfinished receipts remain retained, affected runs stay `needs_human`, and the Console displays “Needs attention.” They continue counting against the finite work limit. Age, reconnect, a new account, a new native connection and a person's acknowledgement do not prove quiescence and cannot clear them.

The existing paid-generation settlement path is bound to its original live task and host connection. There is currently no persisted completion callback that can authenticate a finished job against a receipt owned by a lost native connection. There is also no supported human reconciliation action for these receipts. This is a release limitation: crash recovery preserves ownership but may require an operational investigation and can leave work blocked. Do not claim automatic full recovery or provide an unconditional production go-ahead until proven completion reconciliation and its recovery tests exist. Never delete a receipt or release an unconfirmed lease merely to unblock a run.
