import { execFile as execFileCallback } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFile = promisify(execFileCallback);

export async function defaultManifestRun(command, args, options = {}) {
  return execFile(command, args, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    timeout: options.timeout ?? 60_000,
    maxBuffer: options.maxBuffer ?? 4 * 1024 * 1024,
  });
}

export async function hashFile(pathname) {
  const metadata = await lstat(pathname);
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    throw new Error(`Expected regular file for hashing: ${pathname}`);
  }
  const sha256 = createHash('sha256');
  for await (const chunk of createReadStream(pathname)) sha256.update(chunk);
  const allocatedBytes = typeof metadata.blocks === 'number' && metadata.blocks > 0
    ? metadata.blocks * 512
    : metadata.size;
  return {
    sha256: sha256.digest('hex'),
    byteLength: metadata.size,
    allocatedBytes,
  };
}

export async function hashDirectoryTree(rootDirectory) {
  const rootMeta = await lstat(rootDirectory);
  if (!rootMeta.isDirectory() || rootMeta.isSymbolicLink()) {
    throw new Error(`Expected ordinary directory for tree hash: ${rootDirectory}`);
  }
  const entries = [];
  let logicalBytes = 0;
  let allocatedBytes = 0;

  async function walk(currentDir, relativePrefix) {
    const names = (await readdir(currentDir)).sort();
    for (const name of names) {
      const fullPath = path.join(currentDir, name);
      const relativePath = relativePrefix ? `${relativePrefix}/${name}` : name;
      const meta = await lstat(fullPath);
      if (meta.isSymbolicLink()) {
        throw new Error(`Refusing symlink inside packaged tree: ${fullPath}`);
      }
      if (meta.isDirectory()) {
        await walk(fullPath, relativePath);
      } else if (meta.isFile()) {
        const digest = await hashFile(fullPath);
        logicalBytes += digest.byteLength;
        allocatedBytes += digest.allocatedBytes;
        entries.push({
          path: relativePath,
          sha256: digest.sha256,
          byteLength: digest.byteLength,
        });
      }
    }
  }

  await walk(rootDirectory, '');
  const treeHash = createHash('sha256');
  for (const entry of entries) {
    treeHash.update(`${entry.path}\0${entry.sha256}\0${entry.byteLength}\n`);
  }
  return {
    fileCount: entries.length,
    logicalBytes,
    allocatedBytes,
    treeSha256: treeHash.digest('hex'),
    entries,
  };
}

export async function collectDirtyInputDigest(repoRoot, run = defaultManifestRun) {
  const { stdout } = await run('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all'], {
    cwd: repoRoot,
    timeout: 15_000,
  });
  if (!stdout) return 'clean';
  const hash = createHash('sha256');
  const tokens = stdout.split('\0').filter(Boolean);
  for (let index = 0; index < tokens.length; index += 1) {
    const entry = tokens[index];
    const status = entry.slice(0, 2);
    const relPath = entry.slice(3);
    hash.update(`${status}:${relPath}\n`);
    if (status.startsWith('R') || status.startsWith('C')) index += 1;
    const candidate = path.join(repoRoot, relPath);
    const meta = await lstat(candidate).catch(() => null);
    if (meta && meta.isFile() && !meta.isSymbolicLink()) {
      hash.update(await readFile(candidate));
    }
  }
  return hash.digest('hex');
}
