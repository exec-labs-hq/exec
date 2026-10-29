# Exec Swarm: delegation and orchestration over MCP

## Purpose

This document is the architecture contract for delegated coding work in Exec.
One path spawns a single worker or a swarm of up to 64 workers: the `orchestration_delegate` tool on the MCP hub.
The authoritative specification is the Swarm package under `planning/technical-prds/2026-10-20-swarm/`.
This page states the rules every change must preserve.

## Status

Swarm delegation is complete.
The previous path is removed: its command-line client, signed on-disk requests, in-memory delegation grants, the legacy mailbox, report and question tables, and the repository-resident worker skill.

- **Ledger:** migration V66 holds `orchestration_messages`, per-agent inbox cursors, and write leases keyed by worktree.
- **Domain rules** in `exec-domain/src/orchestration/`: addresses, authority, envelopes, role resolution, the dispatcher, and the service that runs one transaction per operation.
  The same cases run from `docs/contracts/orchestration-vectors/`.
- **Eight MCP tools** on `exec-mcp-hub`: `orchestration_catalog`, `orchestration_delegate`, `orchestration_send`, `orchestration_status`, `orchestration_wait`, `orchestration_report`, `orchestration_stop`, and `orchestration_lease`.
  The contract is `docs/contracts/orchestration.md`.
- **Engine** (`exec-daemon/src/orchestration_engine/`): launch, bind, a four-lane `delivery_pump`, settle, close, and reconcile.
  It reads the ledger, so a crash is repaired by the next pass.
- **RSI Swarm:** copy-on-write child worktrees under `<worktrees>/.rsi/<run>/<worker>`.
  A winner is promoted into the parent worktree and every child is pruned.
- **Console:** an `Agents | Messages` view, two Settings switches, and a five-state sidebar icon.
- **Prompt delivery in three layers:** `instructions.rs` (MCP `initialize` text), `brief.rs` (the worker brief and opening message, also used on retry), and the 10-file `exec-swarm-orchestrator` skill.

## One spawning primitive

A worker is spawned by one `orchestration_delegate` call on `exec-mcp-hub` (`mcp.sock`).
`items` holds one item for a single agent or up to 64 items for a swarm.
Each item names a Settings `role` or carries an inline `spec`, never both.
The same call serves every managed harness, every terminal harness, and a Loop Run.

## Two isolation modes

| Mode | Behavior |
|---|---|
| `shared` (default) | Parallel read-only workers and one writer at a time share the enclosing worktree. A per-worktree write lease admits the writer. |
| `worktree` (RSI Swarm) | Up to 4 competing writers run in temporary child worktrees under `<worktrees_root>/.rsi/<run_id>/<worker_id>/`. |

Only the root agent at worktree depth 0 may start `worktree` workers.
A lead inside a child worktree may start `shared` workers inside that same worktree, up to global depth 4.
Promoting a winner applies its diff to the parent worktree and removes every temporary child worktree, leaving zero bytes on disk.

## Strict hub-and-spoke messages

Only parent to direct child, user to any agent, and system to any agent messages exist.
A worker never messages a sibling.
Identity is proven by the capability on the connection and never named by a tool argument.
A message from another agent is never presented as if the person wrote it.

## Durable ledger and warm processes

The SQLite ledger is the truth, and every state change is one transaction.
A crash is repaired by an engine pass that reads the ledger.
An agent parked on `orchestration_wait` keeps its process warm, burns no tokens, and wakes in milliseconds when a message arrives.

## Settings

Delegation exposes two switches: delegation on or off, and whether workers may race in isolated worktrees.
Concurrency, depth, window, and budget values are policy constants in `exec-domain/src/orchestration/delegation_policy.rs`, never user settings.

## Verification

Every removal gate in the Swarm removal ledger must print nothing before the new path is called complete.
Delegation is not complete because a prompt told an agent to use a tool.
It is complete when a real agent delegates, a worker reports back, and the ledger shows the result.
