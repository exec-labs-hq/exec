import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { resolveConfig } from '../../apps/desktop/node_modules/vite/dist/node/index.js';
import { OSS_BUNDLE_CEILINGS, SLICE2_BUNDLE_CEILINGS, verifySlice2BundleCeilings } from './fresh-package-plan.mjs';
import {
  desiredLoaderRef,
  locatePostgres16,
  parseOtoolDependencies,
  parseOtoolInstallId,
  parseOtoolRpaths,
  REQUIRED_PG_BINARIES,
  REQUIRED_PG_MODULES,
  REQUIRED_PG_SHARE_FILES,
  runBounded,
  verifyRelocatedRuntimeMachOs,
} from './oss-postgres-relocate.mjs';
import { requireReleasePostgresVersion, verifyMachODeploymentTarget } from './oss-postgres-compat.mjs';
import {
  buildSafeEnvironment,
  parseDotenvContent,
  resolveDmgFilename,
  verifyOssFrontendDistHygiene,
} from './safe-dotenv.mjs';
import { parseSignCliArgs, resolveSigningConfiguration, signPackagedAppBundle } from './sign-app-bundle.mjs';
import {
  normalizeGoArch,
  parseStageOssRuntimeArgs,
  stageOssRuntime,
} from './stage-oss-runtime.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

test('parseStageOssRuntimeArgs and Mach-O relocation parsers handle architectures, refs, and unsafe paths', () => {
  assert.equal(normalizeGoArch('arm64'), 'arm64');
  assert.equal(normalizeGoArch('x86_64'), 'amd64');
  assert.equal(normalizeGoArch('x64'), 'amd64');
  assert.throws(() => normalizeGoArch('mips'), /Unsupported macOS architecture/);
  assert.throws(() => parseStageOssRuntimeArgs([]), /Usage: stage-oss-runtime/);
  assert.throws(() => parseStageOssRuntimeArgs(['--output', '/']), /unsafe --output/);
  assert.throws(() => parseStageOssRuntimeArgs(['--output', repoRoot]), /unsafe --output/);

  const parsed = parseStageOssRuntimeArgs(['--output', '/tmp/exec-oss-stage-unit', '--arch', 'x86_64']);
  assert.equal(parsed.output, path.resolve('/tmp/exec-oss-stage-unit'));
  assert.equal(parsed.goArch, 'amd64');

  assert.equal(desiredLoaderRef('bin', 'libpq.5.dylib'), '@loader_path/../lib/libpq.5.dylib');
  assert.equal(desiredLoaderRef('lib', 'libcrypto.4.dylib'), '@loader_path/libcrypto.4.dylib');
  assert.equal(desiredLoaderRef('pkglib', 'libintl.8.dylib'), '@loader_path/../libintl.8.dylib');

  assert.deepEqual(
    parseOtoolDependencies([
      '/tmp/postgres:',
      '\t/opt/homebrew/opt/openssl@4/lib/libssl.4.dylib (compatibility version 4.0.0, current version 4.0.0)',
      '\t/usr/lib/libSystem.B.dylib (compatibility version 1.0.0, current version 1356.0.0)',
    ].join('\n')),
    ['/opt/homebrew/opt/openssl@4/lib/libssl.4.dylib', '/usr/lib/libSystem.B.dylib'],
  );
  assert.equal(parseOtoolInstallId('/tmp/postgres:\n'), null);
  assert.equal(parseOtoolInstallId('/tmp/libpq.5.dylib:\n/opt/homebrew/lib/libpq.5.dylib\n'), '/opt/homebrew/lib/libpq.5.dylib');
  assert.deepEqual(
    parseOtoolRpaths('Load command 12\n          cmd LC_RPATH\n      cmdsize 40\n         path /opt/homebrew/lib (offset 12)\n'),
    ['/opt/homebrew/lib'],
  );
});

