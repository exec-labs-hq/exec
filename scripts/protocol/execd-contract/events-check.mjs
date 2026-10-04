//! Validate the emitters against the events contract.
//!
//! Symmetric with the operations checks: every authored protocol event must
//! still have an emit site in the daemon or domain source. This catches a
//! contract event that was renamed or whose emitter was deleted, which would
//! otherwise leave the renderer waiting for an event that never arrives.
//!
//! Emit sites name the event as a string literal, either whole
//! (`"exec://goal-run-changed"`) or as a per-stream prefix (`format!("pty-exit-{id}")`).
//! Matching a double quote immediately followed by the event name covers both.
//! This is the forward direction only; enumerating every emit site to reject
//! off-contract events is deliberately out of scope because per-stream names are
//! built dynamically.

import { readdir, readFile } from 'node:fs/promises';
import { extname, join, sep } from 'node:path';

import { eventEmitterRoots } from './paths.mjs';

/** A test file cannot stand in for a real emit site. */
function isTestSource(path) {
  return path.includes(`${sep}tests${sep}`) || /(?:_tests|tests_e2e|conformance_tests)\.rs$/u.test(path);
}

async function rustSources(root) {
  const out = [];
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (extname(entry.name) === '.rs' && !isTestSource(full)) {
        out.push(full);
      }
    }
  };
  await walk(root);
  return out;
}

/** Throws if any authored event lacks an emit site. Returns the checked count. */
export async function checkEventEmitters(events) {
  const files = (await Promise.all(eventEmitterRoots.map(rustSources))).flat();
  const contents = await Promise.all(files.map((path) => readFile(path, 'utf8')));
  const haystack = contents.join('\n');
  const missing = events.filter((event) => !haystack.includes(`"${event.event}`)).map((event) => event.event);
  if (missing.length > 0) {
    throw new Error(
      `authored protocol events have no emit site (renamed or deleted emitter?): ${missing.join(', ')}`,
    );
  }
  return events.length;
}
