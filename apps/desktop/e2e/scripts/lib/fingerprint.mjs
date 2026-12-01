import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

/** Content, path and absence are hashed: clock granularity cannot hide an edit. */
export function fingerprint(root, inputs, configuration = '') {
  const hash = createHash('sha256').update(configuration);
  function visit(path) {
    if (!existsSync(path)) { hash.update(`missing:${relative(root, path)}\0`); return; }
    const entries = readdirSync(path, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = join(path, entry.name);
      if (entry.isDirectory()) {
        if (!['node_modules', 'dist', 'target', '.git'].includes(entry.name)) visit(full);
      } else if (entry.isFile()) file(full);
    }
  }
  function file(path) {
    hash.update(relative(root, path)).update('\0').update(readFileSync(path)).update('\0');
  }
  for (const input of [...inputs].sort()) {
    const path = join(root, input);
    if (!existsSync(path)) hash.update(`missing:${input}\0`);
    else if (input.endsWith('/')) visit(path);
    else file(path);
  }
  return hash.digest('hex');
}

export function studioFingerprint(root) {
  const base = 'packages/studio';
  const packages = readdirSync(join(root, base, 'packages')).sort();
  return fingerprint(root, [
    `${base}/package.json`, `${base}/package-lock.json`, `${base}/tsconfig.base.json`,
    ...packages.flatMap((name) => [
      `${base}/packages/${name}/src/`, `${base}/packages/${name}/package.json`,
    ]),
    `${base}/packages/host/scripts/`, `${base}/packages/core/assets/`,
    'packages/editor/src/', 'packages/editor/package.json', 'packages/editor/package-lock.json',
  ]);
}

/** `ossMode` is part of the identity: a self-hosted bundle must never be served as the cloud one. */
export function desktopFingerprint(root, clerkKey, ossMode = false) {
  return fingerprint(root, [
    'apps/desktop/ui/', 'apps/desktop/config/vite/', 'apps/desktop/public/',
    'apps/desktop/index.html', 'apps/desktop/console.html', 'apps/desktop/auth.html',
    'apps/desktop/vite.config.ts', 'apps/desktop/package.json', 'apps/desktop/package-lock.json',
    'packages/core/src/', 'packages/editor/vendor/', 'packages/editor/vendor.lock.json',
    'packages/editor/licenses/', 'packages/editor/UPSTREAM.md', 'assets/harnesses/',
  ], `${clerkKey}\0${studioFingerprint(root)}${ossMode ? '\0oss-mode' : ''}`);
}
