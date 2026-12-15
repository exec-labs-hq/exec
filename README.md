<h1 align="center">
  <a href="https://execlabs.tech/desktop"><img src="apps/desktop/src-tauri/icons/128x128@2x.png" alt="Exec" width="64" valign="middle" /></a> Exec
</h1>

<p align="center">
  <a href="https://github.com/exec-labs-hq/exec"><img src="https://img.shields.io/github/stars/exec-labs-hq/exec?style=flat&amp;label=%E2%98%85&amp;color=7C8AFF" alt="GitHub stars" /></a>
  <a href="https://github.com/exec-labs-hq/exec/releases"><img src="https://img.shields.io/github/downloads/exec-labs-hq/exec/total?style=flat&amp;label=downloads&amp;color=7C8AFF" alt="Total downloads across all releases" /></a>
  <a href="https://github.com/exec-labs-hq/exec/releases/latest"><img src="https://img.shields.io/github/v/release/exec-labs-hq/exec?style=flat&amp;label=release&amp;color=1f2937" alt="Latest release" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-7C8AFF?style=flat" alt="License: MIT" /></a>
  <a href="CONTRIBUTING.md"><img src="https://img.shields.io/badge/PRs-welcome-brightgreen.svg?style=flat" alt="PRs welcome" /></a>
  <img src="https://img.shields.io/badge/macOS%20%C2%B7%20Apple%20Silicon%20%26%20Intel-4493F8?style=flat-square" alt="Supported platform: macOS Apple Silicon and Intel" />
</p>

<p align="center">
  <sub><a href="docs/readme/README.zh-CN.md">中文</a> · <a href="docs/readme/README.ja.md">日本語</a> · <a href="docs/readme/README.ko.md">한국어</a> · <a href="docs/readme/README.es.md">Español</a> · <a href="docs/readme/README.fr.md">Français</a> · <a href="docs/readme/README.pt.md">Português</a> · <a href="docs/readme/README.tr.md">Türkçe</a> · <a href="docs/readme/README.ru.md">Русский</a> · <a href="docs/readme/README.uk.md">Українська</a></sub>
</p>

<h2 align="center">The voice-first workspace for coding agents.</h2>

<p align="center">
  Open source. Native macOS app. Bring your own Claude Code, Codex, Pi, OpenCode or Antigravity CLI, speak from any app, run parallel swarms in isolated Git worktrees, and build alongside a real terminal, browser, design canvas and video editor.
</p>

<h3 align="center"><a href="https://execlabs.tech/desktop"><ins>Download Exec</ins></a> &nbsp;·&nbsp; <a href="#install"><ins>Install via Terminal →</ins></a></h3>

<p align="center">
  <img src="docs/assets/readme-hero.jpg" alt="Exec Desktop on macOS showing a live Voice call pill, isolated Git worktree threads, and Claude Code completing a browser-verified fix" width="960" />
</p>

## Features

<table>
<tr>
<td width="50%" valign="middle">

### Voice from Any App

Hold left **Option** anywhere on your Mac to talk to your agent, or add left **Command** for hands-free mode. Speech runs through Exec's native Rust audio engine (`exec-audiod`) with echo cancellation and VAD, and answers play right back.

[Architecture →](docs/ARCHITECTURE.md) · [Desktop →](docs/architecture/desktop.md)

</td>
<td width="50%">
  <a href="docs/ARCHITECTURE.md"><picture><source srcset="docs/assets/readme-features/voice.webp" type="image/webp"><img src="docs/assets/readme-features/voice.poster.jpg" alt="Holding left Option on macOS triggers Exec's companion voice call pill while the agent fixes and verifies the issue" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### System-Wide Dictation

Hold left **Control** in any editor, browser, or terminal on your Mac and speak. Exec transcribes clean technical text straight to your cursor and keeps voice history local.

[Desktop →](docs/architecture/desktop.md)

</td>
<td width="50%">
  <a href="docs/architecture/desktop.md"><picture><source srcset="docs/assets/readme-features/dictation.webp" type="image/webp"><img src="docs/assets/readme-features/dictation.poster.jpg" alt="Holding left Control dictates technical instructions directly into the prompt input" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Every Agent, Side by Side

