---
name: node-repl-testing
description: Use the Node.js REPL and short-lived Node probes to investigate JavaScript or TypeScript behavior, inspect pure module APIs, reproduce edge cases, test hypotheses, and reduce a finding into a deterministic regression test. Trigger for requests to try logic interactively, inspect runtime values, validate parsing or serialization, reproduce an isolated Node failure, or explore an unfamiliar JS/TS API before changing production code. Do not use the REPL as final proof for UI behavior, process lifecycle, timing, concurrency, persistence, or end-to-end reliability.
---

# Node REPL Testing

Use Node's read-eval-print loop for fast, disposable investigation.
Treat the probe as evidence that sharpens a hypothesis, not as the final test.

## Workflow

1. Read the repository instructions and the code under investigation.
2. State the exact question the probe will answer.
3. Choose the smallest execution mode from the table below.
4. Run against pure code or disposable fixtures with production side effects disabled.
5. Record the command, inputs, observed output, Node version, and working directory.
6. If the behavior matters, write a deterministic test that fails for the original behavior.
7. Run the repository's required verification gates.
8. Report separately what the probe showed and what the repeatable tests proved.

## Choose an execution mode

| Need | Mode |
|---|---|
| Explore built-ins or calculate values interactively | `node` |
| Evaluate one expression without an interactive session | `node -e '...'` |
| Use ESM imports from stdin or `-e` | `node --input-type=module` |
| Import this repository's TypeScript directly | `node --import tsx` from the owning package |
| Preserve a non-trivial or multiline reproduction | A temporary `.mjs` or `.ts` file under a dedicated temporary directory |
| Prove a regression | The owning package's normal test runner |

Read [references/recipes.md](references/recipes.md) for commands, ESM and TypeScript details, transcript capture, and common failure modes.

## Safety rules

- Start read-only.
- Do not connect to production services, use production credentials, mutate the real database, or import a module whose startup side effects are unknown.
- Use synthetic values and temporary directories.
- Never paste secrets, user prompts, tokens, or sensitive command output into a transcript.
- Prefer importing a narrow pure function over starting the application.
- Exit the REPL after the question is answered.
- Remove disposable probe files after promoting the finding to a test.
- Do not edit generated files to make a probe convenient.

## Evidence standard

A REPL observation proves only that the supplied input produced the observed value in that process and environment.
It does not prove ordering, exactly-once behavior, timeout ownership, crash recovery, process cleanup, renderer behavior, or durable state.

For those claims, reproduce through the real boundary and add the repository-required regression or fault test.
For a bug fix, follow the repository rule: prove the regression test fails before the fix and passes afterward.

## Exec repository conventions

- Run ESM and TypeScript probes from `packages/core`, `packages/studio/packages/*`, or `apps/desktop`, whichever owns the module.
- Respect each package's `package.json` and Node engine requirement.
- Use `node --import tsx` for direct TypeScript imports when `tsx` is already installed.
- Do not use a REPL probe in place of desktop native QA, Rust tests, process-level harness tests, SQLite evidence, or reliability fault injection.
- When investigation requires clicking through the real Exec app, use [isolated-desktop-qa](../isolated-desktop-qa/SKILL.md) after its same-login QA runtime passes the input-isolation gate.
- Keep pure Node probes local and disposable.
- Run the gates in `docs/architecture/testing.md` after converting a finding into a code change. Don't run all of the test cases all at the same time while checking or testing the feature. Instead, run specific test cases that you actually changed, you have actually created, or the files that you have actually changed. This will actually save a lot of time.

## Hybrid two-stage workflow (`node-repl-testing` + `isolated-desktop-qa`)

When a task spans both deterministic logic (tool adapters, schemas, parsers, error classifiers, concurrency gates, build bundles) and live desktop behavior (Tauri IPC events, WebKit layout, split views, real coding agents), combine both skills in two ordered phases instead of forcing everything through slow GUI clicks or trusting REPL probes for UI truth:

1. **Phase 1 - Fast programmatic sweep (`node-repl-testing` + single-file unit tests):**
   - Probe pure TypeScript modules, tool tables, valibot schemas, QuickJS sandboxes, and argument translators directly via `node --import tsx` in milliseconds.
   - Verify combinatorial input matrices (e.g., 20+ tools with valid/invalid payloads, boundary limits, truncation flags, XPath quote escaping) without booting the desktop UI or spending LLM tokens.
   - Pair with single-file Rust or Vitest tests (`cargo test -p <crate> <test_name>` or `npm --prefix apps/desktop exec vitest -- run <file>`) for native admission semaphores, wire routing, and instruction drift.
   - Promote every proven bug into a deterministic fail-before-fix regression test before starting visual QA.
2. **Phase 2 - Live desktop & E2E verification (`isolated-desktop-qa`):**
   - Once deterministic contracts, bundles, and error shapes are green in Phase 1, drive the real macOS app on the virtual display via `scripts/qa/control.py` (`--dev` for signed-in project/agent/generation flows, or `make qa-dev` for signed-out bridge smoke tests).
   - Use `isolated-desktop-qa` (and its diagnostic overlay in `references/overlay.md` when tracing WebKit events or Tauri `studio://*` subscriptions) exclusively for what Node probes cannot prove: auto-opening split tabs, live Yjs/event hydration, placeholder-to-image transitions, focus/pointer invariants, and pixel layout review.

| Verification target | Primary skill | Why |
|---|---|---|
| Tool schemas, argument adapters, error reasons (`reason`, `field`), truncation, quote escaping | `node-repl-testing` | Tests 20+ permutations in <2s with 100% determinism. |
| Native semaphores, wire routing, catalog parity, prompt/instruction drift | Single-file `cargo test` / `vitest` | Direct boundary control (e.g., holding 16 permits simultaneously). |
| Real agent E2E run, Tauri events (`studio://agent-opened`, `studio://sync`), split panes, pixel QA | `isolated-desktop-qa` | Proves real WebKit rendering, Tauri IPC wiring, and visual truth via screenshots. |

## Handoff format

Report these four items:

1. Question tested.
2. Exact command and sanitized input.
3. Observation and its limits.
4. Regression test and verification gates, or why no repository change was needed.
