import { createHash, randomUUID } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { link, lstat, mkdir, open, rename, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';

/** The content folder's index of pages, media and settings. Not `project.json`, which other tools also use. */
export const MANIFEST_FILE = 'canvas.json';
export const PAGE_FILE = /^pages\/\d{3,6}-[a-z0-9]+(?:-[a-z0-9]+)*\.jsonl$/;
export const MAX_MANIFEST_BYTES = 8 * 1024 * 1024;
export const MAX_LOG_BYTES = 32 * 1024 * 1024;

export function hashBytes(bytes: string | Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export async function safePath(root: string, file: string, createParents = false): Promise<string> {
  if (!isAbsolute(root) || isAbsolute(file) || file.split(/[\\/]/).some((part) => !part || part === '..' || part === '.')) {
    throw new Error('Invalid project path');
  }
  const target = join(root, file);
  if (relative(root, target).split(sep).includes('..')) throw new Error('Project path escapes its directory');
  const parts = root.split(sep).filter(Boolean);
  let current: string = sep;
  for (const part of [...parts, ...file.split('/').slice(0, -1)]) {
    current = join(current, part);
    if (createParents) await mkdir(current, { recursive: false }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
    });
    const stat = await lstat(current);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('Project directories must not be symbolic links');
  }
  const stat = await lstat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  if (stat && (stat.isSymbolicLink() || !stat.isFile())) throw new Error('Project files must be ordinary files');
  return target;
}

export async function statFile(root: string, file: string, optional = false): Promise<{ size: number } | undefined> {
  const target = await safePath(root, file);
  let handle;
  try {
    const expected = await lstat(target);
    handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await handle.stat();
    if (stat.dev !== expected.dev || stat.ino !== expected.ino) throw new Error('Project file changed while opening');
    if (!stat.isFile()) throw new Error('Project files must be ordinary files');
    await assertOpenedPath(root, file, stat);
    return { size: stat.size };
  } catch (error) {
    if (optional && !handle && (error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  } finally { await handle?.close(); }
}

export async function readBytes(root: string, file: string, limit: number, optional = false): Promise<Uint8Array | undefined> {
  const target = await safePath(root, file);
  let handle;
  try {
    const expected = await lstat(target);
    handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await handle.stat();
    if (stat.dev !== expected.dev || stat.ino !== expected.ino) throw new Error('Project file changed while opening');
    if (!stat.isFile() || stat.size > limit) throw new Error('Project file exceeds its size limit');
    await assertOpenedPath(root, file, stat);
    const chunks: Buffer[] = [];
    let length = 0;
    while (length <= limit) {
      const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, limit + 1 - length));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
      if (bytesRead === 0) break;
      chunks.push(chunk.subarray(0, bytesRead));
      length += bytesRead;
    }
    if (length > limit) throw new Error('Project file exceeds its size limit');
    await assertOpenedPath(root, file, stat);
    return Buffer.concat(chunks, length);
  } catch (error) {
    if (optional && !handle && (error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  } finally { await handle?.close(); }
}

async function assertOpenedPath(root: string, file: string, opened: Stats): Promise<void> {
  const current = await lstat(await safePath(root, file));
  if (current.dev !== opened.dev || current.ino !== opened.ino) throw new Error('Project file changed while reading');
}

export async function readText(root: string, file: string, limit: number, optional = false): Promise<string | undefined> {
  const bytes = await readBytes(root, file, limit, optional);
  return bytes === undefined ? undefined : new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

export async function atomicWrite(root: string, file: string, text: string): Promise<boolean> {
  const target = await safePath(root, file, true);
  const existing = await lstat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  const bytes = Buffer.from(text, 'utf8');
  // A corrupt old file must remain replaceable; only read bytes that could be identical.
  if (existing?.size === bytes.length) {
    const prior = await readBytes(root, file, MAX_LOG_BYTES, true);
    if (prior !== undefined && bytes.equals(prior)) return false;
  }
  await commitThroughTemp(root, file, bytes, existing?.mode, (temp) => rename(temp, target));
  return true;
}

/**
 * Creates `file` with `text` unless it already exists, and never replaces it. Readers see the whole file
 * or none of it. Returns whether this call created it.
 */
export async function writeOnce(root: string, file: string, content: string | Uint8Array): Promise<boolean> {
  const target = await safePath(root, file, true);
  let created = true;
  const bytes = typeof content === 'string' ? Buffer.from(content, 'utf8') : Buffer.from(content);
  await commitThroughTemp(root, file, bytes, undefined, (temp) =>
    link(temp, target).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
      created = false;
    }));
  return created;
}

/**
 * Writes and syncs a temporary sibling of `file`, then lets `commit` publish it in one step. `mode` keeps
 * a replaced file's permissions; a new file gets the default.
 */
async function commitThroughTemp(root: string, file: string, bytes: Buffer, mode: number | undefined,
  commit: (temp: string) => Promise<void>): Promise<void> {
  const target = await safePath(root, file, true);
  const temp = join(dirname(target), `.studio-${randomUUID()}.tmp`);
  const handle = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    (mode ?? 0o644) & 0o777);
  try {
    if (mode !== undefined) await handle.chmod(mode & 0o777);
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close();
    await safePath(root, file);
    await commit(temp);
    try {
      const directory = await open(dirname(target), constants.O_RDONLY);
      try { await directory.sync(); } finally { await directory.close(); }
    } catch {
      // The file is committed; unsupported directory fsync is non-fatal (F4).
      console.warn('Studio project directory synchronization failed');
    }
  } finally {
    await handle.close();
    await unlink(temp).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
  }
}

/** Removes `file` when present. Its folders are checked like any other project path. */
export async function removeFile(root: string, file: string): Promise<void> {
  const target = await safePath(root, file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  if (target) await unlink(target).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
}

export function hasConflict(text: string): boolean {
  return /^(?:<<<<<<< |=======\s*$|>>>>>>> |\|\|\|\|\|\|\| )/m.test(text);
}