Run Claude Code, Codex, Pi, OpenCode, Antigravity CLI, Cursor, Copilot and more inside one console. Each task gets its own isolated Git worktree, so agents never collide on edits.

[System →](docs/architecture/system.md) · [Security →](docs/architecture/security.md)

</td>
<td width="50%">
  <a href="docs/architecture/system.md"><picture><source srcset="docs/assets/readme-features/agents.webp" type="image/webp"><img src="docs/assets/readme-features/agents.poster.jpg" alt="Claude Code, Codex and Pi tabs running concurrently across isolated Git worktrees" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Orchestrate Agent Swarms

Hand a complex job to one coordinator agent. It splits the work across multiple harnesses in isolated worktrees via MCP orchestration tools, tracks every worker live, and merges results back to you.

[Delegation →](docs/architecture/delegation/README.md) · [Contract →](docs/contracts/orchestration.md)

</td>
<td width="50%">
  <a href="docs/architecture/delegation/README.md"><picture><source srcset="docs/assets/readme-features/swarm.webp" type="image/webp"><img src="docs/assets/readme-features/swarm.poster.jpg" alt="A coordinator agent splitting a checkout task across four worker harnesses in isolated worktrees" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Personal Bots

Run standing agents outside any repository on recurring schedules or on demand. Bots work in the background and report back in their own chat when something needs your attention.

[Loops &amp; Plans →](docs/architecture/loops-and-plans.md)

</td>
<td width="50%">
  <a href="docs/architecture/loops-and-plans.md"><picture><source srcset="docs/assets/readme-features/bots.webp" type="image/webp"><img src="docs/assets/readme-features/bots.poster.jpg" alt="Personal background bots running inbox triage, standup and release checks independently" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Exec Canvas

Design screens beside your conversation on an infinite programmable canvas. Agents build editable frames using 24 MCP canvas tools, verify layout with screenshots, import `.fig` or `.pen` files, and export clean JSX and Tailwind.

[Design System →](docs/architecture/design-system.md) · [External MCP →](docs/contracts/external-mcp.md)

</td>
<td width="50%">
  <a href="docs/contracts/external-mcp.md"><picture><source srcset="docs/assets/readme-features/canvas.webp" type="image/webp"><img src="docs/assets/readme-features/canvas.poster.jpg" alt="Split view with chat on the left and editable mobile checkout screens drawn on Exec Canvas on the right" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Built-In Video Editor

Cut product videos and motion graphics with an AI editor chat docked directly over a multi-track timeline. Ask for a cut, let the agent place clips, titles and audio, preview real frames, and export.

[External MCP →](docs/contracts/external-mcp.md)

</td>
<td width="50%">
  <a href="docs/contracts/external-mcp.md"><picture><source srcset="docs/assets/readme-features/editor.webp" type="image/webp"><img src="docs/assets/readme-features/editor.poster.jpg" alt="Exec multi-track video timeline playing a launch teaser assembled by editor chat" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Agent-Driven Browser

Agents open your running app in the built-in browser to verify fixes, switch viewport presets to phone width, and pick exact DOM elements straight into chat without leaving the window.

[MCP Contract →](docs/contracts/mcp.md)

</td>
<td width="50%">
  <a href="docs/contracts/mcp.md"><picture><source srcset="docs/assets/readme-features/browser.webp" type="image/webp"><img src="docs/assets/readme-features/browser.poster.jpg" alt="In-app browser verifying responsive checkout layout at mobile width alongside DOM inspection" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Native PTY Terminals

Run raw CLI harnesses and local dev servers inside full PTY terminals that share the exact same Git worktree and files as your managed agent chats.

[IPC Contract →](docs/contracts/ipc.md)

</td>
<td width="50%">
  <a href="docs/contracts/ipc.md"><picture><source srcset="docs/assets/readme-features/terminal.webp" type="image/webp"><img src="docs/assets/readme-features/terminal.poster.jpg" alt="Codex CLI running inside a native PTY terminal tab sharing the worktree with chat tabs" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Markdown Plans

