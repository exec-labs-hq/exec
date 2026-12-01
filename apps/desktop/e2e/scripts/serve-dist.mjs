import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setInterval } from 'node:timers';
import { fileURLToPath, URL } from 'node:url';
import process from 'node:process';
import { createStaticServer } from './lib/static-server.mjs';
import { spawnLocked } from './lib/build-lock.mjs';
import { createOwnedDirectory, directoryOwner, removeOwnedDirectorySync } from './lib/owned-directory.mjs';

const desktopRoot = fileURLToPath(new URL('../..', import.meta.url));
const repoRoot = resolve(desktopRoot, '../..');
const canonicalCache = join(desktopRoot, 'node_modules/.cache');
const canonicalDist = join(desktopRoot, 'dist');
const requestedDist = resolve(process.env.EXEC_E2E_DIST_DIR || canonicalDist);
const cacheDir = resolve(process.env.EXEC_E2E_CACHE_DIR || canonicalCache);
const ownerDir = await createOwnedDirectory(join(cacheDir, 'e2e-ui'));
const token = await directoryOwner(ownerDir);
let preparing = true;
let stopping = false;
let server;
let worker;
const cleanup = () => { if (!preparing) removeOwnedDirectorySync(ownerDir, token); };
process.once('exit', cleanup);
const shutdown = () => {
  stopping = true;  if (preparing) {
    worker?.stdin.end();
    if (!existsSync(join(ownerDir, '.build-started'))) worker?.kill('SIGTERM');
  } else {
    server.closeAllConnections();
    server.close(() => process.exit(0));
  }
};
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, shutdown);
const parentPid = process.ppid;
setInterval(() => { if (process.ppid !== parentPid || process.ppid === 1) shutdown(); }, 1000).unref();
try {
  // A custom prebuilt input cannot invoke Vite; its isolated lock avoids waiting on unrelated builds.
  const lockRoot = process.env.EXEC_E2E_PREBUILT === '1' && requestedDist !== canonicalDist ? cacheDir : canonicalCache;
  worker = await spawnLocked(join(lockRoot, 'e2e-dist-build'), process.execPath, [
    fileURLToPath(new URL('./lib/prepare-ui-bundle.mjs', import.meta.url)), JSON.stringify({
      desktopRoot, repoRoot, ownerDir, token, requestedDist,
      clerkKey: process.env.VITE_CLERK_PUBLISHABLE_KEY || 'pk_test_Y2xlcmsuZXhlYy50ZXN0JA==',
      force: process.env.EXEC_E2E_FORCE_BUILD === '1', prebuilt: process.env.EXEC_E2E_PREBUILT === '1',
      ossMode: process.env.EXEC_E2E_OSS === '1',
    }),
  ], { stdio: ['pipe', 'inherit', 'inherit'] });
  worker.stdin.on('error', () => {}); // The completed worker may close before cancellation reaches this pipe.
  if (stopping) shutdown();
  await new Promise((resolve, reject) => {
    worker.once('error', reject);
    worker.once('close', (code) => code === 0 ? resolve() : reject(new Error(`E2E bundle preparation failed (${code})`)));
  });
  preparing = false;
  if (stopping) process.exit(0);
  const distDir = join(ownerDir, 'dist');
  const fingerprint = JSON.parse(readFileSync(join(distDir, '.e2e-build-stamp.json'), 'utf8')).fingerprint;
  server = createStaticServer(distDir, fingerprint);
  server.once('error', (error) => { process.stderr.write(`${error.message}\n`); process.exit(1); });
  server.listen(Number(process.env.EXEC_E2E_PORT ?? 4173), '127.0.0.1', () => {
    process.stdout.write(`[e2e-static] serving ${distDir} at http://127.0.0.1:${server.address().port}\n`);
  });
} catch (error) {
  preparing = false;
  cleanup();
  if (!stopping) throw error;
}
