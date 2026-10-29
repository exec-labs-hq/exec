import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const FEATURES = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCANNED = ['orchestration', 'navigation/sidebar', 'settings/orchestration'];
const FORBIDDEN = [/\u2014/u, /sidecar/iu, /local service/iu, /handshake/iu, /transport/iu, /rejected/iu, /bridge/iu, /catching up/iu];

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sources(path);
    return /\.(ts|tsx)$/u.test(name) ? [path] : [];
  });
}

describe('swarm UI copy', () => {
  it('no_forbidden_copy_or_em_dash_scan', () => {
    const hits = SCANNED.flatMap((area) => sources(join(FEATURES, area))).flatMap((path) => {
      const text = readFileSync(path, 'utf8');
      return FORBIDDEN.filter((pattern) => pattern.test(text)).map((pattern) => `${path}: ${pattern}`);
    });
    expect(hits).toEqual([]);
  });
});