Track every task on a visual board backed directly by Markdown plan files in your repository, moving cleanly from planned to building, in review, and done.

[Loops &amp; Plans →](docs/architecture/loops-and-plans.md)

</td>
<td width="50%">
  <a href="docs/architecture/loops-and-plans.md"><picture><source srcset="docs/assets/readme-features/plans.webp" type="image/webp"><img src="docs/assets/readme-features/plans.poster.jpg" alt="Plans board tracking work across Building, In review and Done columns backed by Markdown checklists" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Local Memory

Agents save project and personal lessons as plain Markdown notes (`~/exec/memory/personal/`) with fast local recall and a reviewable diff preview before anything is stored.

[Memory →](docs/architecture/memory.md)

</td>
<td width="50%">
  <a href="docs/architecture/memory.md"><picture><source srcset="docs/assets/readme-features/memory.webp" type="image/webp"><img src="docs/assets/readme-features/memory.poster.jpg" alt="Local Memory view showing searchable project lessons and pending agent memory previews" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Autonomous Goal Loops

Schedule recurring checks or long-running goals so an agent investigates, retries, runs tests and reports back in its own worktree until the goal is achieved.

[Loops &amp; Plans →](docs/architecture/loops-and-plans.md) · [Contract →](docs/contracts/loops.md)

</td>
<td width="50%">
  <a href="docs/contracts/loops.md"><picture><source srcset="docs/assets/readme-features/loops.webp" type="image/webp"><img src="docs/assets/readme-features/loops.poster.jpg" alt="Loops console tracking recurring autonomous runs with Achieved and Needs you states" width="100%" /></picture></a>
</td>
</tr>
</table>

**Also in the box:**

- **[External MCP Server](docs/contracts/external-mcp.md):** Connect Cursor, Antigravity or Claude Code directly to Exec Canvas and Video tools over stdio MCP — auto-starting Exec cleanly when closed, with per-workspace approval.
- **[Live Artifacts](docs/architecture/intelligent-ui.md):** Agents publish sandboxed interactive HTML reports, diagrams and dashboards beside the chat with immutable version history.
- **[Unified MCP Tool Hub](docs/contracts/mcp.md):** One shared tool hub (`browser_*`, `computer_*`, `canvas_*`, `artifact_*`, `memory_*`, `loop_*`) available consistently across every coding harness.
- **[Remote Hosts over SSH](docs/operations/ssh-hosts-ubuntu.md):** Connect Ubuntu 24.04 SSH machines and run coding agents right where your code lives from the same window.
- **[Source Control &amp; Diff Reviews](docs/contracts/source-control.md):** Inspect inline diffs, run multi-agent code reviews, draft commits and pull requests, and monitor checks without switching apps.
- **[Privacy &amp; Keychain Security](docs/architecture/security.md):** Run completely offline with `EXEC_OSS_MODE=true`; keys stay in your macOS Keychain, logs redact credentials automatically, `DO_NOT_TRACK=1` locks usage metrics off, and **Settings &gt; Privacy &amp; Data &gt; Report a problem** generates a redacted diagnostics zip locally before anything leaves your Mac.

---

## Supported Agents

Bring your own agents — managed chat adapters and curated terminal CLIs run side by side, plus any ACP-compatible agent.

