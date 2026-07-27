# Naming Contract

Brand names, binary names, IPC identifiers, and copy standards.
Inconsistent naming breaks user trust and makes grep useless.

## Product Names

| Concept | Correct | Forbidden |
|---|---|---|
| Product name | `Exec` | Vox, V-O-X, vox |
| Main window/surface | `Exec Console` | Vox Hub, Hub, The Hub |
| Audio engine binary | `execd` | voxd, Vox Daemon |
| Memory engine binary | `execm` | voxm, Vox Memory |
| Core TS package | `exec-core` | voxy, vox-core |
| CLI binary | `exec` | vox |

## Binary and Crate Names

| Location | Name |
|---|---|
| `packages/engine/execd/Cargo.toml` | `name = "execd"` |
| `packages/memory/execm/Cargo.toml` | `name = "execm"` |
| `packages/core/package.json` | `"name": "exec-core"`, `"bin": { "exec": ... }` |
| `apps/desktop/package.json` | `"name": "app-native"` (unchanged - this is the Tauri package) |

## Tauri Identifiers

| Identifier | Value |
|---|---|
| Bundle ID | `com.exec.app` |
| Deep link scheme | `exec` (produces `exec://`) |
| Keychain service | `com.exec.app` |
| macOS URL type name | `com.exec.app.auth` |
| Tray icon ID | `exec-tray` |
| Nav hotkey thread | `exec-voice-key-tap` |
| Overlay window label | `overlay` |
| Hub window label | `hub` |
| Toast window label | `toast` |
| Onboarding window label | `onboarding` |
| Auth window label | `auth` |

## IPC Command Names

IPC commands use snake_case in Rust and camelCase in TypeScript.
The Tauri `rename_all = "snake_case"` attribute handles conversion.

| Rust function | TypeScript export | Purpose |
|---|---|---|
| `open_exec_console` | `openExecConsole` | Open and route the hub window |
| `restart_exec` | `restartExec` | Controlled app relaunch |
| `quit_exec` | `quitExec` | Controlled app exit |
| `restart_core_service` | (internal) | Restart the core runtime |
| `get_service_health` | `getServiceHealth` | Pull current health state |

Never create IPC commands with `open_hub`, `openHub`, or any variant containing "hub" or "vox".

## IPC Event Names

Events use kebab-case with a namespace prefix:

| Event | Direction | Purpose |
|---|---|---|
| `service:health` | Rust → TS | Core/audio health state changes |
| `exec:core-runtime-failed` | Internal Rust only | Triggers bounded recovery |
| `hub:navigate` | Rust → TS | Route the hub content pane |
| `state:changed` | Rust → TS | Sidecar session state |
| `auth:changed` | Rust → TS | Auth state |
| `perms:changed` | Rust → TS | TCC permission state |
| `memory:result` | Rust → TS | execm search results |
| `memory:stats` | Rust → TS | execm resource counters |
| `audio:level` | Rust → TS | Mic level for waveform |

## Wire Protocol Values

The sidecar wire protocol contains string-valued enums.
These are part of the serialized protocol and must match between TypeScript and Rust.

`TranscriptKind`: `"you"`, `"exec"`, `"tool"`, `"result"`, `"error"`, `"system"`
- The agent-speech kind is `"exec"`, not `"vox"`.
- This is encoded in `protocol.schema.json` and regenerated into `protocol.generated.ts` and the Rust generated types.

`ExecState`: `"idle"`, `"locked"`, `"listening"`, `"thinking"`, `"acting"`, `"narrating"`, `"awaiting"`, `"error"`
- The Rust type is `ExecState` (not `VoxState`).
- The TypeScript type is `ExecState` (exported from `protocol.generated.ts`).

## Environment Variable Names

All env vars use the `EXEC_*` prefix. No `VOX_*` remains.

| Current | Meaning |
|---|---|
| `EXEC_API_BASE_URL` | API base URL |
| `EXEC_ENGINE_PATH` | Explicit execd path |
| `EXEC_MEMORY_ENGINE_PATH` | Explicit execm path |
| `EXEC_TS_ROOT` | Explicit exec-core package root |
| `EXEC_ACCESS_TOKEN` | Dev-only access token |
| `EXEC_AUTH_JWT_SECRET` | JWT signing key |
| `EXEC_AUTH_COOKIE_HASH_KEY` | Cookie HMAC key |
| `EXEC_AUTH_COOKIE_BLOCK_KEY` | Cookie AES key |
| `EXEC_PUBLIC_URL` | API public URL |
| `EXEC_APP_AUTH_CALLBACK_URL` | OAuth callback URL |
| `EXEC_API_POSTGRES_*` | Database config |
| `EXEC_LITE` | Reduce frame rate |
| `EXEC_ASCII` | Force ASCII mode |

## Go Module Path

```
github.com/exec/api
```

All internal Go imports use this path. Never `github.com/vox/api`.

## HTTP Header

Internal user identification header: `X-Exec-User`
Not `X-Vox-User`.

## Docker Names

| Resource | Name |
|---|---|
| API binary | `exec-api` |
| Migrate binary | `exec-migrate` |
| API container | `exec-api` |
| Postgres container | `exec-api-postgres` |
| Bifrost container | `exec-bifrost` |
| Postgres data volume | `exec-api-pgdata` |
| Bifrost data volume | `exec-bifrost-data` |

## Config and Data Paths

| Path | Purpose |
|---|---|
| `~/.exec/` | User config, models, skills, hooks |
| `~/.exec/models/` | ONNX perception models (Silero VAD, Smart Turn) |
| `~/.exec/config.json` | User preferences |
| `~/Library/Application Support/com.exec.app/exec.db` | Desktop SQLite database |

## Copy Standards

These rules apply to all user-visible strings:

- Product name is `Exec` with a capital E.
- Never use "V-O-X", "Vox", or any variant.
- Never use the em dash (—). Use a plain dash (-) instead.
- Do not use exclamation marks in error messages.
- Do not use passive voice for actions. "Exec stopped" not "The service was stopped."
- Do not end error messages with a period if they are short phrases. Use periods for full sentences.
- Window titles: `Exec`, `Welcome to Exec`, `Sign in to Exec`.
- LocalStorage keys: `exec.onboarding.step`, `exec.appearance`, `exec:model-profile`.
- DOM IDs: `exec-dev-bar`, `exec-hub-dev-bar`, `exec-onb-dev-bar`.
