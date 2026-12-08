import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, constants, lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import {
  downloadVerifiedArchive,
  extractTarGzEntry,
  MAX_NODE_ARCHIVE_BYTES,
  PINNED_NODE_VERSION,
  sha256File,
} from './node-archive.mjs';

const defaultRun = promisify(execFile);
const MIN_NODE_MAJOR = 22;
const LOCK_RETRY_MS = 100;
const LOCK_TIMEOUT_MS = 120_000;
const STALE_LOCK_MS = 30_000;
const RM_OPTS = { recursive: true, force: true, maxRetries: 3, retryDelay: 100 };

export const DARWIN_NODE_TARGETS = Object.freeze({
  arm64: Object.freeze({
    machArch: 'arm64',
    nodeArch: 'arm64',
    tarSha256: 'e7131995759b61a0170b646010d2ad35a5d37b4cb0d471f3e8317eac6f742f3d',
  }),
  x64: Object.freeze({
    machArch: 'x86_64',
    nodeArch: 'x64',
    tarSha256: 'c53383238206b9ae4db23c5d8a63645e2e753bec8ab51a49cc81939aa64e9422',
    binarySha256: '25cc84c694014b6c97991915ce3916c331344d7f8f15f73544ae59c05b0778db',
  }),
});

export function resolveDarwinNodeTarget(architecture = process.arch) {
  const normalized = architecture === 'x86_64' ? 'x64' : architecture;
  const spec = DARWIN_NODE_TARGETS[normalized];
  if (!spec) {
    throw new Error(`Unsupported macOS Node architecture: ${String(architecture)}`);
  }
  return spec;
}

export function defaultDarwinNodeCacheDir({
  environment = process.env,
  homeDir = os.homedir(),
  platform = process.platform,
} = {}) {
  const explicit = environment?.EXEC_NODE_CACHE_DIR?.trim();
  if (explicit) {
    if (!path.isAbsolute(explicit)) {
      throw new Error('EXEC_NODE_CACHE_DIR must be an absolute path.');
    }
    return explicit;
  }
  if (platform === 'darwin' && homeDir) {
    return path.join(homeDir, 'Library', 'Caches', 'com.exec.build', 'node');
  }
  const xdg = environment?.XDG_CACHE_HOME?.trim();
  if (xdg && path.isAbsolute(xdg)) {
    return path.join(xdg, 'exec-build', 'node');
  }
  return path.join(homeDir || os.tmpdir(), '.cache', 'exec-build', 'node');
}

async function verifyNode(candidate, spec, { hostArch = process.arch, runCommand = defaultRun } = {}) {
  const metadata = await lstat(candidate);
  if (metadata.isDirectory()) {
    throw new Error(`Expected a regular executable at ${candidate}`);
  }
  const executable = await realpath(candidate);
  const targetMeta = await lstat(executable);
  if (!targetMeta.isFile() || targetMeta.isSymbolicLink()) {
    throw new Error(`Expected a regular executable at ${executable}`);
  }
  await access(executable, constants.X_OK);
  const { stdout } = await runCommand('/usr/bin/otool', ['-arch', spec.machArch, '-L', executable], { timeout: 5000 });
  const libraries = stdout.split('\n')
    .filter((line) => /^\s+\S/.test(line))
    .map((line) => line.trim().split(' (compatibility version ')[0]);
  if (libraries.length === 0 || libraries.some((name) => !name.startsWith('/usr/lib/') && !name.startsWith('/System/Library/'))) {
    throw new Error('Node has dependencies outside the macOS system libraries.');
  }
  const normalizedHostArch = hostArch === 'x86_64' ? 'x64' : hostArch;
  if (spec.nodeArch === normalizedHostArch) {
    const { stdout: version } = await runCommand(executable, ['--version'], { timeout: 5000 });
    if (Number(version.match(/^v(\d+)\./)?.[1] ?? 0) < MIN_NODE_MAJOR) {
      throw new Error(`Node must be version ${MIN_NODE_MAJOR} or newer.`);
    }
  }
  return executable;
}

function processIsAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

