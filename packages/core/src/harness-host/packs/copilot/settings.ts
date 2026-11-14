/** GitHub Copilot CLI detection and safe native configuration targets. */

import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import type { HarnessConfigurationTarget } from '../../protocol.js';
import { allowlistedEnvironment } from '../../transport/childProcessChannel.js';

const VERSION_TIMEOUT_MS = 5_000;

export interface CopilotDetection {
  readonly installed: boolean;
  readonly version?: string;
  readonly copilotHome: string;
  readonly settingsPath: string;
  readonly settingsPresent: boolean;
  readonly failure?: string;
}

export interface DetectCopilotOptions {
  readonly executablePath?: string;
  readonly runVersion?: (executable: string) => Promise<string>;
  readonly fileExists?: (path: string) => Promise<boolean>;
  readonly homeDir?: string;
  readonly copilotHome?: string;
}

/**
 * Detection never reads Copilot's `config.json`, because it can contain
 * authentication and internal application state. The documented, user-editable
 * `settings.json` is the only file Exec offers to open.
 */
export async function detectCopilot(options: DetectCopilotOptions = {}): Promise<CopilotDetection> {
  const executable = options.executablePath ?? 'copilot';
  const copilotHome = options.copilotHome ?? process.env.COPILOT_HOME ?? join(options.homeDir ?? homedir(), '.copilot');
  const settingsPath = join(copilotHome, 'settings.json');
  try {
    const output = await (options.runVersion ?? defaultRunVersion)(executable);
    return {
      installed: true,
      ...(parseVersion(output) ? { version: parseVersion(output) } : {}),
      copilotHome,
      settingsPath,
      settingsPresent: await (options.fileExists ?? defaultFileExists)(settingsPath),
    };
  } catch (error) {
    const code = (error as { code?: string }).code;
    return {
      installed: false,
      copilotHome,
      settingsPath,
      settingsPresent: false,
      ...(code === 'ENOENT' ? {} : { failure: 'Exec could not run the GitHub Copilot command line tool.' }),
    };
  }
}

export function copilotConfigurationTargets(detection: CopilotDetection): HarnessConfigurationTarget[] {
  return [
    {
      id: 'executable_path',
      title: 'GitHub Copilot command line tool',
      kind: 'executable_path',
      satisfied: detection.installed,
      description: 'Exec runs your installed GitHub Copilot agent. It never bundles its own copy.',
      detail: detection.installed
        ? detection.version ? `Version ${detection.version}` : 'Installed'
        : 'Not found on this Mac.',
    },
    {
      id: 'sign_in',
      title: 'GitHub Copilot account',
      kind: 'sign_in',
      satisfied: detection.settingsPresent,
      description: 'Sign in with your GitHub account. Exec never reads or stores your Copilot token.',
      detail: detection.settingsPresent
        ? 'GitHub Copilot account settings found on this Mac.'
        : 'Sign in with GitHub Copilot to start coding sessions.',
    },
    {
      id: 'settings_file',
      title: 'GitHub Copilot settings',
      kind: 'file',
      satisfied: detection.settingsPresent,
      description: 'Authentication, extensions, skills, MCP servers, permissions, and settings remain Copilot-owned.',
      detail: detection.settingsPresent ? detection.settingsPath : 'No GitHub Copilot settings file yet.',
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
