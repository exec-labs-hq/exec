# Agent Knowledge Base

This folder is the institutional memory for agentic development on Exec.
Every sub-document encodes lessons learned from actual bugs, audits, and production fixes.
These are not style guidelines - they are hard contracts derived from real failures.

## Documents

| File | What it covers |
|---|---|
| `reliability.md` | Process lifecycle, cooperative cancellation, IPC watchdog, bounded retry, service-gated session sync |
| `security.md` | Secrets handling, keychain, auth callbacks, deep link validation, CSP, env var contract |
| `design-system.md` | Design token contract, Astryx radius/shadow/color tokens, progress bars, modal patterns |
| `error-ux.md` | User-facing copy rules, recovery surfaces, boot silence, forbidden terms, action labels |
| `testing.md` | Gate contract, regression test standard, fail-before-fix requirement, pre-existing baseline |
| `toolchain.md` | Commands, environment variables, path contracts, generated files, scoped npm |
| `naming.md` | Brand names, binary names, IPC identifiers, copy standards |
| `patterns.md` | Recurring implementation patterns: progress modal, finite IPC, auth navigation, operation status |

## How to Use

Before starting any task, identify which layer it touches and read the corresponding document.

| Layer | Read |
|---|---|
| Tauri shell / Rust process management | `reliability.md`, `security.md` |
| IPC between Rust shell and TS core | `reliability.md`, `toolchain.md`, `naming.md` |
| TypeScript core / sidecar | `reliability.md`, `patterns.md` |
| Desktop React UI | `design-system.md`, `error-ux.md`, `patterns.md` |
| Auth flows | `security.md`, `error-ux.md`, `patterns.md` |
| Go API | `security.md`, `naming.md` |
| Rust engine (execd) or memory (execm) | `reliability.md`, `toolchain.md` |
| Any new feature | `testing.md` (read before writing the first line of code) |

## Origin

These documents were written after a full independent audit of the Exec codebase (2026-07-22).
Five reliability findings (F1-F5) and one runtime recovery finding (T21) were fixed.
Every rule in this folder is traceable to a real failure, real audit finding, or real production constraint.

See `planning/reviews/` and `planning/decisions/` for the original audit and decision records.
