/** OMP CLI installation detection and safe native configuration targets. */

import { homedir } from 'node:os';
import { join } from 'node:path';

import type { HarnessConfigurationTarget } from '../../protocol.js';
import { readUserShellEnvVar } from '../../transport/loginShellEnv.js';
import { fileExistsSafe, parseCliVersion, probeAcpCliVersion } from '../acp/acpCliProbe.js';
import { OMP_PROVIDER_ENV_KEYS } from './dialect.js';

export interface OmpDetection {
  readonly installed: boolean;
  readonly version?: string;
  readonly configPath: string;
  readonly configPresent: boolean;
  readonly providerEnvPresent?: boolean;
  readonly authDbPresent?: boolean;
  readonly failure?: string;
}

export interface DetectOmpOptions {
  readonly executablePath?: string;
  readonly runVersion?: (executable: string) => Promise<string>;
  readonly fileExists?: (path: string) => Promise<boolean>;
  readonly homeDir?: string;
  readonly sourceEnv?: Readonly<Record<string, string | undefined>>;
}

const OMP_CREDENTIAL_ENV_KEYS = OMP_PROVIDER_ENV_KEYS.filter(
  (key) => !key.startsWith('GOOGLE_CLOUD_') && key !== 'VERTEXAI_PROJECT',
);

export async function detectOmp(options: DetectOmpOptions = {}): Promise<OmpDetection> {
  const agentDir = join(options.homeDir ?? homedir(), '.omp', 'agent');
  const configPath = join(agentDir, 'config.yml');
  const authDbPath = join(agentDir, 'agent.db');
  const fileExists = options.fileExists ?? fileExistsSafe;
  try {
    const output = await (options.runVersion ?? probeAcpCliVersion)(
      options.executablePath ?? 'omp',
    );
    const version = parseCliVersion(output);
    const [configPresent, authDbPresent] = await Promise.all([
      fileExists(configPath),
      fileExists(authDbPath),
    ]);
    const checkShellEnv = options.sourceEnv !== undefined || options.fileExists === undefined;
    const providerEnvPresent = checkShellEnv
      ? OMP_CREDENTIAL_ENV_KEYS.some((key) => Boolean(readUserShellEnvVar(key, options.sourceEnv)))
      : false;
    return {
      installed: true,
      ...(version ? { version } : {}),
      configPath,
      configPresent,
      authDbPresent,
      providerEnvPresent,
    };
  } catch (error) {
    const isMissing = Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT');
    return {
      installed: false,
      configPath,
      configPresent: false,
      ...(isMissing ? {} : { failure: 'Exec could not run the OMP command line tool.' }),
    };
  }
}

export function ompConfigurationTargets(detection: OmpDetection): HarnessConfigurationTarget[] {
  const authSatisfied = Boolean(
    detection.configPresent || detection.authDbPresent || detection.providerEnvPresent,
  );
  const authDetail = detection.providerEnvPresent
    ? 'Provider credentials detected from your environment.'
    : authSatisfied
      ? 'OMP configuration found on this Mac.'
      : 'Sign in to a model provider in OMP to start sessions.';

  return [
    {
      id: 'executable_path',
      title: 'OMP command line tool',
      kind: 'executable_path',
      satisfied: detection.installed,
      description: 'Exec connects to your installed OMP CLI.',
      detail: detection.installed
        ? detection.version ? `Version ${detection.version}` : 'Installed'
        : 'Not found on this Mac.',
    },
    {
      id: 'sign_in',
      title: 'OMP provider login',
      kind: 'sign_in',
      satisfied: authSatisfied,
      description: 'Sign in to a model provider in OMP. Exec never stores your provider credentials.',
      detail: authDetail,
    },
    {
      id: 'config_file',
      title: 'OMP configuration',
      kind: 'file',
      satisfied: detection.configPresent,
      description: 'Models, roles, and extensions remain managed by OMP.',
      detail: detection.configPresent ? detection.configPath : 'No OMP configuration file yet.',
      location: detection.configPath,
    },
  ];
}
