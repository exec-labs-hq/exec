import { execFile as execFileCallback } from 'node:child_process';
import { chmod, copyFile, lstat, mkdir, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFile = promisify(execFileCallback);

export const REQUIRED_PG_BINARIES = Object.freeze(['postgres', 'initdb', 'pg_dump', 'psql']);
export const REQUIRED_PG_MODULES = Object.freeze(['plpgsql', 'dict_snowball']);
export const REQUIRED_PG_SHARE_FILES = Object.freeze([
  'postgres.bki', 'system_constraints.sql', 'system_functions.sql', 'system_views.sql',
  'snowball_create.sql', 'information_schema.sql', 'sql_features.txt',
  'pg_hba.conf.sample', 'pg_ident.conf.sample', 'postgresql.conf.sample', 'psqlrc.sample',
  'timezone/UTC', 'extension/plpgsql.control', 'extension/plpgsql--1.0.sql',
]);
export const REQUIRED_PG_SHARE_DIRS = Object.freeze(['timezonesets', 'timezone/Etc', 'tsearch_data']);
export const FORBIDDEN_MACHO_TOKENS = Object.freeze(['/opt/homebrew', '/usr/local', '/Users/', '@rpath']);

export async function runBounded(command, args, options = {}) {
  return execFile(command, args, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    timeout: options.timeout ?? 60_000,
    maxBuffer: options.maxBuffer ?? 8 * 1024 * 1024,
  });
}

export function isSystemMachODependency(dep) {
  return dep.startsWith('/usr/lib/') || dep.startsWith('/System/Library/');
}

export function parseOtoolDependencies(stdout) {
  const deps = [];
  for (const raw of stdout.split('\n')) {
    if (!raw.startsWith('\t') && !raw.startsWith('  ')) continue;
    const dep = raw.trim().replace(/\s+\((?:compatibility|architecture)\b.*$/, '').trim();
    if (dep) deps.push(dep);
  }
  return deps;
}

export function parseOtoolInstallId(stdout) {
  for (const raw of stdout.split('\n')) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.endsWith(':')) continue;
    return trimmed;
  }
  return null;
}

export function parseOtoolRpaths(stdout) {
  const rpaths = [];
  const lines = stdout.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].trim() === 'cmd LC_RPATH') {
      for (let j = i + 1; j < Math.min(i + 6, lines.length); j += 1) {
        const match = /^\s*path\s+(.+?)\s+\(offset\s+\d+\)\s*$/.exec(lines[j]);
        if (match) { rpaths.push(match[1].trim()); break; }
      }
    }
  }
  return rpaths;
}

export function desiredLoaderRef(category, depBasename) {
  if (category === 'bin') return `@loader_path/../lib/${depBasename}`;
  if (category === 'lib') return `@loader_path/${depBasename}`;
  if (category === 'pkglib') return `@loader_path/../${depBasename}`;
  throw new Error(`Unknown PostgreSQL Mach-O category: ${String(category)}`);
}

async function pathIsDir(candidate) {
  return lstat(candidate).then((m) => m.isDirectory(), () => false);
}

async function resolvePrefixLayout(prefix, run) {
  const binDir = path.join(prefix, 'bin');
  const postgresBin = path.join(binDir, 'postgres');
  const exists = await lstat(postgresBin).then(() => true, () => false);
  if (!exists) return null;
  const { stdout: verOut } = await run(postgresBin, ['--version'], { timeout: 10_000 }).catch(() => ({ stdout: '' }));
  const version = /^postgres \(PostgreSQL\) (16(?:\.\d+)?)\b/.exec(verOut)?.[1];
  if (!version) return null;

  const pgConfigBin = path.join(binDir, 'pg_config');
  const queryCfg = async (flag) => run(pgConfigBin, [flag], { timeout: 5_000 }).then((r) => r.stdout.trim(), () => '');
  const [cfgLib, cfgPkgLib, cfgShare] = await Promise.all([
    queryCfg('--libdir'), queryCfg('--pkglibdir'), queryCfg('--sharedir'),
  ]);
  const pickDir = async (candidates) => {
    for (const item of candidates) if (item && await pathIsDir(item)) return item;
    return null;
  };
  const libDir = await pickDir([path.join(prefix, 'lib'), cfgLib]);
  const pkgLibDir = await pickDir([path.join(prefix, 'lib/postgresql'), path.join(prefix, 'lib/postgresql@16'), cfgPkgLib]);
  const shareDir = await pickDir([path.join(prefix, 'share/postgresql'), path.join(prefix, 'share/postgresql@16'), cfgShare]);
  if (!libDir || !pkgLibDir || !shareDir) return null;
  return { prefix, binDir, libDir, pkgLibDir, shareDir, version };
}

