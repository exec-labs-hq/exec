import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { createGzip } from 'node:zlib';
import {
  downloadVerifiedArchive,
  extractTarGzEntry,
  PINNED_NODE_VERSION,
  sha256File,
  ustarHeader,
} from './node-archive.mjs';
import { REQUIRED_CORE_BUNDLED_ENTRYPOINTS } from './stage-execd-harness-runtime.mjs';
import { STUDIO_RUNTIME_FILES, stageStudioRuntime } from './stage-studio-runtime.mjs';

export { extractTarGzEntry, PINNED_NODE_VERSION, ustarHeader };

export const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const RM_OPTS = { recursive: true, force: true, maxRetries: 3, retryDelay: 100 };
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u;
export const RUNNER_BINARIES = Object.freeze(['execd', 'exec-mcp', 'exec-memoryd', 'exec-memory-ingest']);
export const LINUX_TARGETS = Object.freeze({
  'x86_64-unknown-linux-gnu': Object.freeze({ arch: 'x86_64', nodeArch: 'x64', nodeSha256: 'c54118104acc524633b5abe106bbf44a53126ec8b4e5fa105cb92b5d7de8a1a1' }),
  'aarch64-unknown-linux-gnu': Object.freeze({ arch: 'aarch64', nodeArch: 'arm64', nodeSha256: '8bd3dc69eee8f3f226315a80d7d1d4faccf217a4c8fae500168ac2e38f3bdba3' }),
});
export const EXEC_MEDIA_WRAPPER = '#!/usr/bin/env sh\nset -eu\nDIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"\nexec "$DIR/execd" media "$@"\n';
export const SYSTEMD_UNIT_TEMPLATE = '[Unit]\nDescription=Exec Remote Runner Daemon\nAfter=network-online.target\nWants=network-online.target\n\n[Service]\nType=simple\nWorkingDirectory=%h\nEnvironment=PATH=%h/.local/bin:/usr/local/bin:/usr/bin:/bin\nExecStart=%h/.local/share/exec/current/bin/execd --runner-mode --data-root %h/.local/share/exec/data --home-root %h/exec\nRestart=always\nRestartSec=2\nNoNewPrivileges=false\nUMask=0077\nLimitNOFILE=65536\nTimeoutStopSec=20\nKillMode=control-group\n\n[Install]\nWantedBy=default.target\n';
const EXECUTABLE_PATHS = new Set([...RUNNER_BINARIES.map((n) => `bin/${n}`), 'bin/exec-media', 'lib/exec-harness/node']);
const EDITOR_VENDOR_FILES = ['hf-runtime.iife.js', 'gsap.min.js', 'exec-kit.iife.js'];
const FORBIDDEN_PATHS = ['lib/exec-harness/core/node_modules', 'lib/exec-harness/core/package-lock.json', 'lib/exec-harness/engine', 'bin/exec-audiod', 'exec-notify.app', 'exec-media.app'];
export function parseRunnerBundleArgs(args) {
  const opts = { downloadNode: false };
  const pathFlags = { '--out-dir': 'outDir', '--node-binary': 'nodeBinary', '--binaries-dir': 'binariesDir', '--core-dist-dir': 'coreDistDir', '--studio-dist-dir': 'studioDistDir' };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--download-node') { opts.downloadNode = true; continue; }
    const val = args[++i];
    if (!val || val.startsWith('--')) throw new Error(`${arg} requires a value.`);
    if (arg === '--target') opts.target = val;
    else if (arg === '--version') opts.version = val;
    else if (arg in pathFlags) opts[pathFlags[arg]] = path.resolve(val);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!opts.target || !(opts.target in LINUX_TARGETS)) throw new Error(`Unsupported Linux target: ${String(opts.target)}`);
  if (!opts.outDir) throw new Error('--out-dir is required.');
  if (opts.nodeBinary && opts.downloadNode) throw new Error('Use either --node-binary or --download-node, not both.');
  if (opts.version !== undefined && !SEMVER_RE.test(opts.version)) throw new Error(`Invalid semver: ${opts.version}`);
  return opts;
}

