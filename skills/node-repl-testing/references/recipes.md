# Node REPL recipes

## Contents

- Interactive basics
- ESM and TypeScript
- Disposable probes
- Capturing evidence
- Turning a probe into a test
- Failure modes

## Interactive basics

Start Node from the package that owns the code:

```sh
cd packages/core
node
```

Useful REPL commands:

```text
.help       show REPL commands
.editor     enter multiline editor mode; press Ctrl-D to evaluate
.break      abandon the current multiline expression
.clear      reset the REPL context
.save FILE  save the current session
.exit       exit cleanly
```

Prefer a one-shot expression when interaction is unnecessary:

```sh
node -e 'console.log(JSON.stringify({ ok: Number.isFinite(3) }))'
```

Use single quotes around shell snippets so `$`, backticks, and command substitutions are not accidentally expanded by the shell.

## ESM and TypeScript

This repository uses ESM packages.
Use module input mode for imports passed through `-e` or stdin:

```sh
node --input-type=module -e 'import { randomUUID } from "node:crypto"; console.log(randomUUID().length)'
```

Import repository TypeScript with the package's installed `tsx` loader:

```sh
cd packages/core
node --import tsx --input-type=module -e 'import { HARNESS_NATIVE_DEADLINE_MS } from "./src/harness-host/deadlines.ts"; console.log(HARNESS_NATIVE_DEADLINE_MS)'
```

Only import modules known to be side-effect free.
If importing a module starts processes, opens storage, registers handlers, or reads credentials, isolate the pure function first or use the normal test harness.

## Disposable probes

Use a file when the reproduction needs several statements, async control flow, or reusable inputs:

```sh
probe_dir=$(mktemp -d)
```

Create the probe through the coding harness's normal file-editing mechanism, run it explicitly, then remove the dedicated temporary directory after recording sanitized output.
Never point cleanup at a workspace root, home directory, or unresolved variable.

For async ESM:

```js
import assert from 'node:assert/strict';

const actual = await operationUnderTest();
assert.deepEqual(actual, expected);
console.log(JSON.stringify({ result: 'pass' }));
```

An assertion makes a probe less ambiguous but does not turn it into a maintained regression test.

## Capturing evidence

Record:

- `node --version`
- working directory
- exact command
- sanitized inputs
- exit status
- stdout and stderr relevant to the hypothesis

Avoid `.save` when the session contains sensitive or irrelevant history.
Prefer rerunnable one-shot commands for reviewable evidence.

## Turning a probe into a test

Move the smallest meaningful example into the owning suite:

```sh
npm --prefix packages/core test
npm --prefix apps/desktop test
```

Follow the repository's exact package scripts rather than invoking a test framework with guessed flags.
For a bug fix, first demonstrate the new regression test fails against the faulty implementation, then apply the fix and demonstrate it passes.

Keep the test independent of REPL history, wall-clock luck, network availability, user credentials, and local machine state.

## Failure modes

### Import works in the REPL but fails in the application

Check the working directory, package boundary, loader, environment, and whether the application uses a bundled or native runtime.
Reproduce through the application boundary before drawing a conclusion.

### A promise never settles

Do not convert an unbounded wait into an arbitrary sleep.
Use the component's owned timeout or cancellation mechanism and test the lifecycle explicitly.

### The probe passes repeatedly

Repeated success is not proof against races.
Use deterministic scheduling hooks, fault injection, or a process-level test for ordering and lifecycle claims.

### The probe requires real credentials or state

Stop.
Use a fake, recorded fixture, test account explicitly approved for the task, or the repository's established end-to-end environment.
