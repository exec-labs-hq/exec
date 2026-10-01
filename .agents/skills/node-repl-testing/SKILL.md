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

- Run ESM and TypeScript probes from `packages/core` or `apps/desktop`, whichever owns the module.
- Respect each package's `package.json` and Node engine requirement.
- Use `node --import tsx` for direct TypeScript imports when `tsx` is already installed.
- Do not use a REPL probe in place of desktop native QA, Rust tests, process-level harness tests, SQLite evidence, or reliability fault injection.
- When investigation requires clicking through the real Exec app, use [isolated-desktop-qa](../isolated-desktop-qa/SKILL.md) after its same-login QA runtime passes the input-isolation gate. Keep pure Node probes local and disposable.
- Run the gates in `docs/architecture/testing.md` after converting a finding into a code change.

## Handoff format

Report these four items:

1. Question tested.
2. Exact command and sanitized input.
3. Observation and its limits.
4. Regression test and verification gates, or why no repository change was needed.
