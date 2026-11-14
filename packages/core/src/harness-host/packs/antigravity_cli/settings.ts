/** Antigravity CLI installation detection and safe native configuration. */

import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import type { HarnessConfigurationTarget } from '../../protocol.js';
import { allowlistedEnvironment } from '../../transport/childProcessChannel.js';

const VERSION_TIMEOUT_MS = 5_000;

export interface AntigravityCliDetection {
  readonly installed: boolean;
  readonly version?: string;
  readonly settingsPath: string;
  readonly settingsPresent: boolean;
  readonly failure?: string;
}

export interface DetectAntigravityCliOptions {
  readonly executablePath?: string;
  readonly runVersion?: (executable: string) => Promise<string>;
  readonly fileExists?: (path: string) => Promise<boolean>;
  readonly homeDir?: string;
}

/**
 * Detection checks the executable and user-editable settings file only.
 *
 * Native authentication and conversation state are deliberately not inspected.
 * They can contain credentials and are not required to determine whether the
 * local CLI is installed.
 */
export async function detectAntigravityCli(
  options: DetectAntigravityCliOptions = {},
): Promise<AntigravityCliDetection> {
  const settingsPath = join(options.homeDir ?? homedir(), '.gemini', 'antigravity-cli', 'settings.json');
  const fileExists = options.fileExists ?? defaultFileExists;
  try {
    const output = await (options.runVersion ?? defaultRunVersion)(options.executablePath ?? 'agy');
    const version = parseVersion(output);
    return {
      installed: true,
      ...(version ? { version } : {}),
      settingsPath,
      settingsPresent: await fileExists(settingsPath),
    };
  } catch (error) {
    const code = (error as { code?: string }).code;
    return {
      installed: false,
      settingsPath,
      settingsPresent: false,
      ...(code === 'ENOENT' ? {} : { failure: 'Exec could not run the Antigravity command line tool.' }),
    };
  }
}

export function antigravityCliConfigurationTargets(
  detection: AntigravityCliDetection,
): HarnessConfigurationTarget[] {
  return [
    {
      id: 'executable_path',
      title: 'Antigravity command line tool',
      kind: 'executable_path',
      satisfied: detection.installed,
      description: 'Exec runs your installed Antigravity agent. It never bundles its own copy.',
      detail: detection.installed
        ? detection.version ? `Version ${detection.version}` : 'Installed'
        : 'Not found on this Mac.',
    },
    {
      id: 'sign_in',
      title: 'Antigravity account',
      kind: 'sign_in',
      satisfied: detection.settingsPresent,
      description: 'Sign in with Antigravity in Terminal to configure your Google account or provider.',
      detail: detection.settingsPresent
        ? 'Antigravity settings found on this Mac.'
        : 'Sign in with Antigravity to start coding sessions.',
    },
    {
      id: 'settings_file',
      title: 'Antigravity settings',
      kind: 'file',
      satisfied: detection.settingsPresent,
      description: 'Permissions, sandboxing, models, and MCP servers remain managed by Antigravity.',
      detail: detection.settingsPresent ? detection.settingsPath : 'No Antigravity settings file yet.',
      location: detection.settingsPath,
    },
  ];
}

function parseVersion(output: string): string | undefined {
  return /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(output)?.[1];
}

function defaultRunVersion(executable: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(executable, ['--version'], { timeout: VERSION_TIMEOUT_MS, windowsHide: true, env: allowlistedEnvironment() }, (error, stdout, stderr) => {
      if (error) return reject(error);
      resolve(`${stdout}${stderr}`);
    });
  });
}

async function defaultFileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
