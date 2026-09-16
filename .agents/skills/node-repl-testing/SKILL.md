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
- Run the gates in `docs/architecture/testing.md` after converting a finding into a code change.

## Safely closing a local Exec instance

Closing Exec is a process-lifecycle operation, not a Node REPL probe.
Use the Computer Use skill for a normal application Quit and process-level checks for final proof.

1. Identify candidates without changing state.
   Run `/usr/bin/pgrep -x app-native`, then inspect every returned PID with `/bin/ps -p <pid> -o pid=,ppid=,comm=,args=`.
2. Validate the complete executable path before closing anything.
   An Exec development bundle normally ends in `apps/desktop/src-tauri/target/debug/bundle/macos/Exec.app/Contents/MacOS/app-native` or the corresponding release path.
   Do not act on a name match alone.
3. Prefer the owner of the lifecycle.
   If the agent started `make dev`, `tauri dev`, or another supervised command and still owns its execution session, send Ctrl-C to that session and let the supervisor stop its children.
   Do not terminate only the leaf application while leaving an owning supervisor able to restart it.
4. For a standalone verified `.app` process, use Computer Use against the exact bundle path.
   Call `get_app_state` once to bind the exact application, then send `super+q`.
5. Verify shutdown with `/bin/ps -p <original-pid> -o pid=,ppid=,comm=,args=`.
   Do not call `get_app_state` after quitting because Computer Use may relaunch an application that is no longer running.
6. If normal Quit is blocked by a crash-recovery dialog and the same PID still resolves to the same validated executable, send `SIGTERM` to that exact PID.
   Re-run the exact PID check afterward.
7. Use `SIGKILL` only after the same identity survives `SIGTERM`, safer shutdown paths are exhausted, and the user explicitly approves a forced close.
8. Finish with `/usr/bin/pgrep -x app-native` and validate any returned PID individually.
   An empty result is the expected proof that no Exec application instance remains.

Never use `killall`, broad `pkill`, an unvalidated process-name match, a path glob, or an unresolved variable for this workflow.
Do not stop Vite, the Go API, Postgres, or other development services unless the user also asked to stop them or they belong to the supervised session being closed.

## Handoff format

Report these four items:

1. Question tested.
2. Exact command and sanitized input.
3. Observation and its limits.
4. Regression test and verification gates, or why no repository change was needed.
