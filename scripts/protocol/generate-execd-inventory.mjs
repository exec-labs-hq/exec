/**
 * Derive the execd contract artifacts from the authored contracts, and validate
 * both implementations against them.
 *
 * Contract-first: `operations.contract.json` and `events.contract.json` are the
 * single source of truth. This tool DERIVES the type manifests and inventories
 * from them, and CHECKS the implementations against them:
 *   - the daemon is checked by the Rust conformance ledger (every core op has an
 *     arm); this tool checks the shell (every in-process op is registered).
 *
 * It does NOT scan an implementation to discover the contract. Adding an
 * operation is: edit the contract, run this, then the two checks fail until both
 * the daemon arm and the shell registration exist.
 *
 * `--check` verifies the committed artifacts are current without writing.
 */

import { readFile, writeFile } from 'node:fs/promises';
import { relative } from 'node:path';

import { checkEventEmitters } from './execd-contract/events-check.mjs';
import { renderEventInventory, renderEventManifest } from './execd-contract/events.mjs';
import { loadContracts } from './execd-contract/load.mjs';
import { renderCommandInventory, renderOperationManifest } from './execd-contract/operations.mjs';
import { paths, repoRoot } from './execd-contract/paths.mjs';
import { checkShellRegistration } from './execd-contract/shell-check.mjs';

const checkOnly = process.argv.includes('--check');

async function writeOrCheck(path, contents, stale) {
  const actual = await readFile(path, 'utf8').catch(() => null);
  if (checkOnly) {
    if (actual !== contents) stale.push(relative(repoRoot, path));
    return;
  }
  await writeFile(path, contents);
}

const { operations, events } = await loadContracts();

// Validate both implementations before writing, so a contract change the code
// has not caught up with fails generation rather than producing artifacts that
// disagree with the running app: the shell must register every in-process op,
// and every authored event must still have an emit site.
const inProcessCount = await checkShellRegistration(operations);
const emittedEventCount = await checkEventEmitters(events);

const stale = [];
await writeOrCheck(paths.operationManifest, renderOperationManifest(operations), stale);
await writeOrCheck(paths.commandInventory, renderCommandInventory(operations), stale);
await writeOrCheck(paths.eventManifest, renderEventManifest(events), stale);
await writeOrCheck(paths.eventInventory, renderEventInventory(events), stale);

if (stale.length > 0) {
  throw new Error(
    `stale execd contract artifacts (run scripts/generate-execd-inventory.mjs):\n${stale.join('\n')}`,
  );
}

const core = operations.filter((op) => op.scope === 'core').length;
const shell = operations.filter((op) => op.scope === 'shell').length;
console.log(
  `execd contract ${checkOnly ? 'current' : 'written'}: ${operations.length} operations ` +
    `(${core} core, ${shell} shell), ${events.length} protocol events, ` +
    `${inProcessCount} shell in-process ops + ${emittedEventCount} event emitters verified`,
);