test('locatePostgres16 rejects non-PG16 installations and verifyRelocatedRuntimeMachOs rejects leaked paths or symlinks', async (t) => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'exec-oss-pg-unit-')));
  t.after(() => rm(root, { recursive: true, force: true }));

  await assert.rejects(
    locatePostgres16({
      environment: { EXEC_OSS_POSTGRES_PREFIX: path.join(root, 'missing-pg16') },
      run: async () => ({ stdout: '' }),
    }),
    /EXEC_OSS_POSTGRES_PREFIX/,
  );

  const runtimeDir = path.join(root, 'oss-runtime');
  await mkdir(path.join(runtimeDir, 'bin'), { recursive: true });
  await writeFile(path.join(runtimeDir, 'bin/exec-api'), 'FAKE');
  await assert.rejects(
    verifyRelocatedRuntimeMachOs(runtimeDir, {
      run: async (_cmd, args) => (args[0] === '-L'
        ? { stdout: `${args[1]}:\n\t/opt/homebrew/lib/libpq.5.dylib (compatibility version 5.0.0)\n` }
        : { stdout: '' }),
    }),
    /Forbidden Mach-O dependency/,
  );

  await symlink('exec-api', path.join(runtimeDir, 'bin/link-api'));
  await assert.rejects(
    verifyRelocatedRuntimeMachOs(runtimeDir, { run: async () => ({ stdout: '' }) }),
    /Refusing symlink/,
  );
});

test('hermetic OSS Vite mode, safe-dotenv, bundle hygiene, and EXEC_NOTARY_PROFILE signing preflight fail closed', async (t) => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'exec-oss-env-unit-')));
  t.after(() => rm(root, { recursive: true, force: true }));

  await assert.rejects(
    resolveSigningConfiguration({ EXEC_NOTARY_PROFILE: 'ExecNotary', EXEC_REQUIRE_SIGNING: '0' }, async () => ({ stdout: '' })),
    /EXEC_NOTARY_PROFILE/,
  );
  await assert.rejects(
    resolveSigningConfiguration({
      EXEC_NOTARY_PROFILE: 'ExecNotary',
      APPLE_SIGNING_IDENTITY: 'Exec Local Dev Code Signing',
    }, async () => ({ stdout: '' })),
    /Developer ID/,
  );
  const notaryCfg = await resolveSigningConfiguration({
    EXEC_NOTARY_PROFILE: 'ExecNotary',
    EXEC_REQUIRE_SIGNING: '0',
    APPLE_SIGNING_IDENTITY: 'Developer ID Application: Exec Inc (ABCDE12345)',
  }, async () => ({ stdout: '' }));
  assert.deepEqual(notaryCfg, {
    mode: 'release',
    identity: 'Developer ID Application: Exec Inc (ABCDE12345)',
  });

  const dotenvFile = path.join(root, '.env');
  await writeFile(dotenvFile, 'EXEC_OSS_MODE=true\nVITE_CLERK_PUBLISHABLE_KEY="$(evil)"\n# comment\nexport FOO=\'bar\'\n');
  const parsed = parseDotenvContent(await readFile(dotenvFile, 'utf8'));
  assert.equal(parsed.VITE_CLERK_PUBLISHABLE_KEY, '$(evil)');
  assert.equal(parsed.FOO, 'bar');
  assert.throws(
    () => buildSafeEnvironment(dotenvFile, { EXEC_OSS_HERMETIC: '1' }, { refuseOnRelease: true }),
    /EXEC_OSS_HERMETIC=1/,
  );
  const releaseIgnored = buildSafeEnvironment(dotenvFile, { EXEC_NOTARY_PROFILE: 'ExecNotary' }, { refuseOnRelease: true });
  assert.equal(releaseIgnored.VITE_CLERK_PUBLISHABLE_KEY, undefined);
  assert.equal(releaseIgnored.EXEC_OSS_MODE, 'false');

  const resolvedOssVite = await resolveConfig({
    configFile: path.join(repoRoot, 'apps/desktop/vite.config.ts'),
    mode: 'oss',
    logLevel: 'silent',
  }, 'build');
  assert.equal(resolvedOssVite.envDir, false);
  assert.equal(resolvedOssVite.define.__EXEC_OSS_MODE__, 'true');
  assert.equal(resolvedOssVite.define['import.meta.env.VITE_CLERK_PUBLISHABLE_KEY'], '""');
  assert.equal(resolvedOssVite.define['import.meta.env.VITE_DESKTOP_PERMISSION_BYPASS'], '""');

  const cleanDist = path.join(root, 'dist');
  await mkdir(path.join(cleanDist, 'assets'), { recursive: true });
  await writeFile(path.join(cleanDist, 'assets/console.js'), 'const oss = true;\n');
  assert.equal(verifyOssFrontendDistHygiene(cleanDist), 1);
  await writeFile(path.join(cleanDist, 'assets/leaked.js'), 'const k = "pk_test_123456789";\n');
  assert.throws(() => verifyOssFrontendDistHygiene(cleanDist), /pk_test_/);

  assert.equal(
    resolveDmgFilename(path.join(repoRoot, 'apps/desktop/src-tauri/tauri.conf.json'), 'arm64'),
    'Exec_0.1.0_aarch64.dmg',
  );
  assert.equal(SLICE2_BUNDLE_CEILINGS.maxTotalLogicalBytes, 245 * 1024 * 1024);
  assert.ok(OSS_BUNDLE_CEILINGS.maxTotalLogicalBytes > SLICE2_BUNDLE_CEILINGS.maxTotalLogicalBytes);
  assert.throws(
    () => verifySlice2BundleCeilings({
      architecture: 'arm64',
      binaries: [],
      bundleMetrics: { ossRuntimeLogicalBytes: OSS_BUNDLE_CEILINGS.maxOssRuntimeLogicalBytes + 1 },
    }),
    /Rust binary|Slice 2 ceiling/,
  );
});

