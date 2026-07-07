/**
 * Minimal .env loader (no dependency).
 *
 * Loads KEY=VALUE lines from a .env file into process.env without overwriting
 * already-set vars. Keeps the core dependency-free; dotenv not required.
 */

import { readFileSync, existsSync } from 'node:fs';

export function loadDotenv(path = '.env', { override = false } = {}): Record<string, string> {
  const loaded: Record<string, string> = {};
  if (!existsSync(path)) return loaded;
  for (const raw of readFileSync(path, 'utf-8').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || !line.includes('=')) continue;
    const idx = line.indexOf('=');
    const key = line.slice(0, idx).trim();
    let val = line.slice(idx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (override || !(key in process.env)) process.env[key] = val;
    loaded[key] = val;
  }
  return loaded;
}
