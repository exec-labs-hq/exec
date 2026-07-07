/**
 * search tool: glob filenames and grep file contents under the project root.
 * Pure Node (no fast-glob dep): a bounded recursive walk that skips heavy dirs.
 */

import { readdir, readFile, stat } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import type { Session, ToolResult } from '../kernel/types.js';
import { oneLine, type ToolSpec } from './Tool.js';

const SKIP = new Set(['node_modules', '.git', 'dist', '.next', 'coverage']);
const MAX_FILES = 5000;
const MAX_HITS = 200;

async function walk(root: string): Promise<string[]> {
  const out: string[] = [];
  async function rec(dir: string): Promise<void> {
    if (out.length >= MAX_FILES) return;
    let entries: string[];
    try {
      entries = await readdir(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      if (SKIP.has(name) || name.startsWith('.git')) continue;
      const full = join(dir, name);
      const s = await stat(full).catch(() => null);
      if (!s) continue;
      if (s.isDirectory()) await rec(full);
      else out.push(full);
      if (out.length >= MAX_FILES) return;
    }
  }
  await rec(root);
  return out;
}

/** Translate a simple glob (`*`, `?`) on the basename/path into a RegExp. */
function globToRe(glob: string): RegExp {
  const esc = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(esc + '$');
}

const search: ToolSpec = {
  name: 'search',
  description:
    'Find files by glob and/or search file contents by regex, under the project root. Provide `glob`, `pattern`, or both.',
  risk: 'safe',
  schema: {
    type: 'object',
    properties: {
      glob: { type: 'string', description: 'filename glob, e.g. "**/*.ts" or "*.json"' },
      pattern: { type: 'string', description: 'regex to grep within matching files' },
    },
  },
  async handler(args: { glob?: string; pattern?: string }, ctx: Session): Promise<ToolResult> {
    const root = resolve(ctx.cwd);
    const all = await walk(root);
    const globRe = args.glob ? globToRe(args.glob.replace(/\*\*/g, '*')) : null;
    let files = all.map((f) => relative(root, f));
    if (globRe)
      files = files.filter((f) => globRe.test(f) || globRe.test(f.split('/').pop() ?? ''));

    if (!args.pattern) {
      return {
        ok: true,
        summary: oneLine(`${files.length} files`),
        raw: files.slice(0, MAX_HITS),
      };
    }

    const re = new RegExp(args.pattern);
    const hits: string[] = [];
    for (const rel of files) {
      let text: string;
      try {
        text = await readFile(join(root, rel), 'utf-8');
      } catch {
        continue;
      }
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (re.test(lines[i])) {
          hits.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 160)}`);
          if (hits.length >= MAX_HITS) break;
        }
      }
      if (hits.length >= MAX_HITS) break;
    }
    return { ok: true, summary: oneLine(`${hits.length} matches`), raw: hits };
  },
};

export const searchTools: ToolSpec[] = [search];
