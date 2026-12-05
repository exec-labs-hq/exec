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

## Getting started

Requires macOS, Node.js 20+, Rust stable, Go 1.25+, Docker, and `brew install cmake meson ninja pkg-config`.

```bash
make install            # install dependencies
cp .env.example .env    # set EXEC_OSS_MODE=true to run without a hosted account
make engine             # build the audio engine
make dev                # Postgres, API, Vite and the desktop app
```

Run `make help` for all targets, and `bash scripts/agents/agent-verify` before opening a pull request.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Report security issues through [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
