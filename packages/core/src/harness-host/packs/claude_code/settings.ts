/** Claude Agent installation detection and vendor-owned configuration targets. */

import { execFile } from 'node:child_process';
import { access, constants } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

import type { HarnessConfigurationTarget } from '../../protocol.js';
import { allowlistedEnvironment } from '../../transport/childProcessChannel.js';

const VERSION_TIMEOUT_MS = 5_000;

export interface ClaudeCodeDetection {
  readonly installed: boolean;
  readonly executablePath?: string;
  readonly version?: string;
  readonly configPath: string;
  readonly configPresent: boolean;
  readonly failure?: string;
}

export interface DetectClaudeCodeOptions {
  readonly executablePath?: string;
  readonly runVersion?: (executable: string) => Promise<string>;
  readonly fileExists?: (path: string) => Promise<boolean>;
  readonly findExecutable?: (name: string) => Promise<string | undefined>;
  readonly homeDir?: string;
}

/**
 * Detect the system-installed Claude executable without reading credentials.
 *
 * The Agent SDK uses API-key authentication for embedded products. Its account
 * state is established only when a session starts, so detection deliberately
 * does not inspect `~/.claude` credential material or claim a login state.
 */
export async function detectClaudeCode(
  options: DetectClaudeCodeOptions = {},
): Promise<ClaudeCodeDetection> {
  const executable =
    options.executablePath ?? (await (options.findExecutable ?? findExecutableOnPath)('claude'));
  const configPath = join(options.homeDir ?? homedir(), '.claude', 'settings.json');
  const fileExists = options.fileExists ?? defaultFileExists;

  if (!executable) {
    return { installed: false, configPath, configPresent: false };
  }
  try {
    const output = await (options.runVersion ?? defaultRunVersion)(executable);
    return {
      installed: true,
      executablePath: executable,
      ...(parseVersion(output) ? { version: parseVersion(output) } : {}),
      configPath,
      configPresent: await fileExists(configPath),
    };
  } catch {
    return {
      installed: false,
      configPath,
      configPresent: false,
      failure: 'Exec could not run the Claude command line tool.',
    };
  }
}

export function claudeCodeConfigurationTargets(
  detection: ClaudeCodeDetection,
  apiKeyPresent = false,
): HarnessConfigurationTarget[] {
  return [
    {
      id: 'executable_path',
      title: 'Claude command line tool',
      kind: 'executable_path',
      satisfied: detection.installed,
      description: 'Exec uses your installed Claude command line tool.',
      detail: detection.installed
        ? detection.version
          ? `Version ${detection.version}`
          : 'Installed'
        : 'Not found on this Mac.',
    },
    {
      id: 'sign_in',
      title: 'Claude account',
      kind: 'sign_in',
      satisfied: detection.configPresent || apiKeyPresent,
      description: 'Sign in with your Anthropic account in Claude Code. Exec never stores your login session.',
      detail: detection.configPresent
        ? 'Claude account configuration found on this Mac.'
        : 'Sign in to Claude Code or add an API key below.',
    },
    {
      id: 'api_key',
      title: 'Claude Code API key',
      kind: 'api_key',
      satisfied: apiKeyPresent,
      description: 'Claude Code sessions use an API key stored in your system keychain.',
      detail: apiKeyPresent
        ? 'Stored securely in your system keychain.'
        : 'Add an API key in Exec to start Claude Code sessions.',
    },
    {
      id: 'config_file',
      title: 'Claude configuration',
      kind: 'file',
      satisfied: detection.configPresent,
      description:
        'Project instructions, plugins, MCP servers, and permissions remain Claude-owned.',
      detail: detection.configPresent ? detection.configPath : 'No Claude configuration file yet.',
      location: detection.configPath,
    },
  ];
}

export function parseVersion(output: string): string | undefined {
  return /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(output)?.[1];
}

/** Resolve a system executable without shelling out or inheriting shell aliases. */
export async function findExecutableOnPath(name: string): Promise<string | undefined> {
  const path = allowlistedEnvironment().PATH ?? process.env.PATH;
  if (!path) return undefined;
  const candidates = path
    .split(delimiter)
    .filter((entry) => entry !== '')
    .map((entry) => join(entry, name));
  for (const candidate of candidates) {
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Keep checking. A PATH entry may be stale or contain a directory.
    }
  }
  return undefined;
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
