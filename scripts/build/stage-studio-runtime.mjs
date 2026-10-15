import { constants } from 'node:fs';
import { lstat, mkdir, open, writeFile } from 'node:fs/promises';
import path from 'node:path';

const MAX_ASSET_BYTES = 64 * 1024 * 1024;
export const STUDIO_RUNTIME_FILES = Object.freeze([
  'host.mjs', 'realm.js', 'package.json',
  'fonts/Inter-Regular.ttf', 'fonts/Inter-Medium.ttf',
  'fonts/Inter-SemiBold.ttf', 'fonts/Inter-Bold.ttf',
  'fonts/Inter-ExtraBold.ttf', 'fonts/NotoNaskhArabic-Regular.ttf',
  'node_modules/canvaskit-wasm/package.json',
  'node_modules/canvaskit-wasm/LICENSE',
  'node_modules/canvaskit-wasm/bin/canvaskit.js',
  'node_modules/canvaskit-wasm/bin/canvaskit.wasm',
  'node_modules/canvaskit-wasm/bin/full/canvaskit.js',
  'node_modules/canvaskit-wasm/bin/full/canvaskit.wasm',
]);

export function studioRuntimeBuildPlan(root, outputDirectory) {
  const studio = path.join(root, 'packages', 'studio');
  if (outputDirectory !== undefined && !path.isAbsolute(outputDirectory)) {
    throw new Error('Studio output directory must be absolute.');
  }
  return {
    command: 'npm',
    args: ['--prefix', studio, 'run', 'bundle:host',
      ...(outputDirectory === undefined ? [] : ['--', '--out-dir', outputDirectory])],
    source: outputDirectory ?? path.join(studio, 'dist'),
  };
}

async function checkedFile(root, relative) {
  let current = root;
  const parents = [];
  const parts = relative.split('/');
  for (const part of [null, ...parts]) {
    if (part !== null) current = path.join(current, part);
    const metadata = await lstat(current, { bigint: true });
    const last = part === parts.at(-1) && current === path.join(root, relative);
    if (metadata.isSymbolicLink() || !(last ? metadata.isFile() : metadata.isDirectory())) {
      throw new Error('Studio resources must be regular files in ordinary directories.');
    }
    if (!last) parents.push({ pathname: current, metadata });
    else return { pathname: current, metadata, parents };
  }
}

function sameFile(left, right) {
  return left.dev === right.dev && left.ino === right.ino
    && left.size === right.size && left.mtimeNs === right.mtimeNs
    && left.ctimeNs === right.ctimeNs;
}

async function copyAsset(root, relative, destination) {
  const source = await checkedFile(root, relative);
  if (source.metadata.size > BigInt(MAX_ASSET_BYTES)) throw new Error('Studio resource exceeds its size limit.');
  const handle = await open(source.pathname, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    if (!sameFile(source.metadata, await handle.stat({ bigint: true }))) {
      throw new Error('Studio resource changed before staging.');
    }
    // Read one byte past the bound so concurrent growth never creates an unbounded allocation.
    const bytes = Buffer.alloc(Number(source.metadata.size) + 1);
    let length = 0;
    while (length < bytes.length) {
      const read = await handle.read(bytes, length, bytes.length - length, length);
      if (!read.bytesRead) break;
      length += read.bytesRead;
    }
    if (BigInt(length) !== source.metadata.size
      || !sameFile(source.metadata, await handle.stat({ bigint: true }))
      || !sameFile(source.metadata, await lstat(source.pathname, { bigint: true }))) {
      throw new Error('Studio resource changed during staging.');
    }
    for (const parent of source.parents) {
      const current = await lstat(parent.pathname, { bigint: true });
      if (!current.isDirectory() || current.isSymbolicLink()
        || current.dev !== parent.metadata.dev || current.ino !== parent.metadata.ino) {
        throw new Error('Studio resource directory changed during staging.');
      }
    }
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, bytes.subarray(0, length), { flag: 'wx', mode: 0o644 });
  } finally { await handle.close(); }
}

/** The caller owns runtimeRoot and removes its temporary tree if staging fails. */
export async function stageStudioRuntime(root, runtimeRoot, sourceDirectory) {
  const source = sourceDirectory ?? studioRuntimeBuildPlan(root).source;
  if (!path.isAbsolute(source)) throw new Error('Studio source directory must be absolute.');
  const destination = path.join(runtimeRoot, 'studio');
  await mkdir(destination);
  for (const file of STUDIO_RUNTIME_FILES) await copyAsset(source, file, path.join(destination, file));
  return destination;
}
