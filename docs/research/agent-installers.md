# Coding agent installation channels

Verified against vendor-owned documentation on 2026-11-16. Recheck before changing a channel. Package names from third-party install guides are insufficient evidence.

| Agent | Reviewed channel | Executable | Official source |
| --- | --- | --- | --- |
| Claude Code | npm `@anthropic-ai/claude-code@latest` | `claude` | [Advanced setup](https://code.claude.com/docs/en/setup) |
| Codex | npm `@openai/codex@latest` | `codex` | [OpenAI repository](https://github.com/openai/codex#installation) |
| Copilot | npm `@github/copilot@latest` | `copilot` | [GitHub installation](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli) |
| Pi | npm `@earendil-works/pi-coding-agent@latest` | `pi` | [Pi quickstart](https://docs.pi.dev/latest/quickstart) |
| OpenCode | npm `@opencode/cli@latest` | `opencode` | [OpenCode V2 docs](https://opencode.ai/v2/docs) |
| Kimi Code | npm `@moonshot-ai/kimi-code@latest` | `kimi` | [Getting started](https://www.kimi.com/code/docs/kimi-code-cli/guides/getting-started.html) |
| Grok Build | Bash: `https://x.ai/cli/install.sh` | `~/.grok/bin/grok` | [Build overview](https://docs.x.ai/build/overview) |
| Antigravity CLI | Bash: `https://antigravity.google/cli/install.sh` | `~/.local/bin/agy` | [Getting started, CLI tab](https://antigravity.google/docs/getting-started?tab=cli) |
| Cursor CLI | Bash: `https://cursor.com/install` | `~/.local/bin/agent`, `cursor-agent` | [Installation](https://cursor.com/docs/cli/installation) |
| Muse Code | Bash: `https://dev.meta.ai/install.sh` | `muse` | [Meta Muse Code](https://dev.meta.ai/docs/muse-code) |
| Hermes | Bash: `https://hermes-agent.nousresearch.com/install.sh` | `~/.local/bin/hermes` | [Installation](https://hermes-agent.nousresearch.com/docs/getting-started/installation) |
| Oh My Pi | Sh: `https://omp.sh/install` | `~/.local/bin/omp` | [Official repository](https://github.com/can1357/oh-my-pi#installation) |
| Prime Agent | Sh: `https://app.primeintellect.ai/prime-agent/install.sh` | `~/.local/bin/prime-agent` | [Official repository](https://github.com/PrimeIntellect-ai/prime-agent#install) |
| Droid | Sh: `https://app.factory.ai/cli` | `~/.local/bin/droid` | [Factory CLI reference](https://docs.factory.com/droid-cli/cli-reference) |
| Mistral Vibe | Bash: `https://mistral.ai/vibe/install.sh` | uv tool bin, normally `~/.local/bin/vibe` | [Install and setup](https://docs.mistral.ai/vibe/code/cli/install-setup) |

## Important distinctions

- OpenCode V2 uses `@opencode/cli`. `opencode-ai` installs V1. The V2 npm postinstall selects the platform's native executable.
- OpenCode V2's HTTP API intentionally breaks compatibility with V1. A working `--version` probe cannot establish session compatibility. Its [migration guide](https://opencode.ai/docs/migrate-v1/) documents the changed routes/authentication; the supported [ACP stdio interface](https://opencode.ai/docs/cli/acp/) provides an alternative for integrations.
- Current Kimi Code is distributed through `@moonshot-ai/kimi-code`; its npm route needs Node 22.19.0+. Its native installer uses `~/.kimi-code/bin`. Older Kimi CLI documentation describes a different Python distribution.
- The npm routes require a working Node/npm installation and a writable global prefix. Copilot requires Node 22+. They retain the person's npm configuration rather than escalating privileges or silently overriding it.
- Muse Code belongs to Meta. `muse.ai` is unrelated. The official documentation explicitly supplies its installer URL; the installer endpoint was unavailable from this research environment, so its destination and full script behavior were not independently inspected.
- OMP's native installer defaults to a binary installation. Its source npm package requires Bun, so npm alone is an unsuitable default.
- Prime Agent's current installer installs a Rust binary and handles migration from its earlier TypeScript distribution. Do not default to the old npm package.
- Mistral's script bootstraps uv and installs/upgrades `mistral-vibe`; manual installations require Python 3.12+. Hermes also manages its dependencies. Their interactive setup remains vendor-owned.
- Installer scripts choose their vendor's current/stable channel. Antigravity skips an existing `agy` installation and leaves subsequent updates to its updater. A launch does not prove installation or authentication succeeded.
- Hermes Apple Silicon desktop support does not imply its CLI cannot run on Intel Macs: the [platform guide](https://hermes-agent.nousresearch.com/docs/getting-started/platform-support) explicitly distinguishes CLI installations from unsupported Intel desktop bundles.

No vendor installer was executed during this research. Test fixtures must use harmless local scripts and simulated download responses.
