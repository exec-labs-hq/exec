import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, rmSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const OWNER = 'exec-desktop-e2e-v2';
const MARKER = '.e2e-owned';

/** No pre-existing directory is ever adopted, including an abandoned unmarked run. */
export async function createOwnedDirectory(prefix) {
  await mkdir(dirname(prefix), { recursive: true });
  const dir = await mkdtemp(`${prefix}-run-`);
  try {
    await writeFile(join(dir, MARKER), JSON.stringify({ owner: OWNER, token: randomUUID() }), { flag: 'wx' });
    return dir;
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}

export async function directoryOwner(dir) {
  try {
    const info = await lstat(dir);
    const marker = await lstat(join(dir, MARKER));
    if (!info.isDirectory() || info.isSymbolicLink() || !marker.isFile() || marker.isSymbolicLink()) return null;
    const value = JSON.parse(await readFile(join(dir, MARKER), 'utf8'));
    return value.owner === OWNER && typeof value.token === 'string'
      && /^[0-9a-f-]{36}$/.test(value.token) ? value.token : null;
  } catch { return null; }
}

export async function isOwnedDirectory(dir, expectedToken) {
  const token = await directoryOwner(dir);
  return token !== null && (expectedToken === undefined || token === expectedToken);
}

export async function removeOwnedDirectory(dir, expectedToken) {
  if (await isOwnedDirectory(dir, expectedToken)) await rm(dir, { recursive: true, force: true });
}

/** Exit handlers cannot await I/O. The same exact token still gates removal. */
export function removeOwnedDirectorySync(dir, expectedToken) {
  try {
    const info = lstatSync(dir);
    const marker = lstatSync(join(dir, MARKER));
    if (!info.isDirectory() || info.isSymbolicLink() || !marker.isFile() || marker.isSymbolicLink()) return;
    const value = JSON.parse(readFileSync(join(dir, MARKER), 'utf8'));
    if (value.owner === OWNER && value.token === expectedToken) rmSync(dir, { recursive: true, force: true });
  } catch { /* Already removed or no longer owned. */ }
}