<p>
  <a href="https://docs.anthropic.com/en/docs/claude-code/getting-started"><kbd><img src="docs/assets/harnesses/claude-code.png" alt="Claude Code" width="16" valign="middle" /> Claude Code</kbd></a> &nbsp;
  <a href="https://help.openai.com/en/articles/11096431"><kbd><picture><source media="(prefers-color-scheme: dark)" srcset="assets/harnesses/codex-dark.png" /><img src="assets/harnesses/codex.png" alt="Codex" width="16" valign="middle" /></picture> Codex</kbd></a> &nbsp;
  <a href="https://pi.dev/docs/latest/quickstart"><kbd><img src="assets/harnesses/pi.svg" alt="Pi" width="16" valign="middle" /> Pi</kbd></a> &nbsp;
  <a href="https://opencode.ai/docs/"><kbd><img src="docs/assets/harnesses/opencode.png" alt="OpenCode" width="16" valign="middle" /> OpenCode</kbd></a> &nbsp;
  <a href="https://antigravity.google/docs/getting-started?tab=cli"><kbd><img src="assets/harnesses/antigravity-cli.png" alt="Antigravity" width="16" valign="middle" /> Antigravity</kbd></a> &nbsp;
  <a href="https://docs.cursor.com/en/cli/overview"><kbd><img src="docs/assets/harnesses/cursor.png" alt="Cursor" width="16" valign="middle" /> Cursor</kbd></a> &nbsp;
  <a href="https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli"><kbd><picture><source media="(prefers-color-scheme: dark)" srcset="assets/harnesses/copilot-dark.png" /><img src="assets/harnesses/copilot.png" alt="GitHub Copilot" width="16" valign="middle" /></picture> GitHub Copilot</kbd></a> &nbsp;
  <a href="https://docs.x.ai/build/overview"><kbd><picture><source media="(prefers-color-scheme: dark)" srcset="assets/harnesses/grok-build-dark.svg" /><img src="assets/harnesses/grok-build.svg" alt="Grok Build" width="16" valign="middle" /></picture> Grok Build</kbd></a> &nbsp;
  <a href="https://www.kimi.com/code/docs/kimi-code-cli/guides/getting-started.html"><kbd><img src="docs/assets/harnesses/kimi-code.png" alt="Kimi Code" width="16" valign="middle" /> Kimi Code</kbd></a> &nbsp;
  <a href="https://hermes-agent.nousresearch.com/docs/user-guide/cli"><kbd><img src="docs/assets/harnesses/hermes.png" alt="Hermes" width="16" valign="middle" /> Hermes</kbd></a> &nbsp;
  <a href="https://dev.meta.ai/docs/muse-code"><kbd><img src="assets/harnesses/muse-code.png" alt="Muse Code" width="16" valign="middle" /> Muse Code</kbd></a> &nbsp;
  <a href="https://omp.sh"><kbd><img src="assets/harnesses/omp.svg" alt="OMP" width="16" valign="middle" /> OMP</kbd></a> &nbsp;
  <a href="https://github.com/QwenLM/qwen-code"><kbd><img src="assets/harnesses/qwen-code.png" alt="Qwen Code" width="16" valign="middle" /> Qwen Code</kbd></a> &nbsp;
  <a href="https://github.com/mistralai/mistral-vibe"><kbd><img src="assets/harnesses/mistral-vibe.png" alt="Mistral Vibe" width="16" valign="middle" /> Mistral Vibe</kbd></a> &nbsp;
  <a href="https://docs.factory.ai/cli/getting-started/quickstart"><kbd><img src="assets/harnesses/droid.svg" alt="Droid" width="16" valign="middle" /> Droid</kbd></a> &nbsp;
  <kbd><img src="docs/assets/harnesses/prime-agent.png" alt="Prime Agent" width="16" valign="middle" /> Prime Agent</kbd> &nbsp;
  <kbd>+ any ACP or CLI agent</kbd>
</p>

---

## Install

### macOS — Apple Silicon & Intel

The fastest way to install Exec Desktop (automatically detects Apple Silicon `arm64` or Intel `x86_64`, verifies the download, installs to `/Applications/Exec.app`, and launches cleanly):

```bash
curl -fsSL https://execlabs.tech/install.sh | sh
```

_Or download a build directly:_