test('signPackagedAppBundle strips oss-runtime postgres Mach-Os, never strips Go exec-api, and enforces notary timestamp', async (t) => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'exec-slice2-oss-sign-')));
  t.after(() => rm(root, { recursive: true, force: true }));

  const notarySigning = await resolveSigningConfiguration({
    EXEC_NOTARY_PROFILE: 'ExecNotaryProfile',
    EXEC_REQUIRE_SIGNING: '0',
    APPLE_SIGNING_IDENTITY: 'Developer ID Application: Exec Inc (ABCDE12345)',
  }, async () => ({ stdout: '' }));
  assert.equal(notarySigning.mode, 'release');
  assert.equal(parseSignCliArgs(['/tmp/Exec.app']).stripSymbols, true);
  assert.equal(parseSignCliArgs(['/tmp/Exec.app', '--no-strip']).stripSymbols, false);

  const app = path.join(root, 'Exec.app');
  const macos = path.join(app, 'Contents/MacOS');
  const harness = path.join(app, 'Contents/Resources/exec-harness');
  const ossDir = path.join(app, 'Contents/Resources/oss-runtime');
  await mkdir(macos, { recursive: true });
  await mkdir(path.join(harness, 'engine/target/release'), { recursive: true });
  await mkdir(path.join(app, 'Contents/Resources/exec-notify.app/Contents/MacOS'), { recursive: true });
  await mkdir(path.join(app, 'Contents/Resources/exec-media.app/Contents/MacOS'), { recursive: true });
  await mkdir(path.join(ossDir, 'bin'), { recursive: true });
  await mkdir(path.join(ossDir, 'postgres/bin'), { recursive: true });
  await mkdir(path.join(ossDir, 'postgres/lib/postgresql'), { recursive: true });
  await writeFile(path.join(macos, 'app-native'), 'MAIN');
  for (const sidecar of ['execd', 'exec-mcp', 'exec-memoryd', 'exec-memory-ingest']) {
    await writeFile(path.join(macos, sidecar), `SIDECAR:${sidecar}`);
  }
  await writeFile(path.join(harness, 'node'), 'NODE');
  await writeFile(path.join(harness, 'engine/target/release/exec-audiod'), 'ENGINE');
  await writeFile(path.join(ossDir, 'bin/exec-api'), 'GO_EXEC_API');
  await writeFile(path.join(ossDir, 'postgres/bin/postgres'), 'PG_SERVER');
  await writeFile(path.join(ossDir, 'postgres/lib/libpq.5.dylib'), 'LIBPQ');
  await writeFile(path.join(ossDir, 'postgres/lib/postgresql/plpgsql.dylib'), 'PLPGSQL');

  const events = [];
  await signPackagedAppBundle(app, {
    ...notarySigning,
    entitlementsPath: path.join(repoRoot, 'apps/desktop/src-tauri/entitlements/node.plist'),
    run: async (cmd, args) => { events.push([cmd, ...args]); },
  });
  const strippedTargets = events.filter(([cmd]) => cmd === '/usr/bin/strip').map((e) => e.at(-1));
  assert.equal(strippedTargets.includes(path.join(ossDir, 'bin/exec-api')), false, 'must never strip Go exec-api');
  assert.equal(strippedTargets.includes(path.join(ossDir, 'postgres/bin/postgres')), true);
  assert.equal(strippedTargets.includes(path.join(ossDir, 'postgres/lib/libpq.5.dylib')), true);
  assert.equal(strippedTargets.includes(path.join(ossDir, 'postgres/lib/postgresql/plpgsql.dylib')), true);

  const codesignTargets = events.filter(([cmd]) => cmd === '/usr/bin/codesign');
  assert.ok(codesignTargets.every(([, ...args]) => args.includes('--timestamp') && args.includes('runtime')));
  const libpqIdx = codesignTargets.findIndex((e) => e.at(-1).endsWith('libpq.5.dylib'));
  const plpgsqlIdx = codesignTargets.findIndex((e) => e.at(-1).endsWith('plpgsql.dylib'));
  const pgIdx = codesignTargets.findIndex((e) => e.at(-1).endsWith('postgres/bin/postgres'));
  const apiIdx = codesignTargets.findIndex((e) => e.at(-1).endsWith('bin/exec-api'));
  const appIdx = codesignTargets.findIndex((e) => e.at(-1) === app);
  assert.ok(libpqIdx >= 0 && plpgsqlIdx > libpqIdx && pgIdx > plpgsqlIdx && apiIdx > pgIdx && appIdx > apiIdx);
});

