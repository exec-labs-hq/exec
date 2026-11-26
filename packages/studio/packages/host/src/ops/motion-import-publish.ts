import type { BigIntStats } from 'node:fs';
import { link, lstat, mkdir, opendir, rmdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { uniqueSlug } from '@exec-studio/project';
import { MANIFEST_FILE } from '@exec-studio/project/files';

type Entry = { path: string; stat: BigIntStats; directory: boolean };
const stat = (path: string) => lstat(path, { bigint: true });

function sameEntry(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino;
}

async function verify(entry: Entry) {
  if (!sameEntry(entry.stat, await stat(entry.path))) throw new Error('The project folder changed during import.');
}

async function linkFile(source: string, to: Entry, name: string, owned: Entry[]) {
  const original = await stat(source);
  if (!original.isFile()) throw new Error('The staged project contains an unsupported file.');
  await verify(to);
  const path = join(to.path, name);
  await link(source, path);
  const entry = { path, stat: original, directory: false };
  owned.push(entry);
  await verify(entry);
  await verify(to);
}

async function linkContents(from: string, to: Entry, owned: Entry[], isRoot: boolean) {
  for await (const item of await opendir(from)) {
    if (isRoot && item.name === MANIFEST_FILE) continue;
    const source = join(from, item.name);
    if (item.isDirectory()) {
      await verify(to);
      const path = join(to.path, item.name);
      await mkdir(path);
      const child = { path, stat: await stat(path), directory: true };
      owned.push(child);
      await linkContents(source, child, owned, false);
    } else {
      await linkFile(source, to, item.name, owned);
    }
  }
}

/** Claim the slug exclusively and publish the finished manifest after its files are linked. */
export async function publishImportedProject(from: string, editor: string, title: string): Promise<string> {
  const taken = new Set<string>();
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const slug = uniqueSlug(title, taken);
    const path = join(editor, slug);
    try {
      await mkdir(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      taken.add(slug);
      continue;
    }
    const root = { path, stat: await stat(path), directory: true };
    const owned = [root];
    try {
      await linkContents(from, root, owned, true);
      await linkFile(join(from, MANIFEST_FILE), root, MANIFEST_FILE, owned);
      return path;
    } catch (error) {
      for (const entry of owned.reverse()) {
        try {
          await verify(root);
          await verify(entry);
          await (entry.directory ? rmdir(entry.path) : unlink(entry.path));
        } catch { /* A replaced or externally populated entry belongs to somebody else. */ }
      }
      throw error;
    }
  }
  throw new Error('Could not choose a free project folder name.');
}
