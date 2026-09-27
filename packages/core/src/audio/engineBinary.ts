import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const AUDIO_ENGINE_BINARY = 'exec-audiod';

export const DEFAULT_RESPAWN_DELAYS_MS: readonly number[] = [250, 500, 1000, 2000, 5000];

/** Locate the engine binary from an explicit path, the checkout, or PATH. */
export function resolveEngineBinary(explicit?: string): { command: string; available: boolean } {
  if (explicit !== undefined) {
    return { command: explicit, available: true };
  }

  const env = process.env.EXEC_ENGINE_PATH;
  if (env !== undefined && env.length > 0) {
    return { command: env, available: existsSync(env) };
  }

  const root = fileURLToPath(new URL('../..', import.meta.url));
  const executable =
    process.platform === 'win32' ? `${AUDIO_ENGINE_BINARY}.exe` : AUDIO_ENGINE_BINARY;
  for (const relativePath of [
    join('..', 'engine', 'target', 'release', executable),
    join('..', 'engine', 'target', 'debug', executable),
  ]) {
    const candidate = join(root, relativePath);
    if (existsSync(candidate)) return { command: candidate, available: true };
  }

  for (const directory of (process.env.PATH ?? '').split(delimiter)) {
    if (directory.length > 0 && existsSync(join(directory, executable))) {
      return { command: join(directory, executable), available: true };
    }
  }

  return { command: executable, available: false };
}
