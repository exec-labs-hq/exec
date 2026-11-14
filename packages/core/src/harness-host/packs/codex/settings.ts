/**
 * Codex detection and configuration targets.
 *
 * Feature: `planning/features/2026-07-30-harness-host.md` (T4).
 *
 * Detection answers one product question: can the user start a Codex session
 * right now, and if not, what is the single next thing they should do? Every
 * negative answer therefore carries a specific action rather than a diagnosis.
 *
 * Rules this file keeps:
 *
 * - **Detection never throws.** A missing binary, a hung `--version`, or an
 *   unreadable config is a readiness state, not a crash.
 * - **`--version` is bounded.** A hung vendor process must not hang the Agents
 *   page; it times out and reads as an error.
 * - **No secret is read, logged, or returned.** Sign-in is detected by the
 *   *presence* of credentials, never by their value.
 * - **No config file is written.** Vendor configuration stays vendor-owned;
 *   Exec reveals and reports, it does not edit.
 */

import { execFile } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import type { HarnessConfigurationTarget } from '../../protocol.js';
import { allowlistedEnvironment } from '../../transport/childProcessChannel.js';
import { CODEX_MINIMUM_VERSION } from './protocol.js';

/** How long `codex --version` may take before it counts as broken. */
const VERSION_TIMEOUT_MS = 5_000;

export interface CodexDetection {
  readonly installed: boolean;
  readonly version?: string;
  readonly versionSupported: boolean;
  readonly signedIn: boolean;
  /** How the user is signed in, when Codex records it. Never a credential. */
  readonly authMode?: string;
  readonly codexHome: string;
  readonly configPath: string;
  readonly configPresent: boolean;
  /** User-safe reason detection could not complete. */
  readonly failure?: string;
}

export interface DetectCodexOptions {
  readonly executablePath?: string;
  /** Injected in tests so no test shells out. */
  readonly runVersion?: (executable: string) => Promise<string>;
  readonly readAuth?: (path: string) => Promise<string | null>;
  readonly fileExists?: (path: string) => Promise<boolean>;
  readonly homeDir?: string;
}

export async function detectCodex(options: DetectCodexOptions = {}): Promise<CodexDetection> {
  const executable = options.executablePath ?? 'codex';
  const home = options.homeDir ?? homedir();
  // `CODEX_HOME` is Codex's own override; honouring it keeps Exec's view of
  // "signed in" identical to what the CLI itself would use.
  const codexHome = process.env.CODEX_HOME ?? join(home, '.codex');
  const configPath = join(codexHome, 'config.toml');
  const authPath = join(codexHome, 'auth.json');
  const exists = options.fileExists ?? defaultFileExists;

  const notInstalled = (failure?: string): CodexDetection => ({
    installed: false,
    versionSupported: false,
    signedIn: false,
    codexHome,
    configPath,
    configPresent: false,
    ...(failure ? { failure } : {}),
  });

  let versionOutput: string;
  try {
    versionOutput = await (options.runVersion ?? defaultRunVersion)(executable);
  } catch (error) {
    // ENOENT is "not installed"; anything else is installed-but-broken, and the
    // two need different copy, so they are not collapsed.
    const code = (error as { code?: string }).code;
    if (code === 'ENOENT') return notInstalled();
    return notInstalled('Exec could not run the Codex command line tool.');
  }

  const version = parseVersion(versionOutput);
  const [signedIn, authMode] = await readAuthState(authPath, options.readAuth ?? defaultReadFile);

  return {
    installed: true,
    ...(version ? { version } : {}),
    // An unparseable version is treated as supported rather than blocking the
    // user: a vendor changing its `--version` format must not disable Codex.
    versionSupported: version === undefined || isAtLeast(version, CODEX_MINIMUM_VERSION),
    signedIn,
    ...(authMode ? { authMode } : {}),
    codexHome,
    configPath,
    configPresent: await exists(configPath),
  };
}

/**
 * The configuration surface the Agents settings page renders for Codex.
 *
 * `detail` is user-facing copy. It never contains a credential, and it names a
 * path only where revealing that path is the point of the row.
 */
export function codexConfigurationTargets(detection: CodexDetection): HarnessConfigurationTarget[] {
  return [
    {
      id: 'executable_path',
      title: 'Codex command line tool',
      kind: 'executable_path',
      satisfied: detection.installed,
      description: 'Exec runs your installed Codex agent. It never bundles its own copy.',
      detail: detection.installed
        ? detection.version
          ? `Version ${detection.version}`
          : 'Installed'
        : 'Not found on this Mac.',
    },
    {
      id: 'sign_in',
      title: 'Codex account',
      kind: 'sign_in',
      satisfied: detection.signedIn,
      description: 'Sign in with the Codex command line tool. Exec never stores your credentials.',
      detail: detection.signedIn
        ? describeAuthMode(detection.authMode)
        : 'Not signed in to Codex yet.',
    },
    {
      id: 'config_file',
      title: 'Codex configuration',
      kind: 'file',
      satisfied: detection.configPresent,
      description: 'Models, approvals, sandboxing, and MCP servers stay in your Codex settings.',
      detail: detection.configPresent ? detection.configPath : 'No Codex configuration file yet.',
      location: detection.configPath,
    },
  ];
}

async function readAuthState(
  authPath: string,
  read: (path: string) => Promise<string | null>,
): Promise<[boolean, string | undefined]> {
  const contents = await read(authPath);
  if (contents === null) return [false, undefined];
  try {
    const parsed = JSON.parse(contents) as Record<string, unknown>;
    // Presence only. The values are credentials and are never read further,
    // returned, or logged.
    const signedIn =
      typeof parsed.OPENAI_API_KEY === 'string' && parsed.OPENAI_API_KEY.length > 0
        ? true
        : parsed.tokens !== undefined && parsed.tokens !== null;
    const authMode = typeof parsed.auth_mode === 'string' ? parsed.auth_mode : undefined;
    return [signedIn, authMode];
  } catch {
    // A corrupt auth file is not a sign-in.
    return [false, undefined];
  }
}

function describeAuthMode(authMode: string | undefined): string {
  switch (authMode) {
    case 'chatgpt':
      return 'Signed in with ChatGPT.';
    case 'apikey':
    case 'api_key':
      return 'Signed in with an API key.';
    default:
      return 'Signed in.';
  }
}

/** `codex-cli 0.145.0` -> `0.145.0`. */
export function parseVersion(output: string): string | undefined {
  return /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(output)?.[1];
}

/**
 * Semantic-version comparison, prerelease-aware enough for a floor check.
 *
 * A prerelease of the minimum version (`0.145.0-rc.1`) sorts *below* it, which is
 * the conservative reading: an unreleased build has not been verified.
 */
export function isAtLeast(version: string, minimum: string): boolean {
  const parse = (value: string) => {
    const [core, prerelease] = value.split('-', 2);
    const parts = core.split('.').map((part) => Number.parseInt(part, 10) || 0);
    return { parts, prerelease };
  };
  const left = parse(version);
  const right = parse(minimum);
  for (let index = 0; index < 3; index += 1) {
    const a = left.parts[index] ?? 0;
    const b = right.parts[index] ?? 0;
    if (a !== b) return a > b;
  }
  if (left.prerelease === right.prerelease) return true;
  if (left.prerelease === undefined) return true;
  if (right.prerelease === undefined) return false;
  return left.prerelease >= right.prerelease;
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

async function defaultReadFile(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return null;
  }
}

async function defaultFileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
