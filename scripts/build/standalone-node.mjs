import { execFile } from 'node:child_process';
import { access, constants, realpath } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const minNodeMajor = 22;

async function verifyNode(candidate, architecture) {
  const executable = await realpath(candidate);
  await access(executable, constants.X_OK);
  const machArch = architecture === 'x64' ? 'x86_64' : architecture;
  const { stdout } = await run('/usr/bin/otool', ['-arch', machArch, '-L', executable], { timeout: 5000 });
  const libraries = stdout.split('\n')
    .filter((line) => /^\s+\S/.test(line))
    .map((line) => line.trim().split(' (compatibility version ')[0]);
  if (libraries.length === 0 || libraries.some((name) => !name.startsWith('/usr/lib/') && !name.startsWith('/System/Library/'))) {
    throw new Error('Node has dependencies outside the macOS system libraries.');
  }
  if (architecture === process.arch) {
    const { stdout: version } = await run(executable, ['--version'], { timeout: 5000 });
    if (Number(version.match(/^v(\d+)\./)?.[1] ?? 0) < minNodeMajor) {
      throw new Error(`Node must be version ${minNodeMajor} or newer.`);
    }
  }
  return executable;
}

/** A portable app cannot depend on dynamic libraries from the build machine. */
export async function selectStandaloneNode({
  explicitPath, architecture = process.arch, searchPath = process.env.PATH ?? '',
} = {}) {
  if (explicitPath) return verifyNode(explicitPath, architecture);
  const candidates = new Set([
    process.execPath,
    ...searchPath.split(path.delimiter).filter(path.isAbsolute).map((dir) => path.join(dir, 'node')),
  ]);
  for (const candidate of candidates) {
    try {
      return await verifyNode(candidate, architecture);
    } catch {
      // A workshop may have both a linked Homebrew Node and a standalone binary.
    }
  }
  throw new Error(`Install a standalone ${architecture} Node ${minNodeMajor}+ or provide its absolute path with --runtime.`);
}
