import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * Where every Exec process writes logs. Mirrors the Rust adapter
 * (`exec-runtime-logging`) so each process resolves the same directory on its
 * own and no spawn site has to pass it down.
 */
export function defaultLogDirectory(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string | undefined {
  if (env.EXEC_LOG_DIR) return env.EXEC_LOG_DIR;
  if (!home) return undefined;
  if (platform === 'darwin') return join(home, 'Library', 'Logs', 'Exec');
  return join(env.XDG_STATE_HOME || join(home, '.local', 'state'), 'exec', 'logs');
}
