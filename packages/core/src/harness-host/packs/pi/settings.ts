/** Pi installation detection and native configuration targets. */

import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import type { HarnessConfigurationTarget } from '../../protocol.js';
import { allowlistedEnvironment } from '../../transport/childProcessChannel.js';

const VERSION_TIMEOUT_MS = 5_000;

export interface PiDetection {
  readonly installed: boolean;
  readonly version?: string;
  readonly configPath: string;
  readonly configPresent: boolean;
  readonly failure?: string;
}

export interface DetectPiOptions {
  readonly executablePath?: string;
  readonly runVersion?: (executable: string) => Promise<string>;
  readonly fileExists?: (path: string) => Promise<boolean>;
  readonly homeDir?: string;
}

/**
 * Pi supports many provider credential paths, including its own configuration
 * and environment. Exec must not guess which one a person uses or inspect any
 * secret. A detected binary is therefore ready to try; Pi reports a provider
 * problem through its own structured session error if configuration is missing.
 */
export async function detectPi(options: DetectPiOptions = {}): Promise<PiDetection> {
  const executable = options.executablePath ?? 'pi';
  const configPath = join(options.homeDir ?? homedir(), '.pi', 'agent', 'settings.json');
  const fileExists = options.fileExists ?? defaultFileExists;

  try {
    const output = await (options.runVersion ?? defaultRunVersion)(executable);
    return {
      installed: true,
      ...(parseVersion(output) ? { version: parseVersion(output) } : {}),
      configPath,
      configPresent: await fileExists(configPath),
    };
  } catch (error) {
    const code = (error as { code?: string }).code;
    return {
      installed: false,
      configPath,
      configPresent: false,
      ...(code === 'ENOENT' ? {} : { failure: 'Exec could not run the Pi command line tool.' }),
    };
  }
}

export function piConfigurationTargets(detection: PiDetection): HarnessConfigurationTarget[] {
  return [
    {
      id: 'executable_path',
      title: 'Pi command line tool',
      kind: 'executable_path',
      satisfied: detection.installed,
      description: 'Exec runs your installed Pi agent. It never bundles its own copy.',
      detail: detection.installed
        ? detection.version
          ? `Version ${detection.version}`
          : 'Installed'
        : 'Not found on this Mac.',
    },
    {
      id: 'sign_in',
      title: 'Pi provider login',
      kind: 'sign_in',
      satisfied: detection.configPresent,
      description: 'Sign in to a model provider in Pi. Exec never stores your provider credentials.',
      detail: detection.configPresent
        ? 'Pi configuration found on this Mac.'
        : 'Sign in to a provider in Pi to start sessions.',
    },
    {
      id: 'config_file',
      title: 'Pi configuration',
      kind: 'file',
      satisfied: detection.configPresent,
      description:
        'Provider accounts, models, extensions, skills, and permissions remain Pi-owned.',
      detail: detection.configPresent ? detection.configPath : 'No Pi configuration file yet.',
      location: detection.configPath,
    },
  ];
}

/** Handles common `pi 0.48.1` and `pi-coding-agent 0.48.1` forms. */
export function parseVersion(output: string): string | undefined {
  return /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(output)?.[1];
}

function defaultRunVersion(executable: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      executable,
      ['--version'],
      { timeout: VERSION_TIMEOUT_MS, windowsHide: true, env: allowlistedEnvironment() },
      (error, stdout, stderr) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(`${stdout}${stderr}`);
      },
    );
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
