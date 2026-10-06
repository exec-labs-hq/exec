# Interface Contract: Agent Tools over MCP

How managed coding agents reach Exec's built-in browser (`browser_*`), Computer use (`computer_*`), and internal Loop tools.
Source of truth for shapes and limits: `apps/desktop/src-tauri/crates/exec-mcp-protocol`.

## Topology

```text
agent ──stdio──▶ exec-mcp ──<data_root>/mcp.sock──▶ execd MCP hub ──▶ providers
                 (stub)       (0600, peer uid)       (exec-mcp-hub)     └─ "app": the Exec app's tools,
                                                                          over its native daemon connection
```

- One transport for agents: the stdio program `exec-mcp`, installed beside `execd`.
- One hub, inside execd. Providers own tools; the hub owns sessions, routing, admission, and deadlines.
- `mcp.sock` is separate from `execd.sock`: agents reach tools and never execd operations.
- Agent configuration holds a path only. No port and no secret, so it cannot go stale and is never removed.

## Delivery to agents

| Agent | How `exec` is attached | Owner |
| :--- | :--- | :--- |
| Codex | `-c mcp_servers.exec.{command,args,env_vars}` per launch | `packages/core/src/harness-host/mcp/execMcpServer.ts` |
| Claude Code | SDK `mcpServers.exec` (`type: stdio`) | same |
| ACP agents (Copilot, Grok, Kimi) | stdio server on `newSession` and `resumeSession` | same |
| OpenCode | `OPENCODE_CONFIG_CONTENT` `mcp.servers.exec` (`type: local`) | same |
| CLI agents (Antigravity, Copilot, Qwen, Grok, Command Code, Droid) | user-wide `mcp add exec <path>`, once per execd process | `exec-domain/src/mcp_registration.rs` |
| Cursor (terminal) | `.cursor/mcp.json` `exec` -> `exec-mcp` on the terminal's PATH | `exec-domain/src/pty/browser_mcp_config.rs` |

execd receives `EXEC_MCP_COMMAND` (stub path) and `EXEC_MCP_SOCKET` from the app and passes them to every agent it launches.
The stub falls back to Exec's standard data directory when `EXEC_MCP_SOCKET` is absent.

## Wire

- Framing: one JSON message per line, at most 1 MiB, both on stdio and on `mcp.sock`.
- Handshake (stub to hub, before MCP): `{"t":"hello","v":1,"client":"exec-mcp/<version>"}`.
  The hub answers `{"t":"welcome","v":1}` or `{"t":"rejected","code","message"}` and closes.
  A managed conversation supplies `token` from `EXEC_MCP_TOKEN`; the hub verifies it before admitting the session. Unknown, expired, or revoked tokens fail closed. Tokenless sessions never receive Loop tools.
- MCP versions: `2025-06-18`, `2025-03-26`, `2024-11-05`, negotiated; the newest is answered for an unknown one.
- Methods: `initialize`, `ping`, `tools/list`, `tools/call`, `notifications/cancelled`; the hub sends `notifications/tools/list_changed`.
- A success is text content (the value as JSON, also `structuredContent` when an object), then at most one `image` content item (`image/jpeg` or `image/png`, base64).
- A tool failure is a `tools/call` result with `isError: true` and `structuredContent: {code, retryable, message, details?}`. `details`, when supplied, is a bounded object containing only recovery context safe for the calling agent.
  JSON-RPC errors are only for protocol faults (bad JSON, unknown method or tool, non-object arguments).

## Tool descriptor

`name` (`<group>_<verb>`, lowercase), `title?`, `description`, `inputSchema` (object), `effect` (`read` | `write` | `external`), `timeoutMs?` (default 15 s, at most 120 s), `maxInFlight?`.
Agents see `effect` as `readOnlyHint` and `openWorldHint`.
Fields are additive: new ones are optional, and an unknown error code reads as `internal`.

## Error codes

| Code | Retryable | Meaning |
| :--- | :--- | :--- |
| `exec_unavailable` | yes | Exec is not running, or stopped mid-call |
| `provider_unavailable` | yes | The owner of the tool (the app) is not running |
| `busy` | yes | Too many calls in flight |
| `timeout` | yes | The deadline passed |
| `cancelled` | no | The agent cancelled |
| `not_allowed` | no | Not available to this session |
| `invalid_arguments`, `not_found`, `tool_failed`, `internal` | no | As named |

## Limits

64 sessions, 8 calls in flight per session, 64 in total, per-tool `maxInFlight`, 256 KiB of text and 640 KiB of base64 image per result, 2 s handshake, 5 s write timeout.
The app runs at most 8 calls at once and answers `busy` beyond that.

## Daemon wire frames (app <-> execd, native shell connection only)

