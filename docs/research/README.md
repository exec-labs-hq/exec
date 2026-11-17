# External Research & Architectural Benchmarks

This directory contains deep research dossiers, reverse-engineering analyses, and upstream architectural benchmarks.
These files serve as high-signal domain context for designing Exec's capabilities (e.g. computer use, terminal agent supervision, harness integrations).

> [!NOTE]
> These documents describe external systems, not the internal implementation of Exec itself. For internal Exec architecture, consult [docs/ARCHITECTURE.md](../ARCHITECTURE.md).

## Research Index

| Document | Upstream System Examined | Key Focus / Domain Relevancy |
| :--- | :--- | :--- |
| [`agent-installers.md`](agent-installers.md) | Official coding-agent installation documentation | Reviewed npm packages, native installer URLs, prerequisites and executable locations for the 15 curated agents. |
| [`open-codex-computer-use.md`](open-codex-computer-use.md) | `iFurySt/open-codex-computer-use` | Local Computer Use MCP server, macOS accessibility tree snapshots, native app driving, software cursor overlay. |
| [`agent-terminal-supervision.md`](agent-terminal-supervision.md) | `Untrivial-ai/agent-orchestrator` | Terminal coding agent supervision, tmux/ConPTY lifecycle detection, activity signals, reaper loop, generation fencing. |
| [`desktop-auth-superset-orca.md`](desktop-auth-superset-orca.md) | Superset and ORCA local checkouts | Desktop login persistence, native session ownership, refresh/logout ordering, and a file-based Exec proposal. |
| [`heyclicky-screen-explainer.md`](heyclicky-screen-explainer.md) | HeyClicky official documentation and historical Clicky source | Triggered screenshots, image grounding, overlay coordinates, explanation surfaces and evidence limits. |
| [`codex-voice-delegation.md`](codex-voice-delegation.md) | Official Codex voice documentation, GPT-Live API and public Codex source | Coding-agent authority, client delegation, transcript ownership and evidence limits. |

## Guidance for AI Coding Agents

1. **Do not confuse with Exec internals:** Treat findings in these files as reference patterns and architectural comparisons, not as Exec's direct source code.
2. **Context on demand:** Only load these documents when designing or debugging related subsystems (such as computer use capabilities, terminal agent adapters, or process lifecycle supervision).
