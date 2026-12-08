<p align="center">
  <img src="assets/exec-wordmark.svg" alt="Exec" height="44" />
</p>

<h3 align="center">Native Voice-First Desktop Workspace for Coding Agents</h3>

<p align="center">
  Talk to Claude Code, Codex, Pi, OpenCode and other agents.<br />
  Run them in parallel, in isolated Git worktrees, from one native app.
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg" /></a>
  <a href="CONTRIBUTING.md"><img alt="PRs welcome" src="https://img.shields.io/badge/PRs-welcome-brightgreen.svg" /></a>
  <img alt="Platform: macOS" src="https://img.shields.io/badge/platform-macOS-lightgrey.svg" />
</p>

<p align="center">
  <img src="docs/assets/exec-demo.gif" alt="Exec: voice control, an agent turn, a parallel swarm, and an Exec Canvas design" width="900" />
</p>

## Why Exec

Coding agents are powerful, but each one lives in its own terminal and its own loop.
Exec does not replace them.
It puts the agents you already use in one desktop app, adds your voice as the main way to drive them, and gives them shared tools.

- **Voice first:** hold a key to talk to your agent, or dictate into any app.
- **Bring your own agent:** one interface for every supported harness.
- **Parallel by default:** swarms of agents, each in its own worktree.
- **Everything in one place:** terminal, files, diffs, browser, plans, loops, reviews, memory, design canvas and video editor.
- **Local first:** your code and memory stay on your machine.

**Supported agents:** Claude Code, Codex, Pi, OpenCode, Antigravity CLI, Copilot, Cursor, Grok Build, Kimi Code, Hermes, Muse Code, OMP, and any ACP-compatible agent.

## What you can do

### Talk to your agents
Hold a key to speak a prompt, or dictate into any app on your Mac.
Speech is captured by a native audio engine with echo cancellation and voice activity detection, so it works with speakers on.
Voice and dictation history is kept locally.

### Run many agents at once
Start a task and Exec gives it its own Git worktree.
Run several agents side by side, or a swarm that splits one job into parts.
Each agent works in isolation, so one run never overwrites another.
Review and merge the results from the same window.

### Plan, loop and review
- **Plans:** write a plan folder, then let an agent work through it step by step.
- **Loops:** recurring runs that check, retry and report on their own.
- **Reviews:** an agent reviews your worktree and records findings you can re-check later.

### Work in one place
Terminal, file browser, source control with diffs, an in-app browser, memory notes and usage tracking sit beside the conversation.
You do not switch apps to see what an agent changed.

### Design and edit video
- **Exec Canvas** is a design surface agents can draw on through tools, and that you can edit by hand.
- **Video editor** is a timeline with motion graphics blocks, captions and export.

### Use Exec's tools from other editors
Cursor, Antigravity and other MCP clients can call Exec's Canvas and video tools.
If Exec is closed, the connection starts it in the background and waits for the tools to appear.
Connections are approved per workspace and can be revoked at any time.

## Privacy and your data

- **Local first.** With `EXEC_OSS_MODE=true` no account is needed and nothing leaves your machine except calls you make to your own agent providers.
- **Keys stay put.** Provider keys are stored in your macOS Keychain or local `.env`, never in the app bundle.
- **Logs are redacted at the source.** Tokens, credentials and home paths are masked before they are written.
- **You control usage data.** Turn it off in Settings, Privacy and Data, or set `DO_NOT_TRACK=1`.
- **Report a problem.** Settings, Privacy and Data builds a redacted diagnostics zip in your Downloads folder and opens a GitHub issue.
  Nothing is uploaded until you attach the file and press Submit.

## How it works

```mermaid
flowchart LR
    UI["Console UI<br/>React"] <-->|typed IPC| Host["Desktop host<br/>Rust, Tauri"]
    Host -->|supervises| Core["Harness host<br/>Node"]
    Host -->|supervises| Audio["Audio engine<br/>Rust"]
    Host -->|supervises| Other["Canvas host, memory daemon,<br/>MCP hub"]
    Core <-->|JSON-RPC, ACP| Agents["Claude Code, Codex,<br/>Pi, OpenCode, ..."]
    Agents <-->|MCP| Other
    Host <-.->|optional| API["Cloud API<br/>Go"]
```

- The **UI** is untrusted. It only draws screens and calls the host.
- The **Rust host** owns state, secrets and every child process.
- The **harness host** turns each agent's protocol into one common event stream.
- Agents call back into Exec (browser, canvas, memory, delegation) through **MCP tools**.
- The **cloud API** is optional. With `EXEC_OSS_MODE=true` everything runs locally.

## Repository map

| Path | What it is |
| :--- | :--- |
| `apps/desktop/ui` | Console frontend, one folder per feature under `features/` |
| `apps/desktop/src-tauri` | Rust desktop host and its internal crates (domain logic, daemon, MCP hub, memory) |
| `apps/desktop/native` | Swift helpers for media and notifications |
| `packages/core` | Harness host, one adapter per agent, voice input runtime |
| `packages/engine` | `exec-audiod`, the low-latency audio engine |
| `packages/studio` | Exec Canvas engine and headless host |
| `packages/editor` | Video editor model, compiler and motion kit |
| `services/api` | Optional cloud API (Go, Postgres) |
| `docs` | Architecture notes and contracts, start at [`docs/INDEX.md`](docs/INDEX.md) |

## Install

Download the latest DMG from [Releases](https://github.com/exec-labs-hq/exec/releases/latest): `Exec-macOS-arm64.dmg` for Apple Silicon or `Exec-macOS-x86_64.dmg` for Intel.
Exec is not notarized yet, so macOS asks you to confirm the first launch.
Open the app once, then go to System Settings, Privacy & Security, and choose Open Anyway.
Or run `xattr -dr com.apple.quarantine /Applications/Exec.app`.
Later updates install from inside the app and skip this step.

## Getting started

To build from source instead:

Requires macOS, Node.js 20+, Rust stable, Go 1.26+, Docker, and `brew install cmake meson ninja pkg-config`.

```bash
make install            # install dependencies
cp .env.example .env    # set EXEC_OSS_MODE=true to run without a hosted account
make engine             # build the audio engine
make dev                # Postgres, API, Vite and the desktop app
```

Run `make help` for all targets, and `bash scripts/agents/agent-verify` before opening a pull request.

## Project status

Exec is early and moves fast.
macOS on Apple Silicon and Intel is supported. The Intel build is verified in CI on a native Intel runner.
The agent adapters track each vendor's CLI, so a vendor update can occasionally break an integration until it is patched.
Bug reports with a diagnostics zip help the most.

## Troubleshooting

- **An agent shows "not installed".** Install its command line tool and make sure it is on your `PATH`, then reopen the agent picker.
- **No microphone input.** Allow Exec in System Settings, Privacy and Security, Microphone.
- **Something broke.** Use Settings, Privacy and Data, Report a problem.
- **Build fails on audio dependencies.** Run `brew install cmake meson ninja pkg-config` and retry `make engine`.

## Documentation

- [Architecture overview](docs/ARCHITECTURE.md) and [documentation index](docs/INDEX.md)
- [IPC contract](docs/contracts/ipc.md), [MCP contract](docs/contracts/mcp.md) and [external MCP clients](docs/contracts/external-mcp.md)
- [Testing](docs/architecture/testing.md), [security](docs/architecture/security.md) and [design system](docs/architecture/design-system.md)

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Report security issues through [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