async function assertExecutable(p) {
  const m = await lstat(p);
  if (!m.isFile() || m.isSymbolicLink() || (m.mode & 0o111) === 0) throw new Error(`Expected regular executable at ${p}`);
}
async function stageFile(src, dst, mode) {
  if (mode & 0o111) await assertExecutable(src);
  await mkdir(path.dirname(dst), { recursive: true });
  await copyFile(src, dst); await chmod(dst, mode);
}
async function writeText(dst, text, mode) {
  await mkdir(path.dirname(dst), { recursive: true });
  await writeFile(dst, text, { mode }); await chmod(dst, mode);
}
async function copyRegularTree(srcDir, dstDir) {
  const sm = await lstat(srcDir);
  if (!sm.isDirectory() || sm.isSymbolicLink()) throw new Error(`Expected directory at ${srcDir}`);
  await mkdir(dstDir, { recursive: true });
  for (const name of (await readdir(srcDir)).sort()) {
    if (name === 'node_modules' || name === '.DS_Store') continue;
    const [src, dst] = [path.join(srcDir, name), path.join(dstDir, name)];
    const m = await lstat(src);
    if (m.isSymbolicLink()) throw new Error(`Refusing symlink in source tree: ${src}`);
    if (m.isDirectory()) await copyRegularTree(src, dst);
    else if (m.isFile()) { await copyFile(src, dst); await chmod(dst, 0o644); }
  }
}
async function walkBundleFiles(rootDir, relPrefix = '') {
  const files = [];
  for (const name of (await readdir(rootDir)).sort()) {
    const [full, rel] = [path.join(rootDir, name), relPrefix ? `${relPrefix}/${name}` : name];
    const m = await lstat(full);
    if (m.isSymbolicLink()) throw new Error(`Refusing symlink in runner bundle: ${full}`);
    if (m.isDirectory()) files.push(...(await walkBundleFiles(full, rel)));
    else if (m.isFile()) files.push({ path: rel, ...(await sha256File(full)) });
  }
  return files;
}

export async function stagePinnedNodeBinary(target, cacheDir, { fetchImpl = fetch, baseUrl = 'https://nodejs.org/dist', expectedSha256 } = {}) {
  const spec = LINUX_TARGETS[target];
  if (!spec) throw new Error(`Unsupported Linux target: ${target}`);
  await mkdir(cacheDir, { recursive: true });
  const [prefix, wantedSha] = [`node-v${PINNED_NODE_VERSION}-linux-${spec.nodeArch}`, expectedSha256 ?? spec.nodeSha256];
  const [tarGz, extracted] = [path.join(cacheDir, `${prefix}.tar.gz`), path.join(cacheDir, `${prefix}-node`)];
  if (await sha256File(tarGz).then((d) => d.sha256, (e) => { if (e.code === 'ENOENT') return null; throw e; }) !== wantedSha) {
    await downloadVerifiedArchive(`${baseUrl}/v${PINNED_NODE_VERSION}/${prefix}.tar.gz`, tarGz, wantedSha, {
      fetchImpl,
      label: prefix,
    });
  }
  await extractTarGzEntry(tarGz, `${prefix}/bin/node`, extracted);
  return extracted;
}

async function writeDeterministicTarGz(bundleDir, fileEntries, tarballPath) {
  const dirs = new Set();
  for (const e of fileEntries) { const p = e.path.split('/'); for (let i = 1; i < p.length; i += 1) dirs.add(`${p.slice(0, i).join('/')}/`); }
  const items = [...[...dirs].map((d) => ({ k: d, dir: true })), ...fileEntries.map((f) => ({ k: f.path, dir: false, bytes: f.bytes }))].sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0));
  async function* tarChunks() {
    for (const it of items) {
      if (it.dir) { yield ustarHeader(it.k, 0, 0o755, '5'); continue; }
      yield ustarHeader(it.k, it.bytes, EXECUTABLE_PATHS.has(it.k) ? 0o755 : 0o644, '0');
      for await (const chunk of createReadStream(path.join(bundleDir, it.k))) yield chunk;
      if (it.bytes % 512 !== 0) yield Buffer.alloc(512 - (it.bytes % 512));
    }
    yield Buffer.alloc(1024);
  }
  const [tmpTar, hash] = [`${tarballPath}.${process.pid}.staging`, createHash('sha256')];
  let seen = 0;
  try {
    await pipeline(tarChunks, createGzip({ level: 9 }), new Transform({
      transform(c, _e, cb) {
        const out = Buffer.from(c);
        for (let i = 0; i < out.length && seen + i < 10; i += 1) { if (seen + i >= 4 && seen + i <= 7) out[i] = 0; if (seen + i === 9) out[i] = 3; }
        seen += out.length; hash.update(out); cb(null, out);
      },
    }), createWriteStream(tmpTar, { mode: 0o644 }));
    await rename(tmpTar, tarballPath);
    return hash.digest('hex');
  } catch (err) { await rm(tmpTar, RM_OPTS); throw err; }
}

export async function verifyLinuxRunnerBundle(bundleDir) {
  for (const rel of FORBIDDEN_PATHS) {
    if (await lstat(path.join(bundleDir, rel)).then(() => true, (e) => { if (e.code === 'ENOENT') return false; throw e; })) throw new Error(`Forbidden path present in runner bundle: ${rel}`);
  }
  for (const rel of EXECUTABLE_PATHS) await assertExecutable(path.join(bundleDir, rel));
  const manifest = JSON.parse(await readFile(path.join(bundleDir, 'manifest.json'), 'utf8'));
  if (manifest.formatVersion !== 1 || !SEMVER_RE.test(manifest.execVersion) || !Number.isInteger(manifest.protocolVersion) || !(manifest.targetTriple in LINUX_TARGETS)) throw new Error('Invalid runner bundle manifest metadata.');
  if (JSON.stringify((await walkBundleFiles(bundleDir)).filter((f) => f.path !== 'manifest.json')) !== JSON.stringify(manifest.files)) throw new Error('Runner bundle files do not match manifest.json.');
  for (const rel of REQUIRED_CORE_BUNDLED_ENTRYPOINTS) await sha256File(path.join(bundleDir, 'lib/exec-harness/core/dist', rel));
  for (const rel of STUDIO_RUNTIME_FILES) await sha256File(path.join(bundleDir, 'lib/exec-harness/studio', rel));
  for (const vf of EDITOR_VENDOR_FILES) await sha256File(path.join(bundleDir, 'lib/exec-harness/studio/vendor', vf));
  return manifest;
}

