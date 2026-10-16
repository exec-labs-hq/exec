# Core TypeScript Subsystem (Harness Host & Voice Input Host)

Local instructions for agents working within `packages/core/`.

## Architecture & Responsibilities

- `packages/core/` houses the TypeScript brain:
  - **Harness Host:** Vendor coding harness adapters (Claude Code, Codex, Pi, OpenCode), NDJSON transport, slash command dispatching, and model discovery.
  - **Voice Input Host:** Microphone capture coordination, realtime streaming, and final transcription delivery.
- This package never accesses Tauri APIs or executes direct SQLite queries. Persistence is mediated by host protocols and IPC events.

## Directory Hierarchy & Folder Map

```text
packages/core/
├── src/
│   ├── harness-host/         # Coding harness orchestration runtime
│   │   ├── packs/            # Vendor adapters (claude_code, codex, pi, opencode, antigravity_cli)
│   │   ├── transport/        # Transport layers (jsonRpc, jsonlRpc, acp, childProcessChannel)
│   │   ├── host.ts           # Session lifecycle coordinator
│   │   ├── adapter.ts        # HarnessAdapter interface contract
│   │   ├── registry.ts       # Pack registration and discovery
│   │   └── planPolicy.ts     # Safe repository command and read execution policies
│   ├── voice-input/          # Supervised voice capture runtime
│   │   ├── main.ts           # Entry point and command loop
│   │   ├── runtime.ts        # Audio session coordination
│   │   ├── prompt.ts         # Realtime instruction construction
│   │   └── accessToken.ts    # Ephemeral token minting
│   ├── exec-protocol/        # JSON schemas and code-generated TypeScript interfaces
│   ├── audio/                # Client bridge to exec-audiod engine (engineClient.ts)
│   └── diagnostics/          # Crash recording and telemetry types
├── test/                     # Unit & integration test suites (tsx --test test/*.test.ts)
└── scripts/                  # Code generation scripts (gen-protocol.mjs)
```

## Where to Create New Files

1. **New Vendor Coding Adapter:**
   - Place in `src/harness-host/packs/<vendor_name>/`.
   - Must implement `HarnessAdapter` from `adapter.ts`.
   - Strictly encapsulate vendor-specific RPC/stdio logic within the pack.
2. **New Transport Mechanism:**
   - Place in `src/harness-host/transport/`.
3. **Voice Input Capability:**
   - Place in `src/voice-input/`.
4. **New Unit or Integration Test:**
   - Place in `test/<feature-or-pack-name>.test.ts`.

## Modularity & File Size

- Strictly adhere to [`docs/architecture/modularity.md`](../../docs/architecture/modularity.md).
- Target file length is **< 300 lines**.
- Adapter packs (under `src/harness-host/packs/`) must be isolated, self-contained, and stay **< 250 lines**.
- Avoid expanding `host.ts` into a god-object; extract protocol handlers, session trackers, and lifecycle supervisors.
- Memory daemon cancellation uses `Control::Cancel` frame, not immediate `SIGKILL`.

## Protocol Schema Synchronization

Whenever `protocol.schema.json` is modified, you must regenerate and verify the schemas:

```bash
npm --prefix packages/core run protocol
npm --prefix packages/core run protocol:check
```

## Local Verification Gates

Run the one parallel gate runner (see `.agents/skills/fast-test-case-verify/SKILL.md`), never the commands one by one:

```bash
bash scripts/agents/agent-verify --only core-typecheck,core-lint,core-protocol,core-test
```

Don't run all of the test cases all at the same time while checking or testing the feature. Instead, run specific test cases that you actually changed, you have actually created, or the files that you have actually changed. This will actually save a lot of time.
