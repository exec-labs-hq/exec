/**
 * Filesystem tools: read_file, write_file, edit_file, list_dir.
 * Paths resolve against the session cwd; escape-the-root denial is enforced
 * separately by WorkdirScopeHook (PreToolUse), keeping these handlers simple.
 */

import { readFile, writeFile, mkdir, readdir, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { Session, ToolResult } from '../kernel/types.js';
import { oneLine, type ToolSpec } from './Tool.js';

function abs(ctx: Session, p: string): string {
  return resolve(ctx.cwd, p);
}

const read_file: ToolSpec = {
  name: 'read_file',
  description: 'Read a UTF-8 text file relative to the project root.',
  risk: 'safe',
  schema: {
    type: 'object',
    properties: { path: { type: 'string', description: 'file path' } },
    required: ['path'],
  },
  async handler(args: { path: string }, ctx): Promise<ToolResult> {
    const text = await readFile(abs(ctx, args.path), 'utf-8');
    const lines = text.split('\n').length;
    return { ok: true, summary: `${args.path} (${lines} lines)`, raw: text };
  },
};

const write_file: ToolSpec = {
  name: 'write_file',
  description: 'Create or overwrite a text file. Creates parent dirs as needed.',
  risk: 'reversible',
  schema: {
    type: 'object',
    properties: {
      path: { type: 'string' },
      content: { type: 'string' },
    },
    required: ['path', 'content'],
  },
  async handler(args: { path: string; content: string }, ctx): Promise<ToolResult> {
    const target = abs(ctx, args.path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, args.content, 'utf-8');
    return { ok: true, summary: `wrote ${args.path} (${args.content.length} bytes)` };
  },
};

const edit_file: ToolSpec = {
  name: 'edit_file',
  description:
    'Replace the first occurrence of `old` with `new` in a file. `old` must match exactly and be unique enough to be unambiguous.',
  risk: 'reversible',
  schema: {
    type: 'object',
    properties: {
      path: { type: 'string' },
      old: { type: 'string', description: 'exact text to replace' },
      new: { type: 'string', description: 'replacement text' },
    },
    required: ['path', 'old', 'new'],
  },
  async handler(args: { path: string; old: string; new: string }, ctx): Promise<ToolResult> {
    const target = abs(ctx, args.path);
    const text = await readFile(target, 'utf-8');
    const idx = text.indexOf(args.old);
    if (idx === -1) return { ok: false, summary: `no match for \`old\` in ${args.path}` };
    if (text.indexOf(args.old, idx + 1) !== -1)
      return { ok: false, summary: `\`old\` is not unique in ${args.path}` };
    const next = text.slice(0, idx) + args.new + text.slice(idx + args.old.length);
    await writeFile(target, next, 'utf-8');
    return { ok: true, summary: `edited ${args.path}` };
  },
};

const list_dir: ToolSpec = {
  name: 'list_dir',
  description: 'List entries of a directory relative to the project root.',
  risk: 'safe',
  schema: {
    type: 'object',
    properties: { path: { type: 'string', description: 'directory (default ".")' } },
  },
  async handler(args: { path?: string }, ctx): Promise<ToolResult> {
    const dir = abs(ctx, args.path ?? '.');
    const names = await readdir(dir);
    const rows: string[] = [];
    for (const name of names.slice(0, 200)) {
      const s = await stat(join(dir, name)).catch(() => null);
      rows.push(s?.isDirectory() ? `${name}/` : name);
    }
    return { ok: true, summary: oneLine(rows.join('  ')), raw: rows };
  },
};

export const fsTools: ToolSpec[] = [read_file, write_file, edit_file, list_dir];