export async function locatePostgres16({ environment = process.env, run = runBounded } = {}) {
  const explicitPrefix = environment.EXEC_OSS_POSTGRES_PREFIX?.trim();
  if (explicitPrefix) {
    const layout = await resolvePrefixLayout(path.resolve(explicitPrefix), run);
    if (!layout) throw new Error(`EXEC_OSS_POSTGRES_PREFIX does not contain a valid PostgreSQL 16 installation: ${explicitPrefix}`);
    return layout;
  }
  for (const candidate of ['/opt/homebrew/opt/postgresql@16', '/usr/local/opt/postgresql@16']) {
    const layout = await resolvePrefixLayout(candidate, run);
    if (layout) return layout;
  }
  const pgCfgVer = await run('pg_config', ['--version'], { timeout: 5_000, env: environment }).then((r) => r.stdout.trim(), () => '');
  if (/^PostgreSQL\s+16(?:\.\d+)?\b/.test(pgCfgVer)) {
    const { stdout: binOut } = await run('pg_config', ['--bindir'], { timeout: 5_000, env: environment });
    const layout = await resolvePrefixLayout(path.dirname(binOut.trim()), run);
    if (layout) return layout;
  }
  throw new Error('PostgreSQL 16 was not found. Install postgresql@16 or set EXEC_OSS_POSTGRES_PREFIX.');
}

async function copyDereferencedFile(src, dest, mode) {
  const resolved = await realpath(src);
  const meta = await lstat(resolved);
  if (!meta.isFile()) throw new Error(`Expected regular source file at ${src}`);
  await mkdir(path.dirname(dest), { recursive: true });
  await copyFile(resolved, dest);
  await chmod(dest, mode);
  return resolved;
}

async function resolveDepSourcePath(dep, sourcePath, pgLayout, sourceRpaths) {
  const sourceDir = path.dirname(sourcePath);
  if (dep.startsWith('@loader_path/')) return realpath(path.resolve(sourceDir, dep.slice('@loader_path/'.length)));
  if (dep.startsWith('@executable_path/')) return realpath(path.resolve(pgLayout.binDir, dep.slice('@executable_path/'.length)));
  if (dep.startsWith('@rpath/')) {
    const sub = dep.slice('@rpath/'.length);
    const roots = [
      ...sourceRpaths.map((rp) => rp.startsWith('@loader_path')
        ? path.resolve(sourceDir, rp.replace(/^@loader_path\/?/, ''))
        : rp.replace(/^@executable_path\/?/, `${pgLayout.binDir}/`)),
      pgLayout.libDir, '/opt/homebrew/lib', '/usr/local/lib',
    ];
    for (const r of roots) {
      const resolved = await realpath(path.resolve(r, sub)).catch(() => null);
      if (resolved) return resolved;
    }
    throw new Error(`Unable to resolve @rpath dependency ${dep} from ${sourcePath}`);
  }
  return realpath(dep);
}

