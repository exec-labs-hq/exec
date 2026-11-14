/** Hermes CLI installation detection and safe native configuration targets. */

import { homedir } from 'node:os';
import { join } from 'node:path';

import type { HarnessConfigurationTarget } from '../../protocol.js';
import { fileExistsSafe, parseCliVersion, probeAcpCliVersion } from '../acp/acpCliProbe.js';

export interface HermesDetection {
  readonly installed: boolean;
  readonly version?: string;
  readonly configPath: string;
  readonly configPresent: boolean;
  readonly failure?: string;
}

export interface DetectHermesOptions {
  readonly executablePath?: string;
  readonly runVersion?: (executable: string) => Promise<string>;
  readonly fileExists?: (path: string) => Promise<boolean>;
  readonly homeDir?: string;
}

export async function detectHermes(options: DetectHermesOptions = {}): Promise<HermesDetection> {
  const configPath = join(options.homeDir ?? homedir(), '.hermes', 'config.yaml');
  const fileExists = options.fileExists ?? fileExistsSafe;
  try {
    const output = await (options.runVersion ?? probeAcpCliVersion)(
      options.executablePath ?? 'hermes',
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
      ...(isMissing ? {} : { failure: 'Exec could not run the Hermes command line tool.' }),
    };
  }
}

export function hermesConfigurationTargets(detection: HermesDetection): HarnessConfigurationTarget[] {
  return [
    {
      id: 'executable_path',
      title: 'Hermes command line tool',
      kind: 'executable_path',
      satisfied: detection.installed,
      description: 'Exec connects to your installed Hermes CLI.',
      detail: detection.installed
        ? detection.version ? `Version ${detection.version}` : 'Installed'
        : 'Not found on this Mac.',
    },
    {
      id: 'sign_in',
      title: 'Hermes provider setup',
      kind: 'sign_in',
      satisfied: detection.configPresent,
      description: 'Configure your inference provider or OAuth login in Hermes.',
      detail: detection.configPresent
        ? 'Hermes configuration found on this Mac.'
        : 'Run Hermes setup to connect a model provider.',
    },
    {
      id: 'config_file',
      title: 'Hermes configuration',
      kind: 'file',
      satisfied: detection.configPresent,
      description: 'Providers, models, and hooks remain managed by Hermes.',
      detail: detection.configPresent ? detection.configPath : 'No Hermes configuration file yet.',
      location: detection.configPath,
    },
  ];
}