test('distribution pins the PostgreSQL patch version', () => {
  assert.doesNotThrow(() => requireReleasePostgresVersion('16.16'));
  assert.throws(() => requireReleasePostgresVersion('16.15'), /Expected PostgreSQL 16\.16/);
});

test('distribution rejects native libraries built above the app deployment target', () => {
  const build = (version) => `Load command 3\n  cmd LC_BUILD_VERSION\n  platform 1\n  minos ${version}\n  sdk 26.5\n`;
  assert.doesNotThrow(() => verifyMachODeploymentTarget(build('12.3.0'), '12.3', 'postgres'));
  assert.throws(() => verifyMachODeploymentTarget(build('26.0'), '12.3', 'postgres'), /requires macOS 26\.0/);
  assert.throws(() => verifyMachODeploymentTarget('', '12.3', 'postgres'), /Missing macOS deployment/);
});

test('stageOssRuntime builds CGO_ENABLED=0 exec-api and relocates private PostgreSQL 16 with zero Homebrew/@rpath refs', async (t) => {
  if (process.platform !== 'darwin') return;
  const pgCheck = await locatePostgres16().catch(() => null);
  if (!pgCheck) return;

  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'exec-oss-stage-real-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const outputDir = path.join(root, 'oss-runtime');

  const result = await stageOssRuntime({ output: outputDir, repoRoot });
  assert.ok(result.machoCount >= 5);
  assert.equal(existsSync(path.join(outputDir, 'bin/exec-api')), true);
  for (const bin of REQUIRED_PG_BINARIES) {
    assert.equal(existsSync(path.join(outputDir, 'postgres/bin', bin)), true);
  }
  for (const module of REQUIRED_PG_MODULES) {
    assert.ok(['dylib', 'so'].some((suffix) =>
      existsSync(path.join(outputDir, 'postgres/lib/postgresql', `${module}.${suffix}`))));
  }
  for (const shareRel of REQUIRED_PG_SHARE_FILES) {
    assert.equal(existsSync(path.join(outputDir, 'postgres/share/postgresql', shareRel)), true);
  }
  assert.equal(existsSync(path.join(outputDir, 'postgres/bin/pgbench')), false, 'unused CLI binaries must not bloat bundle');

  let totalBytes = 0;
  async function sumTree(dir) {
    for (const name of await readdir(dir)) {
      const full = path.join(dir, name);
      const meta = await lstat(full);
      assert.equal(meta.isSymbolicLink(), false, `unexpected symlink ${full}`);
      if (meta.isDirectory()) await sumTree(full);
      else totalBytes += meta.size;
    }
  }
  await sumTree(outputDir);
  assert.ok(totalBytes <= OSS_BUNDLE_CEILINGS.maxOssRuntimeLogicalBytes, `oss-runtime ${totalBytes} exceeded ceiling`);

  const machos = await verifyRelocatedRuntimeMachOs(outputDir);
  for (const macho of machos) {
    const { stdout } = await runBounded('/usr/bin/otool', ['-L', macho]);
    assert.equal(/\/opt\/homebrew|\/usr\/local|\/Users\/|@rpath/.test(stdout), false, `leaked path in ${macho}:\n${stdout}`);
  }
});
