# Pi and Exec tools

Exec loads its own extension into each tool-enabled Pi process. Core owns one
official MCP SDK connection and `exec-mcp` child per conversation. The extension
discovers the authorized catalog and forwards tool calls through an inherited
private pipe. New first-party tools require no Pi-specific wrappers.

```text
Pi extension -> private fd3 -> Core MCP SDK -> exec-mcp -> existing Exec hub
```

This works across Pi `0.84.1` through `0.87.1` and `1.3.0+` using Pi's public
extension API. It does not require Pi's newer native MCP implementation, change
the user's Pi installation, or modify global Pi settings. Pi-owned third-party
MCP configurations (`mcp.json`) remain independent and never duplicate `exec-mcp`.
The minimum supported baseline is Pi `0.84.1` (which provides `agent_settled`,
`getAllTools()` `sourceInfo.path`, `tool_result` error overrides, and terminating
`tool_call` blocks), reinforced by runtime capability checks on the `ExtensionAPI`
surface. The extension supports Exec's text, JSON, PNG and JPEG contract;
arbitrary MCP resources, prompts, elicitation and OAuth are outside this path.

## Ownership and credentials

- Reuse `execMcpForSession` for executable, socket, capability and scope.
- Deliver credentials only to the owned MCP child. Pi, its shell commands,
  other extensions and the private pipe receive no MCP token.
- Preserve existing session delegation/planning environment and user prompts.
- Tool-free sessions load no extension, open no private pipe and start no MCP
  client, even when the host has MCP configuration.
- Normal child spawning does not inherit fd3 into descendants. Pi extensions
  still run with the user's OS permissions and must be trusted.
- Never persist capabilities in Pi configuration, history or a bootstrap file.

## Startup and scope

Core initializes MCP with a shared eight-second startup deadline. The extension
must acknowledge the exact live catalog revision, effective active tool names
and expected Pi session file before readiness. Catalog conflicts fail rather
than replace user tools. Ordinary chat remains usable after an optional MCP or
extension-registration failure, once MCP cleanup is confirmed, and records the
unavailable-tools activity once on the first admitted turn.

Canvas uses the existing exact scoped descriptor and `--canvas-only`. The
trusted stub forwards MCP only after a validated Canvas-principal welcome;
offline/refused admission returns an empty catalog. Core additionally requires
Canvas-only tools including `canvas_list` and `canvas_screenshot` before Pi starts.

Current production non-Canvas MCP tokens are issued only by the Loop engine,
with a Run identity. They require `loop_status` and `loop_report`. General
conversation capabilities without a Run would require an explicit trusted scope
contract before this assumption changes. Delegation capabilities are separate.

A missing capability or failed required attachment never falls back to ordinary
access. Known loss of a scoped private channel prevents the next prompt. Because
Pi catches `before_agent_start` exceptions, a scoped refresh failure also
deactivates built-in fallback tools (`setActiveTools([])`), notifies Core over
the private pipe to invalidate readiness, aborts on `agent_start`, blocks any
`tool_call` with `terminate: true`, and arms a bounded process-stop backstop in
Core so the active turn settles once as `failed`. Unrelated user-extension
errors are ignored. Native Canvas and Loop eligibility tables include Pi;
adapter readiness remains required.

## Calls and lifecycle

- Preserve JSON Schema, tool errors, structured content and actual image bytes.
  Console transcript images use binary content storage instead of base64 JSON.
- Bound private and MCP JSON-RPC frames to 1 MiB (including UTF-8 encoding,
  JSON escaping, tool names, request IDs and envelope overhead) and active tool
  calls to eight. SDK calls have 125 seconds for the hub's maximum 120-second
  operation; private forwarding adds five seconds.
- Metadata changes refresh at safe Pi boundaries. Withdrawn closures refuse calls;
  unrelated active tools remain unchanged. Catalog refresh never queues tool calls.
- Typed error classification preserves distinct safe messages for withdrawn tools,
  concurrency limits, oversized requests and unavailable connections while
  redacting arbitrary provider exceptions. Cancellation, SDK timeout or
  connection loss after dispatch reports that the tool action may have completed.
  No automatic tool-call or prompt replay occurs after uncertain outcomes.
- Reload keeps one process-owned pipe reader, rejects stale runtimes and preserves
  scope guards. Ordinary session switching remains available; scoped switching and
  forking are blocked except the exact authorized resume transition once.
- Keep both child owners until physical exit is observed. Concurrent cleanup shares
  one attempt; uncertain cleanup remains retained for retry through the host.
- Ordinary resume reconnects without an old token. Privileged cold resume requires
  fresh authorization and remains outside the existing public resume contract.

The normal Core build compiles the extension beside the adapter. Existing runtime
staging copies Core's complete `dist` and installs the SDK as a production dependency.
No developer checkout path or globally installed MCP package is required.

## Focused verification and physical QA

Focused coverage lives in `packages/core/test/piMcp*.test.ts`, alongside existing
Pi pack, stream and tool-free regression tests. The real-vendor smoke is explicit:

```bash
cd packages/core
EXEC_PI_SMOKE_BINARY=/absolute/path/to/pi npx tsx --test test/piMcpRuntime.test.ts
```

It isolates Pi configuration and sessions in a temporary folder, performs real
MCP forwarding through a fixture server, and checks reload, resume, descendant
isolation, scoped startup and shutdown without contacting a model provider.
Set `EXEC_PI_SMOKE_COMPILED=1` after the Core build to exercise compiled runtime files.

For physical QA, rebuild/restart the development app so the changed daemon and Core
are loaded, then use a new Pi conversation to browse a page, create/inspect an
artifact, capture a computer screenshot, perform a Canvas edit, and report one Loop
Run. Verify ordinary resume, interruption and two simultaneous chats as well.
