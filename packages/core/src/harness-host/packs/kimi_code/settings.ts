/** Kimi Code detection and configuration targets. */

import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import type { HarnessConfigurationTarget } from '../../protocol.js';
import { allowlistedEnvironment } from '../../transport/childProcessChannel.js';

const VERSION_TIMEOUT_MS = 5_000;

export interface KimiCodeDetection {
  readonly installed: boolean;
  readonly version?: string;
  readonly codeHome: string;
  readonly configPath: string;
  readonly configPresent: boolean;
  readonly failure?: string;
}

export interface DetectKimiCodeOptions {
  readonly executablePath?: string;
  readonly runVersion?: (executable: string) => Promise<string>;
  readonly fileExists?: (path: string) => Promise<boolean>;
  readonly homeDir?: string;
  readonly codeHome?: string;
}

/**
 * Detection intentionally does not inspect Kimi credentials.
 *
 * Kimi stores OAuth and provider state in its own data root.  Reading a file
 * merely to guess authentication would be both brittle and a secret boundary
 * violation, so session setup reports any native sign-in requirement instead.
 */
export async function detectKimiCode(
  options: DetectKimiCodeOptions = {},
): Promise<KimiCodeDetection> {
  const executable = options.executablePath ?? 'kimi';
  const codeHome = options.codeHome ?? process.env.KIMI_CODE_HOME ?? join(options.homeDir ?? homedir(), '.kimi-code');
  const configPath = join(codeHome, 'config.toml');
  try {
    const output = await (options.runVersion ?? defaultRunVersion)(executable);
    return {
      installed: true,
      ...(parseVersion(output) ? { version: parseVersion(output) } : {}),
      codeHome,
      configPath,
      configPresent: await (options.fileExists ?? defaultFileExists)(configPath),
    };
  } catch (error) {
    const code = (error as { code?: string }).code;
    return {
      installed: false,
      codeHome,
      configPath,
      configPresent: false,
      ...(code === 'ENOENT' ? {} : { failure: 'Exec could not run the Kimi Code command line tool.' }),
    };
  }
}

export function kimiCodeConfigurationTargets(
  detection: KimiCodeDetection,
): HarnessConfigurationTarget[] {
  return [
    {
      id: 'executable_path',
      title: 'Kimi Code command line tool',
      kind: 'executable_path',
      satisfied: detection.installed,
      description: 'Exec runs your installed Kimi Code agent. It never bundles its own copy.',
      detail: detection.installed
        ? detection.version ? `Version ${detection.version}` : 'Installed'
        : 'Not found on this Mac.',
    },
    {
      id: 'sign_in',
      title: 'Kimi Code account',
      kind: 'sign_in',
      satisfied: detection.configPresent,
      description: 'Sign in with your Kimi Code account via browser device login.',
      detail: detection.configPresent
        ? 'Kimi Code configuration found on this Mac.'
        : 'Sign in to Kimi Code to start coding sessions.',
    },
    {
      id: 'config_file',
      title: 'Kimi Code configuration',
      kind: 'file',
      satisfied: detection.configPresent,
      description: 'Accounts, providers, models, skills, plugins, and permissions remain Kimi-owned.',
      detail: detection.configPresent ? detection.configPath : 'No Kimi Code configuration file yet.',
      location: detection.configPath,
    },
  ];
}

export function parseVersion(output: string): string | undefined {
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
