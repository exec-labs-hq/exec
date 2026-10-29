# External MCP qualification client

Python 3.11 or newer; standard library only. This simulates Cursor, VS Code, Claude Code, Zed and Windsurf initialize profiles over real subprocess stdio. It does not run or certify the vendor applications. It requires each profile's exact protocol version in the reply, which qualifies Exec's relay against those profiles. It is not a test of generic MCP version negotiation.

Approve a connection in Exec Settings, copy its public connection ID and use the exact approved disposable checkout:

```bash
python3 scripts/mcp/external_client.py \
  --relay /absolute/path/exec-mcp \
  --connection PUBLIC_CONNECTION_ID \
  --workspace /absolute/disposable/checkout \
  --toolsets browser,computer,canvas,artifacts,memory,swarm \
  --client all --report /absolute/path/discovery.json
```

Discovery runs no tool. When the catalog is empty it sends one call with an unknown tool name, which only an offline or refused relay answers, to report the relay's fixed credential reason. The relay reads its credential privately from the OS credential store; this client never receives it. A working native provider is required for browser/computer/Canvas/artifact calls. Unpaired sessions have no tool authority, and Loop tools are deliberately excluded from external swarm grants.

Functional tests require explicit arguments and permission to mutate a disposable checkout. Save a manifest with ordered steps, for example:

```json
{
  "disposable": true,
  "workspace": "/absolute/disposable/checkout",
  "steps": [
    {"id": "opened", "tool": "browser_open", "arguments": {"url": "http://localhost:8000"}},
    {"tool": "browser_read", "arguments": {"tab": {"$ref": "opened.structuredContent.tab"}}},
    {"tool": "loop_status", "arguments": {}, "expect": "denied"}
  ]
}
```

Use the field names returned by the current tool schema. References resolve only earlier results; never put credentials in manifests. Supply fixtures for every visible tool and isolate resources separately for each profile; the five connections are separate sessions. Paid generation and memory classification require explicit external-effect permission and may incur real costs when included in the manifest.

```bash
python3 scripts/mcp/external_client.py \
  --relay /absolute/path/exec-mcp \
  --connection PUBLIC_CONNECTION_ID \
  --workspace /absolute/disposable/checkout \
  --toolsets browser,computer,canvas,artifacts,memory,swarm \
  --manifest /absolute/path/fixtures.json --call --require-coverage \
  --client all --report /absolute/path/functional.json
```

Without `--require-coverage`, only specified steps are tested. With it, an empty catalog or any visible tool without functional success fails. Expected denials verify access restrictions and do not count as successful tool coverage. Provider unavailability, missing fixture references, tool argument errors and missing expected tools fail. An explicitly expected unavailable result is a negative test, never proof that the tool works.

`--read-only` requests the additional server restriction and verifies discovery annotations. Read-only cannot bootstrap browser tabs or launch computer apps, and excludes mutating mixed-action tools. Add known denied tool names to the manifest to prove guessed calls cannot bypass filtering.

For an owned test MCP process, place `--command PROGRAM ARGUMENTS...` last. The subprocess transport bounds frames, output, notifications, startup failures and request deadlines. It drains stderr without publishing its content. Reports omit result bodies and image bytes; they retain only response-shape flags and verdicts.

Each profile has a 120-second total budget, including startup and calls. Use
`--total-deadline SECONDS` (at most 600) for slower fixture manifests. `--deadline`
bounds each individual request. Empty catalogs, mismatched protocol versions and
missing tools support fail qualification. The client answers server `ping` requests;
it advertises no roots, sampling or other client-side capabilities.

Run client regressions with:

```bash
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/mcp -p test_external_client.py
```

These tests deliberately use `fixture_peer.py`, which is not a native Exec tool provider. They run in the `mcp-python` gate of `scripts/agents/agent-verify`. Real daemon, native provider and full functional qualification must be reported separately.
