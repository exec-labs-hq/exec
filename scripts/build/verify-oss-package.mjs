import { access, lstat } from 'node:fs/promises';
import path from 'node:path';

import {
  listOssRuntimeMachOs,
  REQUIRED_PG_BINARIES,
  REQUIRED_PG_SHARE_FILES,
  runBounded,
  verifyRelocatedRuntimeMachOs,
} from './oss-postgres-relocate.mjs';
import {
  parseCodesignDisplay,
  validateExecutableSigningPolicy,
} from './verify-staged-studio-runtime.mjs';

export function ossMachOIdentifier(runtimeDir, fullPath) {
  const rel = path.relative(runtimeDir, fullPath).replaceAll('\\', '/');
  if (rel === 'bin/exec-api') return 'com.exec.app.exec-api';
  const sanitized = path.basename(fullPath).replace(/[^A-Za-z0-9.-]/g, '-');
  return `com.exec.app.oss-postgres.${sanitized}`;
}

export async function verifyPackagedOssRuntimeIfPresent(app, architecture, signingMode, { run = runBounded } = {}) {
  const runtimeDir = path.join(app, 'Contents', 'Resources', 'oss-runtime');
  const meta = await lstat(runtimeDir).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!meta) return false;
  if (meta.isSymbolicLink() || !meta.isDirectory()) {
    throw new Error(`Expected ordinary directory at ${runtimeDir}`);
  }

  const requiredExecutables = [
    path.join(runtimeDir, 'bin', 'exec-api'),
    ...REQUIRED_PG_BINARIES.map((bin) => path.join(runtimeDir, 'postgres', 'bin', bin)),
  ];
  for (const executable of requiredExecutables) {
    const binMeta = await lstat(executable);
    if (!binMeta.isFile() || binMeta.isSymbolicLink()) {
      throw new Error(`Expected regular OSS runtime executable at ${executable}`);
    }
    await access(executable, 0o1);
  }
  for (const rel of REQUIRED_PG_SHARE_FILES) {
    const shareFile = path.join(runtimeDir, 'postgres', 'share', 'postgresql', rel);
    const shareMeta = await lstat(shareFile);
    if (!shareMeta.isFile() || shareMeta.isSymbolicLink()) {
      throw new Error(`Missing required OSS PostgreSQL bootstrap share file: ${shareFile}`);
    }
  }

  await verifyRelocatedRuntimeMachOs(runtimeDir, { run });
  const machos = await listOssRuntimeMachOs(runtimeDir);
  let expectedTeam = null;
  if (signingMode === 'release') {
    const { stdout, stderr } = await run('/usr/bin/codesign', ['--display', '--verbose=4', app], { timeout: 10_000 });
    expectedTeam = parseCodesignDisplay(`${stdout}\n${stderr}`).teamIdentifier;
  }

  for (const macho of machos) {
    const { stdout: archOut } = await run('/usr/bin/lipo', ['-archs', macho], { timeout: 10_000 });
    if (!archOut.trim().split(/\s+/).includes(architecture)) {
      throw new Error(`${macho} does not contain the ${architecture} architecture.`);
    }
    if (signingMode !== 'none') {
      await run('/usr/bin/codesign', ['--verify', '--strict', '--verbose=2', macho], { timeout: 15_000 });
      const { stdout, stderr } = await run('/usr/bin/codesign', ['--display', '--verbose=4', macho], { timeout: 10_000 });
      const display = parseCodesignDisplay(`${stdout}\n${stderr}`);
      const team = validateExecutableSigningPolicy(display, {
        expectedIdentifier: ossMachOIdentifier(runtimeDir, macho),
        mode: signingMode,
        requireHardenedRuntime: true,
        expectedTeam,
      });
      if (signingMode === 'release' && team && !expectedTeam) expectedTeam = team;
    }
  }
  return true;
}
