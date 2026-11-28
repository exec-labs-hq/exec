import { readdir, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import { type ProjectDoc } from '@exec-studio/sync';
import { atomicWrite, hasConflict, hashBytes, MANIFEST_FILE, MAX_LOG_BYTES, MAX_MANIFEST_BYTES, readText, safePath } from './files';
import { parseManifest } from './schema';
import { serializeProject } from './serialize';
import { hasTimeline, readTimeline } from './timeline';
import { validate } from 'exec-video/model';

export interface ProjectWrite {
  changedPaths: string[];
  fileHashes: Record<string, string>;
  titleChanged: boolean;
}

export async function writeProject(dir: string, project: ProjectDoc,
  options?: { overwriteConflictPages?: readonly string[]; beforeWrite?: (file: string) => Promise<void>; maxTextBytes?: number }): Promise<ProjectWrite> {
  if (hasTimeline(project.doc) && validate(readTimeline(project.doc)).length > 0) {
    throw new Error('Invalid project timeline');
  }
  // The first write creates the directory before reading a previous manifest.
  await safePath(dir, MANIFEST_FILE, true);
  const previous = await readText(dir, MANIFEST_FILE, MAX_MANIFEST_BYTES, true);
  const old = previous !== undefined ? parseManifest(previous) : undefined;
  const conflicts = new Set<string>();
  const fileHashes: Record<string, string> = {};
  for (const page of old?.pages ?? []) {
    const text = await readText(dir, page.file, MAX_LOG_BYTES, true);
    if (text !== undefined && hasConflict(text) && !options?.overwriteConflictPages?.includes(page.id)) {
      conflicts.add(page.id); fileHashes[page.file] = hashBytes(text);
      if (!project.pages.toArray().includes(page.id)) throw new Error('Resolve a page conflict before deleting the page');
    }
  }
  const directory = await safePath(dir, 'pages/.entries').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  const existing = directory ? await readdir(dirname(directory)) : [];
  const files = serializeProject(project, old, conflicts, new Set(existing.map((file) => `pages/${file}`)));
  const changedPaths: string[] = [];
  // The manifest is last: no reader sees it before its replacement pages exist.
  let totalTextBytes = 0;
  for (const [file, text] of files) {
    const limit = file === MANIFEST_FILE ? MAX_MANIFEST_BYTES : MAX_LOG_BYTES;
    const bytes = Buffer.byteLength(text);
    totalTextBytes += bytes;
    if (bytes > limit || totalTextBytes > (options?.maxTextBytes ?? Infinity)) throw new Error('Project file exceeds its size limit');
    if (file.startsWith('pages/') && text.split('\n').some((line) => Buffer.byteLength(line) > 1024 * 1024)) {
      throw new Error('Project node exceeds its size limit');
    }
  }
  for (const [file, text] of files) {
    if (options?.beforeWrite) await options.beforeWrite(file);
    if (await atomicWrite(dir, file, text)) changedPaths.push(file);
    fileHashes[file] = hashBytes(text);
  }
  const next = parseManifest(files.get(MANIFEST_FILE)!);
  const retained = new Set(next.pages.map((page) => page.file));
  for (const page of old?.pages ?? []) {
    if (retained.has(page.file)) continue;
    const target = await safePath(dir, page.file);
    await unlink(target).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
    changedPaths.push(page.file);
  }
  return { changedPaths, fileHashes, titleChanged: old?.title !== next.title };
}
