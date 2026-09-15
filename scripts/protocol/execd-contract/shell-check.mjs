//! Validate the desktop shell against the operations contract.
//!
//! The daemon side is checked by the Rust conformance ledger (every non-parked
//! core op has a dispatch arm). This is the mirror for the shell: every op the
//! daemon does NOT serve - shell-scoped ops plus parked-area core ops - must be
//! registered exactly once in the desktop invoke handler, and nothing else.
//! Together the two checks prove complete coverage with no overlap or gap.

import { readFile } from 'node:fs/promises';

import { PARKED_AREAS } from './load.mjs';
import { paths } from './paths.mjs';

/** The command name is the last path segment of a `generate_handler!` entry. */
function registeredCommands(handlerSource) {
  const open = handlerSource.indexOf('generate_handler![');
  if (open === -1) throw new Error('shell-check: could not find generate_handler! in the desktop entry');
  const body = handlerSource.slice(open, handlerSource.indexOf(']);', open));
  const names = new Set();
  for (const match of body.matchAll(/(?:[A-Za-z_][A-Za-z0-9_]*::)*([A-Za-z_][A-Za-z0-9_]*)\s*,/gu)) {
    names.add(match[1]);
  }
  return names;
}

/** Ops the daemon does not serve, so the shell must own them in-process. */
function inProcessOperations(operations) {
  return new Set(
    operations
      .filter((op) => op.scope === 'shell' || PARKED_AREAS.has(op.area))
      .map((op) => op.name),
  );
}

function difference(left, right) {
  return [...left].filter((value) => !right.has(value)).sort();
}

/** Throws with a precise diff if the shell registration and the contract
 * disagree. Returns the validated in-process op count on success. */
export async function checkShellRegistration(operations) {
  const registered = registeredCommands(await readFile(paths.shellHandler, 'utf8'));
  const expected = inProcessOperations(operations);

  const missing = difference(expected, registered);
  const unexpected = difference(registered, expected);
  const problems = [];
  if (missing.length > 0) {
    problems.push(`the shell does not register in-process ops: ${missing.join(', ')}`);
  }
  if (unexpected.length > 0) {
    problems.push(`the shell registers ops the daemon should serve (or unknown ops): ${unexpected.join(', ')}`);
  }
  if (problems.length > 0) {
    throw new Error(`shell registration disagrees with the operations contract:\n  ${problems.join('\n  ')}`);
  }
  return expected.size;
}
