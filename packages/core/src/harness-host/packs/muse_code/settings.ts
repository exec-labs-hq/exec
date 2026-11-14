/** Muse Code CLI installation detection and safe native configuration targets. */

import { homedir } from 'node:os';
import { join } from 'node:path';

import type { HarnessConfigurationTarget } from '../../protocol.js';
import { fileExistsSafe, parseCliVersion, probeAcpCliVersion } from '../acp/acpCliProbe.js';

export interface MuseCodeDetection {
  readonly installed: boolean;
  readonly version?: string;
  readonly configPath: string;
  readonly configPresent: boolean;
  readonly failure?: string;
}

export interface DetectMuseCodeOptions {
  readonly executablePath?: string;
  readonly runVersion?: (executable: string) => Promise<string>;
  readonly fileExists?: (path: string) => Promise<boolean>;
  readonly homeDir?: string;
}

export async function detectMuseCode(options: DetectMuseCodeOptions = {}): Promise<MuseCodeDetection> {
  const configPath = join(options.homeDir ?? homedir(), '.config', 'muse', 'config.json');
  const fileExists = options.fileExists ?? fileExistsSafe;
  try {
    const output = await (options.runVersion ?? probeAcpCliVersion)(
      options.executablePath ?? 'muse',
    );
    const version = parseCliVersion(output);
    return {
      installed: true,
      ...(version ? { version } : {}),
      configPath,
      configPresent: await fileExists(configPath),
    };
  } catch (error) {
    const isMissing = Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT');
    return {
      installed: false,
      configPath,
      configPresent: false,
      ...(isMissing ? {} : { failure: 'Exec could not run the Muse Code command line tool.' }),
    };
  }
}

export function museCodeConfigurationTargets(detection: MuseCodeDetection): HarnessConfigurationTarget[] {
  return [
    {
      id: 'executable_path',
      title: 'Muse Code command line tool',
      kind: 'executable_path',
      satisfied: detection.installed,
      description: 'Exec connects to your installed Muse Code CLI.',
      detail: detection.installed
        ? detection.version ? `Version ${detection.version}` : 'Installed'
        : 'Not found on this Mac.',
    },
    {
      id: 'sign_in',
      title: 'Muse Code account',
      kind: 'sign_in',
      satisfied: detection.configPresent,
      description: 'Sign in to a model provider in Muse Code. Exec never stores your credentials.',
      detail: detection.configPresent
        ? 'Muse Code configuration found on this Mac.'
        : 'Sign in to Muse Code to start coding sessions.',
    },
    {
      id: 'config_file',
      title: 'Muse Code configuration',
      kind: 'file',
      satisfied: detection.configPresent,
      description: 'Account sign-in, models, and workspace settings remain managed by Muse Code.',
      detail: detection.configPresent ? detection.configPath : 'No Muse Code configuration file yet.',
      location: detection.configPath,
    },
  ];
}
