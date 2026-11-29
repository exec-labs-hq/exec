# Naming Contract

Brand names, binary names, IPC identifiers, and copy standards.
Inconsistent naming breaks user trust and makes grep useless.

## Product Names

| Concept | Correct | Forbidden |
|---|---|---|
| Product name | `Exec` | Vox, V-O-X, vox |
| Main window/surface | `Exec Console` | Vox Hub, Hub, The Hub |
| AI voice companion | `Baymax` (`Baymax` in compact UI) | Renaming the product or audio services after the companion |
| Audio engine binary | `exec-audiod` | voxd, Vox Daemon, execd |
| Future execution daemon binary | `execd` | exec-audiod |
| Core TS package | `exec-core` | voxy, vox-core |
| Studio TS workspace | `exec-studio` (`packages/studio`) | - |
| Editor TS package | `exec-video` (`packages/editor`, preserving `"exec-video"` Vite/TS alias and `video_*` MCP tools) | - |
| Media helper bundle | `exec-media` (`com.exec.app.exec-media`) | - |

## Binary and Crate Names

| Location | Name |
|---|---|
| `packages/engine/execd/Cargo.toml` | `name = "exec-audiod"` |
| `apps/desktop/src-tauri/crates/exec-daemon/Cargo.toml` | `name = "exec-daemon"`, binary `execd` |
| `packages/core/package.json` | `"name": "exec-core"` |
| `apps/desktop/package.json` | `"name": "app-native"` (unchanged - this is the Tauri package) |
| `packages/studio/package.json` | `"name": "exec-studio"` |
| `packages/editor/package.json` | `"name": "exec-video"` (folder `packages/editor`, TS/Vite alias `exec-video`) |
| `apps/desktop/native/exec-media/Info.plist` | `CFBundleIdentifier = "com.exec.app.exec-media"`, binary `exec-media` |

## Tauri Identifiers

| Identifier | Value |
|---|---|
| Bundle ID | `com.exec.app` |
| Keychain service | `com.exec.app` |
| Tray icon ID | `exec-tray` |
| Nav hotkey thread | `exec-voice-key-tap` |
| Overlay window label | `overlay` |
| Hub window label | `hub` |
| Toast window label | `toast` |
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
| `voice_settings_get` | `voiceSettingsGet` | Read this device's voice preferences and whether voice is running |
| `voice_keys_pause` | `voiceKeysPause` | Hold the voice keys while onboarding teaches them; not saved |
| `voice_settings_set` | `voiceSettingsSet` | Save the voice preferences (whole object, validated natively) |
| `voice_delegation_update` | `voiceDelegationUpdate` | Report what became of a request the person spoke, so the voice can say it |
| `voice_project_agent_get` | `voiceProjectAgentGet` | The agent saved for spoken work in one project (core operation) |
| `voice_project_agent_set` | `voiceProjectAgentSet` | Save that agent and optional model (core operation) |
| `voice_project_agent_clear` | `voiceProjectAgentClear` | Forget the saved agent (core operation) |
| `voice_realtime_record` | (internal) | The voice bridge records a call and its usage with the core, in order (core operation) |
| `companion_sync` | `companionSync` | The Console shows or hides the floating call pill and tells it what to draw |
| `companion_state` | `companionState` | The floating pill asks what to draw when it opens |
| `companion_action` | `companionAct` | The floating pill passes a control (mute, unmute, end, open Console) back |
| `companion_choose` | `companionChoose` | The floating pill passes the place, agent, model or effort the person picked for spoken work back |
| `companion_menu` | `companionMenu` | The floating pill makes its window taller or shorter for its destination, agent or model menu |
| `companion_menu_side` | `companionMenuSide` | The floating pill asks which side of itself a menu would open on, before it makes room |
| `voice_narrate` | `narrateLine` | Ask the voice to say one lesson line word for word |
| `screen_grant_begin` | `screenGrantBegin` | The Console lets the agent in one conversation look at the screen for the request just delivered |
| `screen_grant_end` | `screenGrantEnd` | The request is over: take the permission to look back |
| `voice_tool_result` | `voiceToolResult` | Answer a function the voice model called (`voice:tool_call`) |
| `usage_outbox_next` | - | Core operation: the next batch of usage waiting for the cloud |
| `usage_outbox_settle` | - | Core operation: mark a batch synced, or retire it when the cloud proved it can never accept it |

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

Exec-owned env vars use the `EXEC_*` prefix.
Vendor-defined keys retain their official names, such as `CLERK_SECRET_KEY`, `OPENAI_API_KEY`, and `ANTHROPIC_API_KEY`.
Public Vite variables use `VITE_*` and must never contain secrets.

| Current | Meaning |
|---|---|
| `EXEC_API_BASE_URL` | API base URL |
| `EXEC_ENGINE_PATH` | Explicit exec-audiod path |
| `EXEC_TS_ROOT` | Explicit exec-core package root |
| `EXEC_ACCESS_TOKEN` | Dev-only access token |
| `VITE_CLERK_PUBLISHABLE_KEY` | Public Clerk browser configuration |
| `CLERK_SECRET_KEY` | Server-only Clerk SDK credential |
| `CLERK_WEBHOOK_SIGNING_SECRET` | Server-only Clerk webhook verification secret |
| `CLERK_AUTHORIZED_PARTIES` | Allowed origins for Clerk `azp` validation |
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
| Postgres data volume | `exec-api-pgdata` |

## Config and Data Paths

| Path | Purpose |
|---|---|
| `~/.exec/` | User config, models, skills, hooks |
| `~/.exec/models/` | ONNX perception models (Silero VAD) |
| `~/.exec/config.json` | User preferences |
| `~/Library/Application Support/com.exec.app/exec.db` | Desktop SQLite database |

## Plans, Loops, Goals, Runs

| Word | Meaning | Where it lives |
|---|---|---|
| Plan | Memory for an agent session run. Markdown with a `status` line. Never knows a Loop. | `.exec/plans/EXE-<n>-<slug>/` |
| Loop | An automation in the Loops tab. Runs until its goal is achieved. | `loops` table, `.exec/loops/<slug>/` |
| Goal | The field of a Loop that says what must be true. It is used nowhere else. | `loops.goal` |
| Run | One agent session of work. `loop_id` is empty for a chat. | `runs` table, `.exec/runs/<run-id>/` |

Dependencies point one way: `loops -> runs -> orchestration` and `loops -> plans`.
`runs -> plans` and `plans -> anything` are forbidden.
Reviews live in `.exec/reviews/` and depend on nothing but plans files.
See `docs/architecture/loops-and-plans.md`.

## Copy Standards

These rules apply to all user-visible strings:

- Product name is `Exec` with a capital E.
- Never use "V-O-X", "Vox", or any variant.
- Never use the em dash (—). Use a plain dash (-) instead.
- Do not use exclamation marks in error messages.
- Do not use passive voice for actions. "Exec stopped" not "The service was stopped."
- Do not end error messages with a period if they are short phrases. Use periods for full sentences.
- Window titles: `Exec`, `Welcome to Exec`, `Sign in to Exec`.
- LocalStorage keys use the `exec.` namespace.
- DOM IDs use the `exec-` prefix.
