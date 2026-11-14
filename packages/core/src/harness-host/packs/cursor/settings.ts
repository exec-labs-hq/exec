/** Cursor CLI installation detection and safe native configuration targets. */

import { homedir } from 'node:os';
import { join } from 'node:path';

import type { HarnessConfigurationTarget } from '../../protocol.js';
import { fileExistsSafe, parseCliVersion, probeAcpCliVersion } from '../acp/acpCliProbe.js';

export interface CursorDetection {
  readonly installed: boolean;
  readonly version?: string;
  readonly settingsPath: string;
  readonly settingsPresent: boolean;
  readonly failure?: string;
}

export interface DetectCursorOptions {
  readonly executablePath?: string;
  readonly runVersion?: (executable: string) => Promise<string>;
  readonly fileExists?: (path: string) => Promise<boolean>;
  readonly homeDir?: string;
}

export async function detectCursor(options: DetectCursorOptions = {}): Promise<CursorDetection> {
  const settingsPath = join(options.homeDir ?? homedir(), '.cursor', 'cli-config.json');
  const fileExists = options.fileExists ?? fileExistsSafe;
  try {
    const output = await (options.runVersion ?? probeAcpCliVersion)(
      options.executablePath ?? 'cursor-agent',
    );
    const version = parseCliVersion(output);
    return {
      installed: true,
      ...(version ? { version } : {}),
      settingsPath,
      settingsPresent: await fileExists(settingsPath),
    };
  } catch (error) {
    const isMissing = Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT');
    return {
      installed: false,
      settingsPath,
      settingsPresent: false,
      ...(isMissing ? {} : { failure: 'Exec could not run the Cursor command line tool.' }),
    };
  }
}

export function cursorConfigurationTargets(detection: CursorDetection): HarnessConfigurationTarget[] {
  return [
    {
      id: 'executable_path',
      title: 'Cursor command line tool',
      kind: 'executable_path',
      satisfied: detection.installed,
      description: 'Exec connects to your installed cursor-agent CLI.',
      detail: detection.installed
        ? detection.version ? `Version ${detection.version}` : 'Installed'
        : 'Not found on this Mac.',
    },
    {
      id: 'sign_in',
      title: 'Cursor account',
      kind: 'sign_in',
      satisfied: detection.settingsPresent,
      description: 'Sign in with your Cursor account. Exec never stores your Cursor credentials.',
      detail: detection.settingsPresent
        ? 'Cursor CLI settings found on this Mac.'
        : 'Sign in to Cursor to start coding sessions.',
    },
    {
      id: 'settings_file',
      title: 'Cursor CLI settings',
      kind: 'file',
      satisfied: detection.settingsPresent,
      description: 'Account sign-in and CLI preferences remain managed by Cursor.',
      detail: detection.settingsPresent ? detection.settingsPath : 'No Cursor CLI settings file yet.',
      location: detection.settingsPath,
    },
  ];
}
