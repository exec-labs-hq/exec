/**
 * Secret store (impl guide §11). Secrets live in the OS keychain via `keytar`
 * when available; otherwise a 0600 fallback file at ~/.vox/credentials. Never
 * logged, traced, or sent anywhere but the provider API.
 *
 * keytar is an optional native dependency — lazily required so a missing build
 * degrades to the file fallback rather than crashing.
 */

import { readFileSync, writeFileSync, mkdirSync, chmodSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const SERVICE = 'vox';
const DIR = join(homedir(), '.vox');
const FILE = join(DIR, 'credentials');

function keytar(): any {
  try {
    return require('keytar');
  } catch {
    return null;
  }
}

function readFile(): Record<string, string> {
  try {
    return JSON.parse(readFileSync(FILE, 'utf-8')) as Record<string, string>;
  } catch {
    return {};
  }
}

function writeFile(map: Record<string, string>): void {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(FILE, JSON.stringify(map), { mode: 0o600 });
  try {
    chmodSync(FILE, 0o600);
  } catch {
    /* best-effort on platforms without chmod */
  }
}

export async function getSecret(account: string): Promise<string | null> {
  const kt = keytar();
  if (kt) {
    try {
      const v = await kt.getPassword(SERVICE, account);
      if (v) return v;
    } catch {
      /* fall through to file */
    }
  }
  return readFile()[account] ?? null;
}

export async function setSecret(account: string, secret: string): Promise<void> {
  const kt = keytar();
  if (kt) {
    try {
      await kt.setPassword(SERVICE, account, secret);
      return;
    } catch {
      /* fall through to file */
    }
  }
  const map = readFile();
  map[account] = secret;
  writeFile(map);
}

export async function deleteSecret(account: string): Promise<void> {
  const kt = keytar();
  if (kt) {
    try {
      await kt.deletePassword(SERVICE, account);
    } catch {
      /* ignore */
    }
  }
  const map = readFile();
  if (account in map) {
    delete map[account];
    writeFile(map);
  }
}

export function hasFallbackFile(): boolean {
  return existsSync(FILE);
}

/** Account names used by Vox. */
export const SECRET = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  elevenlabs: 'ELEVENLABS_API_KEY',
  deepgram: 'DEEPGRAM_API_KEY',
} as const;