- app -> execd: `tool_catalog {tools, instructions?}` once per connection, `tool_result {call_id, outcome}`.
  `outcome` is `{status: "ok", value, image?}` or `{status: "error", error}`; `image` is omitted when absent.
- execd -> app: `tool_call {call_id, session, tool, arguments, timeout_ms}`, and `tool_session_ended {session}` when an agent session ends (best effort; the app also forgets every session when its connection ends).
- A reconnecting app replaces its registration; a disconnect fails its in-flight calls with `provider_unavailable`.

## Tool groups

| Group | Owner | Notes |
| :--- | :--- | :--- |
| `browser_*` (10) | `src/browser/mcp/provider.rs` | Each agent session (one chat) works in its own tabs: `browser_open` returns a tab number that every page tool takes as `tab`; `browser_tabs` and `browser_close` manage them. A chat reaches only its own tabs; calls on one tab take turns, different tabs run in parallel; 8 tabs per chat, 24 in total. `browser_tabs` returns the caller's tabs plus exact session and global capacity. A full limit returns retryable `busy` with the active count, limit, and only the caller's tab numbers, so it can close one it owns before retrying. When the session ends its tabs stay open for the person. A new tab holds scripts until its first page commits: reads retry until then, actions wait for it and run once. |
| `computer_*` (5) | `src/computer/tools.rs` | One desktop app on the agent display. `computer_open` is bounded to one active session and returns retryable `busy` with `1 of 1` recovery context before a second app can replace it. The agent cannot close the global session because the current implementation has no session-scoped ownership; the person closes it from the Console. Input is refused unless a session is open and the person has not taken over, and every click must land on the agent display. Typing first brings the session's app to the front (a harness that asks for approval moves focus to Exec between calls) and stops if it loses focus. Actions run one at a time. `computer_frame` returns the display as an image whose pixels are click points. |

The app registers both as one provider (`src/agent_tools.rs`).
The Console's live mirror reads frames from the `exec-computer://` scheme, answered only for the Console webview (`src/computer/frame.rs`).
Posting input needs Exec's Accessibility permission; a missing grant is reported to the agent as a fixable failure.

## Adding a tool domain

1. Needs a window: an app provider. Headless: an in-process execd provider.
2. Declare descriptors, implement `Provider { catalog, call, cancel }`, register it.
3. Add conformance cases and one real-agent end-to-end check.
No change to the stub, the hub, the descriptor, or any harness adapter.

## Internal managed-agent Loop scope

A managed conversation receives a random per-conversation capability through its
process environment, never a command argument, log, or user-wide agent config.
SQLite stores only its SHA-256 digest. Verification binds the account, workspace,
conversation, and optional Run. The native account lease is revalidated for each
call. Closing or stopping the conversation, signing out, or switching accounts
revokes access, including already-open MCP sessions. Expiry is the pursuit
deadline plus bounded grace, capped at twelve hours.

Loop tools are provided inside execd and work while the Console is absent. The
caller cannot choose a user, Loop, or Run ID. Each descriptor has `scope: loop_run`,
a ten-second deadline, and one call in flight per tool:

| Tool | Input | Result |
| :--- | :--- | :--- |
| `loop_status` | `{}` | Frozen goal and agent settings, current attempt, deadline, plan progress, prior summary |
| `loop_history` | `{limit?: 1..10}` | Newest bounded pursuits of the caller's Loop |
| `loop_report` | `{status, summary, report?}` | `accepted`, `next`, and recovery instructions |

`status` is `achieved`, `continue`, or `blocked`. Summary is required and bounded
at 4096 bytes; report is optional and bounded at 65536 bytes. The same accepted
verdict replays without repeating settlement; a different verdict fails.
Achievement requires every child request to finish. Required plans must be
readable, valid, and done with no unchecked checklist items. Missing or open
plans return `accepted: false, next: keep_working`; they never silently achieve
or trigger worktree cleanup. A blocked report preserves the owned Run page and
asks the person for an answer. Resume uses the person's authenticated request
and a stable request ID to create a new pursuit using current Loop settings
and a new deadline. Automatic Continue preserves the admitted pursuit settings
and deadline. Accepted terminal reports stop the exact managed parent,
cancel outstanding children when required, and revoke its capability.

Internal worker delegation stays behind the owned Run operations
`run_delegation_status`, `run_list_workers`, `run_acknowledge`, and
`run_resume_wakes`. The SessionService start, status, prompt, and stop interfaces
are internal lifecycle operations; they do not publish external client tools.
Parent reports and shutdown wait on the durable child state, with bounded
admission, cancellation, and retry policies.

The later external MCP slice is excluded: public clients and tools, client
grants, V66, MCP Settings, external standalone Runs, and terminal-agent Loop
execution are not part of this contract.
