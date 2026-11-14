/** Grok Build detection and safe native configuration targets. */

import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import type { HarnessConfigurationTarget } from '../../protocol.js';
import { allowlistedEnvironment } from '../../transport/childProcessChannel.js';

const VERSION_TIMEOUT_MS = 5_000;

export interface GrokBuildDetection {
  readonly installed: boolean;
  readonly version?: string;
  readonly configPath: string;
  readonly configPresent: boolean;
  readonly failure?: string;
}

export interface DetectGrokBuildOptions {
  readonly executablePath?: string;
  readonly runVersion?: (executable: string) => Promise<string>;
  readonly fileExists?: (path: string) => Promise<boolean>;
  readonly homeDir?: string;
}

/**
 * Grok keeps its credentials in vendor-owned state.
 *
 * The local `config.toml` is the documented user-editable target, while auth
 * detection remains native-owned so no token or session state enters Exec.
 */
export async function detectGrokBuild(options: DetectGrokBuildOptions = {}): Promise<GrokBuildDetection> {
  const configPath = join(options.homeDir ?? homedir(), '.grok', 'config.toml');
  try {
    const output = await (options.runVersion ?? defaultRunVersion)(options.executablePath ?? 'grok');
    const version = parseVersion(output);
    return {
      installed: true,
      ...(version ? { version } : {}),
      configPath,
      configPresent: await (options.fileExists ?? defaultFileExists)(configPath),
    };
  } catch (error) {
    const code = (error as { code?: string }).code;
    return {
      installed: false,
      configPath,
      configPresent: false,
      ...(code === 'ENOENT' ? {} : { failure: 'Exec could not run the Grok Build command line tool.' }),
    };
  }
}

export function grokBuildConfigurationTargets(detection: GrokBuildDetection): HarnessConfigurationTarget[] {
  return [
    {
      id: 'executable_path',
      title: 'Grok Build command line tool',
      kind: 'executable_path',
      satisfied: detection.installed,
      description: 'Exec runs your installed Grok Build agent. It never bundles its own copy.',
      detail: detection.installed
        ? detection.version ? `Version ${detection.version}` : 'Installed'
        : 'Not found on this Mac.',
    },
    {
      id: 'sign_in',
      title: 'Grok Build account',
      kind: 'sign_in',
      satisfied: detection.configPresent,
      description: 'Sign in with your Grok account. Exec never reads or stores your credentials.',
      detail: detection.configPresent
        ? 'Grok Build configuration found on this Mac.'
        : 'Sign in to Grok Build to start coding sessions.',
    },
    {
      id: 'config_file',
      title: 'Grok Build configuration',
      kind: 'file',
      satisfied: detection.configPresent,
      description: 'Authentication, models, permissions, skills, plugins, and MCP servers remain Grok-owned.',
      detail: detection.configPresent ? detection.configPath : 'No Grok Build configuration file yet.',
      location: detection.configPath,
    },
  ];
}

function parseVersion(output: string): string | undefined {
  return /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(output)?.[1];
}

function defaultRunVersion(executable: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(executable, ['version'], { timeout: VERSION_TIMEOUT_MS, windowsHide: true, env: allowlistedEnvironment() }, (error, stdout, stderr) => {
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