export async function buildLinuxRunnerBundle(options, { root = repositoryRoot, fetchImpl = fetch, nodeBaseUrl } = {}) {
  const spec = LINUX_TARGETS[options.target];
  if (!spec) throw new Error(`Unsupported Linux target: ${options.target}`);
  const schema = JSON.parse(await readFile(path.join(root, 'packages/core/src/exec-protocol/protocol.schema.json'), 'utf8'));
  const execVersion = options.version ?? JSON.parse(await readFile(path.join(root, 'apps/desktop/src-tauri/tauri.conf.json'), 'utf8')).version;
  if (!SEMVER_RE.test(execVersion)) throw new Error(`Invalid execVersion: ${String(execVersion)}`);
  const [binariesDir, coreRoot, bundleName] = [options.binariesDir ?? path.join(root, 'apps/desktop/src-tauri/target', options.target, 'release'), path.join(root, 'packages/core'), `exec-runner-linux-${spec.arch}`];
  await mkdir(options.outDir, { recursive: true });
  const nodeSrc = options.nodeBinary ?? await stagePinnedNodeBinary(options.target, path.join(options.outDir, '.node-cache'), { fetchImpl, ...(nodeBaseUrl ? { baseUrl: nodeBaseUrl } : {}) });
  const [bundleDir, staging] = [path.join(options.outDir, bundleName), path.join(options.outDir, `.${bundleName}.${process.pid}.staging`)];
  await rm(staging, RM_OPTS);
  try {
    for (const binName of RUNNER_BINARIES) {
      const src = await lstat(path.join(binariesDir, binName)).then(() => path.join(binariesDir, binName), (e) => { if (e.code === 'ENOENT') return path.join(binariesDir, `${binName}-${options.target}`); throw e; });
      await stageFile(src, path.join(staging, 'bin', binName), 0o755);
    }
    await writeText(path.join(staging, 'bin/exec-media'), EXEC_MEDIA_WRAPPER, 0o755);
    const harnessDir = path.join(staging, 'lib/exec-harness');
    await stageFile(nodeSrc, path.join(harnessDir, 'node'), 0o755);
    await stageFile(path.join(coreRoot, 'package.json'), path.join(harnessDir, 'core/package.json'), 0o644);
    await copyRegularTree(options.coreDistDir ?? path.join(coreRoot, 'dist'), path.join(harnessDir, 'core/dist'));
    await stageStudioRuntime(root, harnessDir, options.studioDistDir ?? path.join(root, 'packages/studio/dist'));
    for (const vf of EDITOR_VENDOR_FILES) await stageFile(path.join(root, 'packages/editor/vendor', vf), path.join(harnessDir, 'studio/vendor', vf), 0o644);
    await writeText(path.join(staging, 'share/systemd/execd.service.template'), SYSTEMD_UNIT_TEMPLATE, 0o644);
    const manifest = { formatVersion: 1, execVersion, protocolVersion: schema['x-protocol-version'], targetTriple: options.target, architecture: spec.arch, files: await walkBundleFiles(staging) };
    await writeText(path.join(staging, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 0o644);
    await rm(bundleDir, RM_OPTS);
    await rename(staging, bundleDir);
  } catch (err) { await rm(staging, RM_OPTS); throw err; }
  const manifest = await verifyLinuxRunnerBundle(bundleDir);
  const [tarballPath, allEntries] = [path.join(options.outDir, `${bundleName}.tar.gz`), [...manifest.files, { path: 'manifest.json', ...(await sha256File(path.join(bundleDir, 'manifest.json'))) }]];
  const [tarballSha256, checksumPath] = [await writeDeterministicTarGz(bundleDir, allEntries, tarballPath), `${tarballPath}.sha256`];
  await writeText(checksumPath, `${tarballSha256}  ${bundleName}.tar.gz\n`, 0o644);
  return { bundleDir, tarballPath, tarballSha256, checksumPath, manifest };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildLinuxRunnerBundle(parseRunnerBundleArgs(process.argv.slice(2))).then(
    ({ tarballPath, tarballSha256 }) => process.stdout.write(`${tarballSha256}  ${tarballPath}\n`),
    (err) => { process.stderr.write(`${err.message}\n`); process.exitCode = 1; },
  );
}
