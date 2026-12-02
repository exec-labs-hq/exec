#!/usr/bin/env node
import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  canonicalUpdatePayload,
  derivePublicKeyFromEnv,
  normalizeUpdateArch,
  sha256AndSize,
  verifyUpdatePayloadSignature,
} from '../build/generate-update-manifest.mjs';

const STRICT_RELEASE_VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const GITHUB_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const CLI_VALUE_FLAGS = Object.freeze({
  '--out-dir': 'outDir',
  '--version': 'version',
  '--arch': 'arch',
  '--repo': 'repo',
  '--signing-key-env': 'signingKeyEnv',
});

async function assertNonEmptyRegularFile(filePath, label) {
  let meta;
  try {
    meta = await lstat(filePath);
  } catch (error) {
    throw new Error(`Missing required release artifact (${label}) at ${filePath}: ${error.message}`, {
      cause: error,
    });
  }
  if (!meta.isFile() || meta.isSymbolicLink()) {
    throw new Error(`Release artifact (${label}) must be a regular non-symlink file: ${filePath}`);
  }
  if (meta.size <= 0) {
    throw new Error(`Release artifact (${label}) must not be empty: ${filePath}`);
  }
  return meta.size;
}

export async function verifyReleaseArtifacts(
  { outDir, version, arch, repo, signingKeyEnv = 'EXEC_UPDATE_SIGNING_KEY' },
  environment = process.env,
) {
  const rawOutDir = String(outDir ?? '').trim();
  if (!rawOutDir) throw new Error('Expected non-empty --out-dir directory path.');
  const resolvedOutDir = path.resolve(rawOutDir);

  const expectedVersion = String(version ?? '').trim();
  if (!STRICT_RELEASE_VERSION_RE.test(expectedVersion)) {
    throw new Error(`Expected strict X.Y.Z release version, received "${expectedVersion}".`);
  }

  const normalizedRepo = String(repo ?? '').trim();
  if (!GITHUB_REPO_RE.test(normalizedRepo)) {
    throw new Error(`Expected GitHub repository in owner/repo format, received "${normalizedRepo}".`);
  }

  const { archSuffix, platformKey } = normalizeUpdateArch(arch);
  const dmgName = `Exec_${expectedVersion}_${archSuffix}.dmg`;
  const zipName = `Exec_${expectedVersion}_${archSuffix}.app.zip`;
  const manifestName = 'latest.json';
  const dsymsName = `Exec_${expectedVersion}_${archSuffix}.dsyms.zip`;

  const dmgPath = path.join(resolvedOutDir, dmgName);
  const zipPath = path.join(resolvedOutDir, zipName);
  const manifestPath = path.join(resolvedOutDir, manifestName);
  const dsymsPath = path.join(resolvedOutDir, dsymsName);

  await assertNonEmptyRegularFile(dmgPath, dmgName);
  await assertNonEmptyRegularFile(zipPath, zipName);
  await assertNonEmptyRegularFile(manifestPath, manifestName);
  await assertNonEmptyRegularFile(dsymsPath, dsymsName);

  let manifest;
  try {
    manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  } catch (error) {
    throw new Error(`Failed to parse ${manifestName}: ${error.message}`, { cause: error });
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error(`${manifestName} must contain a JSON object.`);
  }
  if (manifest.schemaVersion !== 1) {
    throw new Error(`Expected ${manifestName} schemaVersion === 1, received ${String(manifest.schemaVersion)}.`);
  }
  if (manifest.version !== expectedVersion) {
    throw new Error(`Expected ${manifestName} version "${expectedVersion}", received "${String(manifest.version)}".`);
  }
  const entry = manifest.platforms?.[platformKey];
  if (!entry || typeof entry !== 'object') {
    throw new Error(`Missing platform "${platformKey}" entry in ${manifestName}.`);
  }

  const expectedUrl = `https://github.com/${normalizedRepo}/releases/download/v${expectedVersion}/${zipName}`;
  if (entry.url !== expectedUrl) {
    throw new Error(`Expected ${manifestName} download URL "${expectedUrl}", received "${String(entry.url)}".`);
  }

  const { sha256, size } = await sha256AndSize(zipPath);
  if (entry.sha256 !== sha256) {
    throw new Error(`SHA-256 mismatch for ${zipName}: manifest=${String(entry.sha256)} actual=${sha256}.`);
  }
  if (entry.size !== size) {
    throw new Error(`Byte size mismatch for ${zipName}: manifest=${String(entry.size)} actual=${size}.`);
  }

  const publicKeyBase64 = derivePublicKeyFromEnv(signingKeyEnv, environment);
  if (!publicKeyBase64) {
    throw new Error(`Missing release update signing key in environment variable ${signingKeyEnv}.`);
  }
  if (typeof entry.signature !== 'string' || entry.signature.trim().length === 0) {
    throw new Error(`Missing Ed25519 signature for ${platformKey} in ${manifestName}.`);
  }
  const payload = canonicalUpdatePayload({ version: expectedVersion, platformKey, sha256, size });
  if (verifyUpdatePayloadSignature(payload, entry.signature, publicKeyBase64) !== true) {
    throw new Error(`Ed25519 signature verification failed for ${zipName} against ${signingKeyEnv}.`);
  }

  return {
    version: expectedVersion,
    archSuffix,
    platformKey,
    repo: normalizedRepo,
    url: expectedUrl,
    sha256,
    size,
    publicKeyBase64,
    artifacts: [dmgName, zipName, manifestName, dsymsName],
  };
}

export function parseVerifyReleaseArgs(argv) {
  const opts = { signingKeyEnv: 'EXEC_UPDATE_SIGNING_KEY' };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const key = CLI_VALUE_FLAGS[flag];
    if (!key || argv[i + 1] === undefined) {
      throw new Error(`Unknown or incomplete verify-release-artifacts flag: ${flag}`);
    }
    opts[key] = argv[++i];
  }
  if (!opts.outDir || !opts.version || !opts.arch || !opts.repo) {
    throw new Error(
      'Usage: verify-release-artifacts.mjs --out-dir <dir> --version <ver> --arch <arch> --repo <owner/repo>',
    );
  }
  return opts;
}

export async function runVerifyReleaseCli(argv, environment = process.env, stdout = process.stdout) {
  const opts = parseVerifyReleaseArgs(argv);
  const verified = await verifyReleaseArtifacts(opts, environment);
  stdout.write(
    `Verified release v${verified.version} (${verified.platformKey}): ${verified.artifacts.join(', ')}\n`,
  );
  return verified;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  runVerifyReleaseCli(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
