import { readFileSync } from 'node:fs';

const { version: RELEASE_POSTGRES_VERSION } =
  JSON.parse(readFileSync(new URL('./oss-postgres-pin.json', import.meta.url), 'utf8'));

export function requireReleasePostgresVersion(version) {
  if (version !== RELEASE_POSTGRES_VERSION) {
    throw new Error(`Expected PostgreSQL ${RELEASE_POSTGRES_VERSION} for distribution, got ${version}. Set EXEC_OSS_POSTGRES_PREFIX to the pinned installation.`);
  }
}

export function machODeploymentVersions(output) {
  return output.split(/^Load command \d+$/m).flatMap((block) => {
    if (!/^\s*cmd LC_(?:BUILD_VERSION|VERSION_MIN_MACOSX)$/m.test(block)) return [];
    const match = /^\s*(?:minos|version)\s+([0-9]+(?:\.[0-9]+){0,2})\s*$/m.exec(block);
    return match ? [match[1]] : [];
  });
}

export function verifyMachODeploymentTarget(output, target, binary) {
  const versionParts = (version) => version.split('.').map(Number);
  const targetParts = versionParts(target);
  const versions = machODeploymentVersions(output);
  for (const version of versions) {
    const parts = versionParts(version);
    const firstDifference = [0, 1, 2].map((i) => (parts[i] ?? 0) - (targetParts[i] ?? 0)).find(Boolean);
    if (firstDifference > 0) throw new Error(`${binary} requires macOS ${version} but Exec supports ${target}.`);
  }
  if (versions.length === 0) throw new Error(`Missing macOS deployment version for ${binary}.`);
}
