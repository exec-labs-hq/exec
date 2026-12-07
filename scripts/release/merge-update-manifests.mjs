#!/usr/bin/env node
// Combines the per-architecture latest.json files into the one manifest the app downloads.
// Every platform entry is already signed over (version, platform, sha256, size), so merging never re-signs.
// Each entry is re-verified here, so a truncated, mismatched, or unsigned entry never reaches a release.
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { canonicalUpdatePayload, normalizeUpdateArch, verifyUpdatePayloadSignature } from '../build/generate-update-manifest.mjs';

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function fail(message) {
  throw new Error(`merge-update-manifests: ${message}`);
}

export function mergeUpdateManifests(manifests, { version, repo, publicKeyBase64, requiredArchs }) {
  if (!VERSION_RE.test(String(version))) fail(`invalid version "${version}"`);
  if (!REPO_RE.test(String(repo))) fail(`invalid repository "${repo}"`);
  if (!publicKeyBase64) fail('a public key is required to verify every entry');
  const required = requiredArchs.map((arch) => normalizeUpdateArch(arch));
  const platforms = {};
  let pubDate = null;
  let notes = null;

  for (const manifest of manifests) {
    if (!manifest || typeof manifest !== 'object' || manifest.schemaVersion !== 1) fail('every input must be a schemaVersion 1 object');
    if (manifest.version !== version) fail(`input version "${manifest.version}" does not match ${version}`);
    const keys = Object.keys(manifest.platforms ?? {});
    if (keys.length !== 1) fail(`each input must describe exactly one platform, found ${keys.length}`);
    const [platformKey] = keys;
    if (Object.hasOwn(platforms, platformKey)) fail(`platform ${platformKey} appears twice`);
    const entry = manifest.platforms[platformKey];
    const match = required.find((item) => item.platformKey === platformKey);
    if (!match) fail(`unexpected platform ${platformKey}`);
    const expectedUrl = `https://github.com/${repo}/releases/download/v${version}/Exec_${version}_${match.archSuffix}.app.zip`;
    if (entry.url !== expectedUrl) fail(`${platformKey} url must be ${expectedUrl}`);
    const payload = canonicalUpdatePayload({ version, platformKey, sha256: entry.sha256, size: entry.size });
    if (verifyUpdatePayloadSignature(payload, entry.signature, publicKeyBase64) !== true) {
      fail(`${platformKey} signature does not verify against the release key`);
    }
    platforms[platformKey] = entry;
    if (typeof manifest.pubDate === 'string' && (!pubDate || manifest.pubDate > pubDate)) pubDate = manifest.pubDate;
    notes ??= manifest.notes ?? null;
  }

  for (const { platformKey } of required) {
    if (!Object.hasOwn(platforms, platformKey)) fail(`missing platform ${platformKey}`);
  }
  const ordered = Object.fromEntries(Object.keys(platforms).sort().map((key) => [key, platforms[key]]));
  return { schemaVersion: 1, version, pubDate, notes, platforms: ordered };
}

export function parseMergeArgs(argv) {
  const options = { inputs: [], archs: [] };
  const values = { '--out': 'out', '--version': 'version', '--repo': 'repo', '--public-key': 'publicKey' };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--arch' && argv[i + 1]) options.archs.push(argv[++i]);
    else if (Object.hasOwn(values, flag) && argv[i + 1]) options[values[flag]] = argv[++i];
    else if (!flag.startsWith('--')) options.inputs.push(flag);
    else fail(`unknown or incomplete flag ${flag}`);
  }
  if (!options.out || !options.version || !options.repo || !options.publicKey || !options.archs.length || !options.inputs.length) {
    fail('usage: --out <file> --version <X.Y.Z> --repo <owner/repo> --public-key <b64> --arch <arch> [--arch ...] <latest.json> [...]');
  }
  return options;
}

export async function runMergeCli(argv) {
  const options = parseMergeArgs(argv);
  const manifests = await Promise.all(options.inputs.map(async (file) => JSON.parse(await readFile(file, 'utf8'))));
  const merged = mergeUpdateManifests(manifests, {
    version: options.version, repo: options.repo, publicKeyBase64: options.publicKey, requiredArchs: options.archs,
  });
  await writeFile(options.out, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
  return merged;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  runMergeCli(process.argv.slice(2)).then(
    (merged) => process.stdout.write(`Merged ${Object.keys(merged.platforms).join(', ')} for v${merged.version}\n`),
    (error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; },
  );
}
