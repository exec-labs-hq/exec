/**
 * Minimal .env loader (no dependency).
 *
 * Loads KEY=VALUE lines from a .env file into process.env without overwriting
 * already-set vars. Keeps the core dependency-free; dotenv not required.
 */

import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export function loadDotenv(path = '.env', { override = false } = {}): Record<string, string> {
  const loaded: Record<string, string> = {};
  if (!existsSync(path)) return loaded;
  for (const raw of readFileSync(path, 'utf-8').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || !line.includes('=')) continue;
    const idx = line.indexOf('=');
    const key = line.slice(0, idx).trim();
    let val = line.slice(idx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (override || !(key in process.env)) process.env[key] = val;
    loaded[key] = val;
  }
  return loaded;
}

/** Locate the repo root by walking upward from `start`.
 *
 * In dev, the root is the directory that contains the shared Makefile plus the
 * core package. Packaged production should not depend on this path; it will
 * use the hosted service/config path instead.
 */
export function findRepoRoot(start = process.cwd()): string | null {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, 'Makefile')) && existsSync(join(dir, 'packages/core/package.json'))) {
      return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** Load the development root `.env`, falling back to cwd `.env` for scripts
 * launched outside the repo. Shell env wins unless `override` is true.
 */
export function loadRepoDotenv({ override = false } = {}): Record<string, string> {
  const root = findRepoRoot();
  if (root) return loadDotenv(join(root, '.env'), { override });
  return loadDotenv('.env', { override });
}