export async function stageAndRelocatePostgres16(outputPostgresDir, pgLayout, { run = runBounded } = {}) {
  const binOut = path.join(outputPostgresDir, 'bin');
  const libOut = path.join(outputPostgresDir, 'lib');
  const pkgLibOut = path.join(libOut, 'postgresql');
  const shareOut = path.join(outputPostgresDir, 'share/postgresql');
  await Promise.all([binOut, libOut, pkgLibOut, shareOut].map((d) => mkdir(d, { recursive: true })));

  const queue = [];
  for (const bin of REQUIRED_PG_BINARIES) {
    const src = await copyDereferencedFile(path.join(pgLayout.binDir, bin), path.join(binOut, bin), 0o755);
    queue.push({ stagedPath: path.join(binOut, bin), sourcePath: src, category: 'bin' });
  }
  const packagedModules = await readdir(pgLayout.pkgLibDir);
  for (const module of REQUIRED_PG_MODULES) {
    const name = ['dylib', 'so'].map((suffix) => `${module}.${suffix}`)
      .find((candidate) => packagedModules.includes(candidate));
    if (!name) throw new Error(`Missing PostgreSQL bootstrap module ${module} in ${pgLayout.pkgLibDir}`);
    const stagedPath = path.join(pkgLibOut, name);
    const sourcePath = await copyDereferencedFile(path.join(pgLayout.pkgLibDir, name), stagedPath, 0o755);
    queue.push({ stagedPath, sourcePath, category: 'pkglib' });
  }

  for (const rel of REQUIRED_PG_SHARE_FILES) {
    await copyDereferencedFile(path.join(pgLayout.shareDir, rel), path.join(shareOut, rel), 0o644);
  }
  for (const dirRel of REQUIRED_PG_SHARE_DIRS) {
    const srcDir = path.join(pgLayout.shareDir, dirRel);
    for (const name of (await readdir(srcDir)).sort()) {
      const full = await realpath(path.join(srcDir, name));
      if ((await lstat(full)).isFile()) await copyDereferencedFile(full, path.join(shareOut, dirRel, name), 0o644);
    }
  }

  const stagedDylibSources = new Map();
  const processedStaged = new Set();
  while (queue.length > 0) {
    const item = queue.shift();
    if (processedStaged.has(item.stagedPath)) continue;
    processedStaged.add(item.stagedPath);

    const [{ stdout: otoolL }, { stdout: otoolD }, { stdout: srcOtoolLower }, { stdout: stagedOtoolLower }] = await Promise.all([
      run('/usr/bin/otool', ['-L', item.stagedPath], { timeout: 15_000 }),
      run('/usr/bin/otool', ['-D', item.stagedPath], { timeout: 15_000 }),
      run('/usr/bin/otool', ['-l', item.sourcePath], { timeout: 15_000 }),
      run('/usr/bin/otool', ['-l', item.stagedPath], { timeout: 15_000 }),
    ]);
    const installId = parseOtoolInstallId(otoolD);
    const deps = parseOtoolDependencies(otoolL);
    const sourceRpaths = parseOtoolRpaths(srcOtoolLower);
    const stagedRpaths = parseOtoolRpaths(stagedOtoolLower);
    const toolArgs = [];
    if (installId !== null) toolArgs.push('-id', `@loader_path/${path.basename(item.stagedPath)}`);

    for (const dep of deps) {
      if (dep === installId || isSystemMachODependency(dep)) continue;
      const depBase = path.basename(dep);
      const resolvedSrc = await resolveDepSourcePath(dep, item.sourcePath, pgLayout, sourceRpaths);
      const destDylib = path.join(libOut, depBase);
      if (stagedDylibSources.has(depBase)) {
        if (stagedDylibSources.get(depBase) !== resolvedSrc) {
          throw new Error(`Conflicting PostgreSQL dylib basename ${depBase}: ${stagedDylibSources.get(depBase)} vs ${resolvedSrc}`);
        }
      } else {
        stagedDylibSources.set(depBase, resolvedSrc);
        await copyDereferencedFile(resolvedSrc, destDylib, 0o755);
        queue.push({ stagedPath: destDylib, sourcePath: resolvedSrc, category: 'lib' });
      }
      const desired = desiredLoaderRef(item.category, depBase);
      if (dep !== desired) toolArgs.push('-change', dep, desired);
    }
    for (const rp of stagedRpaths) toolArgs.push('-delete_rpath', rp);
    await chmod(item.stagedPath, 0o755);
    if (toolArgs.length > 0) {
      await run('/usr/bin/install_name_tool', [...toolArgs, item.stagedPath], { timeout: 30_000 });
      await run('/usr/bin/codesign', ['--force', '--sign', '-', item.stagedPath], { timeout: 30_000 });
    }
  }
}

export async function listOssRuntimeMachOs(runtimeDir) {
  const results = [];
  async function walk(current, relPrefix) {
    for (const name of (await readdir(current)).sort()) {
      const full = path.join(current, name);
      const rel = relPrefix ? `${relPrefix}/${name}` : name;
      const meta = await lstat(full);
      if (meta.isSymbolicLink()) throw new Error(`Refusing symlink in staged oss-runtime: ${full}`);
      if (meta.isDirectory()) await walk(full, rel);
      else if (rel === 'bin/exec-api' || rel.startsWith('postgres/bin/')
        || (rel.startsWith('postgres/lib/') && (name.endsWith('.dylib') || name.endsWith('.so')))) {
        results.push(full);
      }
    }
  }
  await walk(runtimeDir, '');
  return results;
}

export async function verifyRelocatedRuntimeMachOs(runtimeDir, { run = runBounded } = {}) {
  const canonicalRoot = await realpath(runtimeDir);
  const machos = await listOssRuntimeMachOs(canonicalRoot);
  if (machos.length === 0) throw new Error(`No Mach-O binaries found in ${runtimeDir}`);
  for (const macho of machos) {
    const [{ stdout: otoolL }, { stdout: otoolLower }] = await Promise.all([
      run('/usr/bin/otool', ['-L', macho], { timeout: 15_000 }),
      run('/usr/bin/otool', ['-l', macho], { timeout: 15_000 }),
    ]);
    if (parseOtoolRpaths(otoolLower).length > 0) {
      throw new Error(`Unrelocated LC_RPATH remained in ${macho}`);
    }
    for (const dep of parseOtoolDependencies(otoolL)) {
      if (FORBIDDEN_MACHO_TOKENS.some((tok) => dep.includes(tok))) {
        throw new Error(`Forbidden Mach-O dependency reference in ${macho}: ${dep}`);
      }
      if (!isSystemMachODependency(dep) && !dep.startsWith('@loader_path/')) {
        throw new Error(`Non-hermetic Mach-O reference in ${macho}: ${dep}`);
      }
      if (dep.startsWith('@loader_path/')) {
        const target = path.resolve(path.dirname(macho), dep.slice('@loader_path/'.length));
        const targetReal = await realpath(target).catch(() => null);
        if (!targetReal || (!targetReal.startsWith(`${canonicalRoot}${path.sep}`))) {
          throw new Error(`Broken or external @loader_path target in ${macho}: ${dep}`);
        }
      }
    }
  }
  return machos;
}
