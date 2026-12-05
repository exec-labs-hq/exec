import process from 'node:process';
import { setTimeout, clearTimeout } from 'node:timers';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { desktopFingerprint } from './fingerprint.mjs';
import { isOwnedDirectory, removeOwnedDirectory } from './owned-directory.mjs';

const config = JSON.parse(process.argv[2]);
let cancelled = false;
let builder;
let cancellationFallback;
const cancel = () => {
  cancelled = true;
  if (builder) {
    builder.kill('SIGTERM');
    cancellationFallback ??= setTimeout(() => builder?.kill('SIGKILL'), 5000);
  }
};
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, cancel);
// The server owns this pipe. Its exit or cancellation cancels the actual writer before releasing the lock.
process.stdin.resume();
process.stdin.once('end', cancel);

try {
  if (!(await isOwnedDirectory(config.ownerDir, config.token))) throw new Error('E2E snapshot ownership is missing');
  await writeFile(join(config.ownerDir, '.build-started'), String(process.pid));
  const fingerprint = desktopFingerprint(config.repoRoot, config.clerkKey, Boolean(config.ossMode));
  let input = config.requestedDist;
  let cached;
  try { cached = JSON.parse(await readFile(join(input, '.e2e-build-stamp.json'), 'utf8')).fingerprint; } catch { /* Rebuild. */ }
  const complete = ['console.html', 'auth/index.html'].every((file) => existsSync(join(input, file)));
  if (!complete || cached !== fingerprint || config.force) {
    if (config.prebuilt) throw new Error('Prebuilt E2E bundle is missing or stale');
    if (cancelled) throw new Error('E2E build was cancelled');
    // Vite asset plugins also write here. Every build and snapshot runs under the canonical kernel lock.
    // Two runners share one machine, so the OS can kill a build under memory pressure. That is not a code
    // failure, so a build killed by a signal we did not send is retried once before the shard gives up.
    for (let attempt = 1; ; attempt += 1) {
      builder = spawn(process.execPath, ['--max-old-space-size=6144', join(config.desktopRoot, 'node_modules/vite/bin/vite.js'), 'build'], {
        cwd: config.desktopRoot, stdio: ['ignore', 'inherit', 'inherit'],
        // The bundle's mode is explicit: a developer's own EXEC_OSS_MODE must never leak into a cloud E2E build.
        env: { ...process.env, VITE_CLERK_PUBLISHABLE_KEY: config.clerkKey, VITE_EXEC_OSS_MODE: config.ossMode ? 'true' : 'false' },
      });
      let timedOut = false;
      const timeout = setTimeout(() => { timedOut = true; builder.kill('SIGKILL'); }, 600_000);
      const settled = new Promise((resolve, reject) => {
        builder.once('error', reject);
        builder.once('close', (code, signal) => {
          if (code === 0) resolve();
          else reject(Object.assign(new Error(`E2E UI build failed (${code ?? signal})`), { retryable: code === null && !timedOut && !cancelled }));
        });
      });
      try { await settled; break; } catch (error) {
        if (!error.retryable || attempt >= 2) throw error;
        process.stderr.write(`${error.message}; retrying the build once\n`);
      } finally { clearTimeout(timeout); builder = null; }
    }
    input = join(config.desktopRoot, 'dist');
    if (desktopFingerprint(config.repoRoot, config.clerkKey, Boolean(config.ossMode)) !== fingerprint) throw new Error('E2E inputs changed during the build');
    await writeFile(join(input, '.e2e-build-stamp.json'), JSON.stringify({ fingerprint }));
  }
  if (cancelled) throw new Error('E2E build was cancelled');
  const destination = join(config.ownerDir, 'dist');
  await cp(input, destination, { recursive: true, dereference: true, errorOnExist: true, force: false });
  if (cancelled) throw new Error('E2E snapshot was cancelled');
  await writeFile(join(destination, '.e2e-build-stamp.json'), JSON.stringify({ fingerprint }));
} catch (error) {
  await removeOwnedDirectory(config.ownerDir, config.token);
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
} finally {
  clearTimeout(cancellationFallback);
  process.stdin.pause();
  process.stdin.destroy();
}
