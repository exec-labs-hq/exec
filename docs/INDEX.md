# Exec Documentation Index

This index organizes the technical specifications, research documents, and architecture guides across the Exec repository.

---

## Architectural Guides

- **[System Architecture & Boundaries](ARCHITECTURE.md):** High-level component topology, runtime boundaries, and IPC protocols.
- **[Universal Agent Contract](../AGENTS.md):** Core engineering standards, code sizing limits, and master verification gates.
- **[Loops and Plans](architecture/loops-and-plans.md):** The Plan, Loop, Goal, and Run vocabulary, ownership, and dependency rules.
- **[Swarm Delegation Architecture](architecture/delegation/README.md):** Hub-and-spoke delegation, isolation modes, the engine, and prompt delivery.
- **[Swarm Orchestration Contract](contracts/orchestration.md):** The seven MCP tools, Console operations, capability scopes, and conformance vectors.
- **[Architecture & Engineering Rules](architecture/):** Specialized contracts for modularity, security, reliability, and error copy.

---

## Research & Exploration

- **[Agent Terminal Supervision](research/agent-terminal-supervision.md):** Architecture for supervising long-running terminal and sub-process agents.
- **[Open Codex & Computer Use](research/open-codex-computer-use.md):** Interaction models for autonomous agent desktop integration.

---

## Subsystem Documentation

- **[apps/desktop/README.md](../apps/desktop/README.md):** Desktop application setup, Vite development, and Tauri bundling.
- **[services/api/README.md](../services/api/README.md):** Go API gateway, database migrations, and Docker Compose infrastructure.
