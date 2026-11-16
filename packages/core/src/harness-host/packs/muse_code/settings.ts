/** Muse Code CLI installation detection and safe native configuration targets. */

import { join } from 'node:path';

import type { HarnessConfigurationTarget } from '../../protocol.js';
import { fileExistsSafe, parseCliVersion, probeAcpCliVersion } from '../acp/acpCliProbe.js';
import { resolveMuseChildEnv, resolveMuseConfigDir } from './museState.js';

export interface MuseCodeDetection {
  readonly installed: boolean;
  readonly version?: string;
  readonly configPath: string;
  readonly configPresent: boolean;
  readonly authPresent?: boolean;
  readonly apiKeyPresent?: boolean;
  readonly failure?: string;
}

export interface DetectMuseCodeOptions {
  readonly executablePath?: string;
  readonly runVersion?: (executable: string) => Promise<string>;
  readonly fileExists?: (path: string) => Promise<boolean>;
  readonly homeDir?: string;
  readonly sourceEnv?: Readonly<Record<string, string | undefined>>;
}

export async function detectMuseCode(options: DetectMuseCodeOptions = {}): Promise<MuseCodeDetection> {
  const configDir = resolveMuseConfigDir(options.sourceEnv, options.homeDir);
  const configPath = join(configDir, 'settings.json');
  const authPath = join(configDir, 'auth.json');
  const fileExists = options.fileExists ?? fileExistsSafe;
  try {
    const output = await (options.runVersion ?? probeAcpCliVersion)(
      options.executablePath ?? 'muse',
    );
    const version = parseCliVersion(output);
    const [settingsPresent, authPresent] = await Promise.all([
      fileExists(configPath),
      fileExists(authPath),
    ]);
    const apiKeyPresent = Boolean(resolveMuseChildEnv(options.sourceEnv).META_API_KEY);
    return {
      installed: true,
      ...(version ? { version } : {}),
      configPath,
      configPresent: settingsPresent,
      authPresent,
      apiKeyPresent,
    };
  } catch (error) {
    const isMissing = Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT');
    return {
      installed: false,
      configPath,
      configPresent: false,
      authPresent: false,
      apiKeyPresent: false,
      ...(isMissing ? {} : { failure: 'Exec could not run the Muse Code command line tool.' }),
    };
  }
}

export function museCodeConfigurationTargets(detection: MuseCodeDetection): HarnessConfigurationTarget[] {
  const authSatisfied = Boolean(
    detection.authPresent || detection.apiKeyPresent || detection.configPresent,
  );
  const authDetail = detection.apiKeyPresent
    ? 'Meta API credentials detected from your environment.'
    : authSatisfied
      ? 'Muse Code account found on this Mac.'
      : 'Sign in to Muse Code to start coding sessions.';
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
      satisfied: authSatisfied,
      description: 'Sign in to a model provider in Muse Code. Exec never stores your credentials.',
      detail: authDetail,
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
