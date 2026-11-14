/** OpenCode detection and safe native configuration targets. */

import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import type { HarnessConfigurationTarget } from '../../protocol.js';
import { allowlistedEnvironment } from '../../transport/childProcessChannel.js';

const VERSION_TIMEOUT_MS = 5_000;

export interface OpenCodeDetection {
  readonly installed: boolean;
  readonly version?: string;
  readonly configPath: string;
  readonly configPresent: boolean;
  readonly failure?: string;
}

export interface DetectOpenCodeOptions {
  readonly executablePath?: string;
  readonly runVersion?: (executable: string) => Promise<string>;
  readonly fileExists?: (path: string) => Promise<boolean>;
  readonly homeDir?: string;
  readonly configHome?: string;
}

/** Detection never reads OpenCode's provider or OAuth credential stores. */
export async function detectOpenCode(options: DetectOpenCodeOptions = {}): Promise<OpenCodeDetection> {
  const executable = options.executablePath ?? 'opencode';
  const configHome = options.configHome ?? process.env.XDG_CONFIG_HOME ?? join(options.homeDir ?? homedir(), '.config');
  const configPath = join(configHome, 'opencode', 'opencode.json');
  try {
    const output = await (options.runVersion ?? defaultRunVersion)(executable);
    return {
      installed: true,
      ...(parseVersion(output) ? { version: parseVersion(output) } : {}),
      configPath,
      configPresent: await (options.fileExists ?? defaultFileExists)(configPath),
    };
  } catch (error) {
    const code = (error as { code?: string }).code;
    return {
      installed: false,
      configPath,
      configPresent: false,
      ...(code === 'ENOENT' ? {} : { failure: 'Exec could not run the OpenCode command line tool.' }),
    };
  }
}

export function openCodeConfigurationTargets(detection: OpenCodeDetection): HarnessConfigurationTarget[] {
  return [
    {
      id: 'executable_path',
      title: 'OpenCode command line tool',
      kind: 'executable_path',
      satisfied: detection.installed,
      description: 'Exec runs your installed OpenCode agent. It never bundles its own copy.',
      detail: detection.installed
        ? detection.version ? `Version ${detection.version}` : 'Installed'
        : 'Not found on this Mac.',
    },
    {
      id: 'sign_in',
      title: 'OpenCode provider login',
      kind: 'sign_in',
      satisfied: detection.configPresent,
      description: 'Sign in to a model provider in OpenCode. Exec never stores your credentials.',
      detail: detection.configPresent
        ? 'OpenCode configuration found on this Mac.'
        : 'Sign in to a provider in OpenCode to start sessions.',
    },
    {
      id: 'config_file',
      title: 'OpenCode configuration',
      kind: 'file',
      satisfied: detection.configPresent,
      description: 'Accounts, providers, models, agents, plugins, and permissions remain OpenCode-owned.',
      detail: detection.configPresent ? detection.configPath : 'No OpenCode configuration file yet.',
      location: detection.configPath,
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
