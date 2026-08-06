/** Command Code installation detection without inspecting native credentials. */

import { execFile } from 'node:child_process';

import type { HarnessConfigurationTarget } from '../../protocol.js';

const VERSION_TIMEOUT_MS = 5_000;

export interface CommandCodeDetection {
  readonly installed: boolean;
  readonly version?: string;
  readonly failure?: string;
}

export interface DetectCommandCodeOptions {
  readonly executablePath?: string;
  readonly runVersion?: (executable: string) => Promise<string>;
}

/**
 * Command Code stores its native authentication in a private file.
 *
 * Detection checks only whether the executable can run. It neither opens nor
 * infers state from the authentication store, so no credential can reach the
 * inventory, logs, or renderer.
 */
export async function detectCommandCode(
  options: DetectCommandCodeOptions = {},
): Promise<CommandCodeDetection> {
  const executable = options.executablePath ?? 'cmd';
  try {
    const output = await (options.runVersion ?? defaultRunVersion)(executable);
    const version = parseVersion(output);
    return { installed: true, ...(version ? { version } : {}) };
  } catch (error) {
    const code = (error as { code?: string }).code;
    return {
      installed: false,
      ...(code === 'ENOENT' ? {} : { failure: 'Exec could not run the Command Code command line tool.' }),
    };
  }
}

export function commandCodeConfigurationTargets(
  detection: CommandCodeDetection,
): HarnessConfigurationTarget[] {
  return [{
    id: 'executable_path',
    title: 'Command Code command line tool',
    kind: 'executable_path',
    satisfied: detection.installed,
    description: 'Exec uses your installed Command Code agent in safe plan mode.',
    detail: detection.installed
      ? detection.version ? `Version ${detection.version}` : 'Installed'
      : 'Not found on this Mac.',
  }];
}

function parseVersion(output: string): string | undefined {
  return /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(output)?.[1];
}

function defaultRunVersion(executable: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(executable, ['--version'], { timeout: VERSION_TIMEOUT_MS, windowsHide: true }, (error, stdout, stderr) => {
      if (error) return reject(error);
      resolve(`${stdout}${stderr}`);
    });
  });
}