- **[Download from execlabs.tech](https://execlabs.tech/desktop)**
- Direct DMG builds: [macOS Apple Silicon (`arm64`)](https://github.com/exec-labs-hq/exec/releases/latest/download/Exec-macOS-arm64.dmg) · [macOS Intel (`x86_64`)](https://github.com/exec-labs-hq/exec/releases/latest/download/Exec-macOS-x86_64.dmg) · [All releases](https://github.com/exec-labs-hq/exec/releases/latest)

> **Note for manual DMG downloads:** Exec builds are not Apple-notarized yet. Use the terminal command above, or after dragging `Exec.app` to Applications run once: `xattr -dr com.apple.quarantine /Applications/Exec.app` (or open via **System Settings → Privacy & Security → Open Anyway**). Subsequent updates install in-app.

---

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

- The **UI** is untrusted; it renders screens and calls the host through typed IPC.
- The **Rust host** (`apps/desktop/src-tauri`) owns state, macOS Keychain secrets, permissions, and every child process.
- The **harness host** (`packages/core`) normalizes every vendor CLI and ACP adapter into one unified event stream.
- Agents call back into Exec (`browser_*`, `computer_*`, `canvas_*`, `artifact_*`, `memory_*`, `loop_*`) through the **MCP hub**.
- The **cloud API** (`services/api`) is optional. With `EXEC_OSS_MODE=true` everything runs locally.

### Repository map

| Path | What it is |
| :--- | :--- |
| `apps/desktop/ui` | Console frontend, organized by feature under `features/` |
| `apps/desktop/src-tauri` | Rust desktop host and internal crates (domain, daemon, MCP hub, memory) |
| `apps/desktop/native` | Swift helpers for media and notifications |
| `packages/core` | Harness host, per-agent adapters, MCP relay, and voice input runtime |
| `packages/engine` | `exec-audiod`, the low-latency Rust audio engine (CoreAudio, AEC, VAD) |
| `packages/studio` | Exec Canvas engine and headless host |
| `packages/editor` | Video editor model, timeline compiler, and motion kit |
| `services/api` | Optional cloud API (Go, Postgres) |
| `docs` | Architecture specs and contracts — start at [`docs/INDEX.md`](docs/INDEX.md) |

---

## Developing

Requires macOS, Node.js 20+, Rust stable, Go 1.26+, Docker, and `brew install cmake meson ninja pkg-config`.

```bash
make install            # install workspace dependencies
cp .env.example .env    # set EXEC_OSS_MODE=true to run without a hosted account
make engine             # build the native audio engine (exec-audiod)
make dev                # start Postgres, API, Vite and the desktop app
```

Run `make help` to list all targets, and run the full verification gate before opening a pull request:

```bash
bash scripts/agents/agent-verify
```

See [CONTRIBUTING.md](CONTRIBUTING.md) and [`AGENTS.md`](AGENTS.md) for engineering standards, modularity rules, and review expectations.

<details>
<summary><strong>Documentation &amp; Troubleshooting</strong></summary>

- **Architecture &amp; Contracts:** [Documentation Index](docs/INDEX.md) · [Architecture Overview](docs/ARCHITECTURE.md) · [IPC Contract](docs/contracts/ipc.md) · [MCP Contract](docs/contracts/mcp.md) · [External MCP](docs/contracts/external-mcp.md) · [Orchestration Contract](docs/contracts/orchestration.md) · [Security](docs/architecture/security.md) · [Testing](docs/architecture/testing.md) · [Design System](docs/architecture/design-system.md)
- **An agent shows "not installed":** Install its CLI and ensure it is on your `PATH`, then reopen the agent picker.
- **No microphone input:** Allow Exec under **System Settings → Privacy &amp; Security → Microphone**.
- **Build fails on audio dependencies:** Run `brew install cmake meson ninja pkg-config` and retry `make engine`.
- **Something broke:** Use **Settings → Privacy &amp; Data → Report a problem** to prepare a redacted diagnostics zip locally before filing an issue.

</details>

---

## Community &amp; Support

- **Bugs &amp; Feature Requests:** Open an issue in **[GitHub Issues](https://github.com/exec-labs-hq/exec/issues)** (or generate a redacted diagnostics bundle via **Settings → Privacy &amp; Data → Report a problem**).
- **Security:** Report vulnerabilities privately following [SECURITY.md](SECURITY.md).
- **Show Support:** [Star](https://github.com/exec-labs-hq/exec) this repository to follow along as we ship.

<a href="https://github.com/exec-labs-hq/exec/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=exec-labs-hq/exec&amp;max=500&amp;columns=30" alt="Exec contributors" />
</a>

## License

Exec is free and open source under the [MIT License](LICENSE).
