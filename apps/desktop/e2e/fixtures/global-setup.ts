import { execFile } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { studioFingerprint } from '../scripts/lib/fingerprint.mjs';
import { directoryOwner } from '../scripts/lib/owned-directory.mjs';
import { prepareOwnedStaging, removeOwnedStaging } from './staging-ownership.js';

const desktopRoot = fileURLToPath(new URL('../..', import.meta.url));
const repoRoot = resolve(desktopRoot, '../..');
const studioRoot = join(repoRoot, 'packages/studio');

export function resolveStudioHostDir(): string {
  return resolve(process.env.EXEC_E2E_STUDIO_HOST_DIR || join(desktopRoot, 'node_modules/.cache/e2e-studio-host'));
}

export default async function globalSetup(): Promise<void> {
  // A small independent bundle avoids cache leases, shared writers and cross-run failure cleanup.
  const studioHostDir = await prepareOwnedStaging(resolveStudioHostDir());
  const token = await directoryOwner(studioHostDir);
  process.env.EXEC_E2E_STUDIO_HOST_DIR = studioHostDir;
  process.env.EXEC_E2E_STUDIO_RUN_TOKEN = token!;
  try {
    await promisify(execFile)(process.execPath, [
      join(studioRoot, 'packages/host/scripts/bundle.mjs'), '--out-dir', studioHostDir,
    ], { cwd: studioRoot, timeout: 60_000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 });
    await writeFile(join(studioHostDir, '.e2e-owner-stamp.json'), JSON.stringify({ fingerprint: studioFingerprint(repoRoot) }));
  } catch (error) {
    await removeOwnedStaging(studioHostDir, token!);
    throw error;
  }
}