async function withCacheLock(lockDir, fn) {
  await mkdir(path.dirname(lockDir), { recursive: true });
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      await mkdir(lockDir);
      await writeFile(path.join(lockDir, 'owner'), `${process.pid}\n`, { mode: 0o600 });
      break;
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      const ownerRaw = await readFile(path.join(lockDir, 'owner'), 'utf8').catch(() => '');
      const ownerPid = Number.parseInt(ownerRaw.trim(), 10);
      if (Number.isInteger(ownerPid) && !processIsAlive(ownerPid)) {
        await rm(lockDir, RM_OPTS);
        continue;
      }
      if (!Number.isInteger(ownerPid)) {
        const stat = await lstat(lockDir).catch(() => null);
        if (stat && Date.now() - stat.mtimeMs > STALE_LOCK_MS) {
          await rm(lockDir, RM_OPTS);
          continue;
        }
      }
      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for standalone Node cache lock at ${lockDir}`);
      }
      await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS));
    }
  }
  try {
    return await fn();
  } finally {
    await rm(lockDir, RM_OPTS);
  }
}

async function stageCachedDarwinNode(spec, cacheDir, {
  expectedSha256,
  baseUrl = 'https://nodejs.org/dist',
  fetchImpl = fetch,
  maxArchiveBytes = MAX_NODE_ARCHIVE_BYTES,
  hostArch = process.arch,
  runCommand = defaultRun,
} = {}) {
  const prefix = `node-v${PINNED_NODE_VERSION}-darwin-${spec.nodeArch}`;
  const wantedTarSha = expectedSha256 ?? spec.tarSha256;
  const tarGz = path.join(cacheDir, `${prefix}.tar.gz`);
  const binary = path.join(cacheDir, `${prefix}-node`);
  const digestFile = `${binary}.sha256`;

  const readVerified = async () => {
    try {
      const stamp = (await readFile(digestFile, 'utf8')).trim();
      const [recordedTarSha, recordedBinSha] = stamp.split(':');
      if (recordedTarSha !== wantedTarSha || !recordedBinSha) return null;
      const { sha256 } = await sha256File(binary);
      if (sha256 !== recordedBinSha) return null;
      return await verifyNode(binary, spec, { hostArch, runCommand });
    } catch {
      return null;
    }
  };

  const warm = await readVerified();
  if (warm) return warm;

  return withCacheLock(path.join(cacheDir, `.${prefix}.lock`), async () => {
    const lockedWarm = await readVerified();
    if (lockedWarm) return lockedWarm;

    const existingTarSha = await sha256File(tarGz).then((d) => d.sha256, (e) => {
      if (e?.code === 'ENOENT') return null;
      throw e;
    });
    if (existingTarSha !== wantedTarSha) {
      const url = `${baseUrl.replace(/\/+$/u, '')}/v${PINNED_NODE_VERSION}/${prefix}.tar.gz`;
      await downloadVerifiedArchive(url, tarGz, wantedTarSha, {
        fetchImpl,
        maxBytes: maxArchiveBytes,
        label: prefix,
      });
    }

    const tmpBin = `${binary}.${process.pid}.${randomUUID()}.tmp`;
    const tmpDigest = `${digestFile}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await extractTarGzEntry(tarGz, `${prefix}/bin/node`, tmpBin);
      await verifyNode(tmpBin, spec, { hostArch, runCommand });
      const { sha256: binSha } = await sha256File(tmpBin);
      await writeFile(tmpDigest, `${wantedTarSha}:${binSha}\n`, { mode: 0o644 });
      await rename(tmpBin, binary);
      await rename(tmpDigest, digestFile);
      return await realpath(binary);
    } catch (err) {
      await rm(tmpBin, RM_OPTS);
      await rm(tmpDigest, RM_OPTS);
      throw err;
    }
  });
}

/** A portable app cannot depend on dynamic libraries from the build machine. */
export async function selectStandaloneNode({
  explicitPath,
  architecture = process.arch,
  environment = process.env,
  execPath = process.execPath,
  searchPath = environment?.PATH ?? process.env.PATH ?? '',
  cacheDir,
  allowDownload = true,
  expectedSha256,
  baseUrl,
  fetchImpl,
  maxArchiveBytes,
  hostArch = process.arch,
  runCommand = defaultRun,
  hermetic = false,
  hashRunningNode = sha256File,
} = {}) {
  const spec = resolveDarwinNodeTarget(architecture);
  if (explicitPath !== undefined && explicitPath !== null) {
    if (!path.isAbsolute(explicitPath)) {
      throw new Error('--runtime requires an absolute path.');
    }
    return verifyNode(explicitPath, spec, { hostArch, runCommand });
  }

  const envRuntime = environment?.EXEC_STANDALONE_NODE?.trim();
  if (envRuntime) {
    if (!path.isAbsolute(envRuntime)) {
      throw new Error('EXEC_STANDALONE_NODE must be an absolute path.');
    }
    return verifyNode(envRuntime, spec, { hostArch, runCommand });
  }

  // An already-running Intel executable can enter a hermetic bundle only if
  // its bytes match the official pinned distribution.
  if (hermetic && spec.binarySha256 && execPath) {
    const runningNode = await realpath(execPath);
    if ((await hashRunningNode(runningNode)).sha256 === spec.binarySha256) {
      return verifyNode(runningNode, spec, { hostArch, runCommand });
    }
  }
  const candidates = hermetic ? [] : new Set([
    ...(execPath ? [execPath] : []),
    ...searchPath.split(path.delimiter).filter(path.isAbsolute).map((dir) => path.join(dir, 'node')),
  ]);
  for (const candidate of candidates) {
    try {
      return await verifyNode(candidate, spec, { hostArch, runCommand });
    } catch {
      // A workstation may have a dynamically-linked Homebrew Node ahead of or without a standalone binary.
    }
  }

  if (!allowDownload) {
    throw new Error(`Install a standalone ${spec.nodeArch} Node ${MIN_NODE_MAJOR}+ or provide its absolute path with --runtime.`);
  }

  const resolvedCacheDir = cacheDir ?? defaultDarwinNodeCacheDir({ environment });
  if (!path.isAbsolute(resolvedCacheDir)) {
    throw new Error('Standalone Node cache directory must be absolute.');
  }

  try {
    return await stageCachedDarwinNode(spec, resolvedCacheDir, {
      expectedSha256,
      baseUrl,
      fetchImpl,
      maxArchiveBytes,
      hostArch,
      runCommand,
    });
  } catch (err) {
    if (/SHA-256 mismatch|exceeds maximum size|outside the macOS system libraries|must be version|Timed out waiting/u.test(err?.message ?? '')) {
      throw err;
    }
    throw new Error(
      `Install a standalone ${spec.nodeArch} Node ${MIN_NODE_MAJOR}+ or provide its absolute path with --runtime (automatic Node v${PINNED_NODE_VERSION} download failed: ${err?.message ?? String(err)}).`,
      { cause: err },
    );
  }
}
