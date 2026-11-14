/**
 * Cursor CLI authentication fallback from an active Cursor Desktop IDE session.
 *
 * Newer `cursor-agent` builds keep a separate keychain token that can expire while the
 * person remains signed in to Cursor Desktop IDE (`state.vscdb`). Reading that existing
 * local IDE token read-only into the supervised `cursor-agent` child environment avoids
 * false `Authentication required` failures without storing or logging any credential.
 */

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { readUserShellEnvVar } from '../../transport/loginShellEnv.js';

const CACHE_TTL_MS = 60_000;
let cachedDesktopToken: { readonly value: string | null; readonly expiresAt: number } | null = null;

export function cursorDesktopStateDbPath(
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  if (platform === 'darwin') {
    return join(home, 'Library', 'Application Support', 'Cursor', 'User', 'globalStorage', 'state.vscdb');
  }
  if (platform === 'win32') {
    const appData = env.APPDATA ?? join(home, 'AppData', 'Roaming');
    return join(appData, 'Cursor', 'User', 'globalStorage', 'state.vscdb');
  }
  const configRoot = env.XDG_CONFIG_HOME ?? join(home, '.config');
  return join(configRoot, 'Cursor', 'User', 'globalStorage', 'state.vscdb');
}

function isJwtExpired(token: string): boolean {
  const parts = token.split('.');
  if (parts.length < 2 || !parts[1]) return false;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { exp?: unknown };
    if (typeof payload.exp !== 'number') return false;
    return payload.exp * 1000 <= Date.now() + 5_000;
  } catch {
    return false;
  }
}

export function readCursorDesktopAccessToken(
  sourceEnv?: Readonly<Record<string, string | undefined>>,
): string | null {
  if (process.env.NODE_TEST_CONTEXT && !sourceEnv) return null;
  const now = Date.now();
  if (cachedDesktopToken && now < cachedDesktopToken.expiresAt) {
    return cachedDesktopToken.value;
  }
  const dbPath = cursorDesktopStateDbPath(process.platform, sourceEnv?.HOME ?? homedir(), sourceEnv ?? process.env);
  if (!existsSync(dbPath)) {
    cachedDesktopToken = { value: null, expiresAt: now + CACHE_TTL_MS };
    return null;
  }
  try {
    const raw = execFileSync(
      'sqlite3',
      ['-readonly', dbPath, "SELECT value FROM ItemTable WHERE key='cursorAuth/accessToken' LIMIT 1;"],
      { encoding: 'utf8', timeout: 2_500, stdio: ['ignore', 'pipe', 'ignore'] },
    ).trim();
    const valid = raw.length > 16 && !isJwtExpired(raw) ? raw : null;
    cachedDesktopToken = { value: valid, expiresAt: now + CACHE_TTL_MS };
    return valid;
  } catch {
    cachedDesktopToken = { value: null, expiresAt: now + CACHE_TTL_MS };
    return null;
  }
}

export function resolveCursorChildEnv(
  sourceEnv?: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const env: Record<string, string> = {};
  const apiKey = readUserShellEnvVar('CURSOR_API_KEY', sourceEnv);
  if (apiKey) {
    env.CURSOR_API_KEY = apiKey;
    return env;
  }
  const authToken = readUserShellEnvVar('CURSOR_AUTH_TOKEN', sourceEnv);
  if (authToken) {
    env.CURSOR_AUTH_TOKEN = authToken;
    return env;
  }
  const desktopToken = readCursorDesktopAccessToken(sourceEnv);
  if (desktopToken) {
    env.CURSOR_AUTH_TOKEN = desktopToken;
  }
  return env;
}
