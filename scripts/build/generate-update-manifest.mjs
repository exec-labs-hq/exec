#!/usr/bin/env node
import { execFile as execFileCallback } from 'node:child_process';
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto';
import { lstat, mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const BASE64_STRICT_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const VERSION_RE = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const PLATFORM_KEY_RE = /^[a-z0-9_]+-[a-z0-9_]+$/;
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const VALUE_FLAGS = Object.freeze({
  '--app': 'appPath', '--out-dir': 'outDir', '--tauri-conf': 'tauriConfPath',
  '--version': 'version', '--arch': 'arch', '--asset-base-url': 'assetBaseUrl',
  '--notes': 'notes', '--pub-date': 'pubDate', '--private-key-b64': 'privateKeyBase64',
});

function decodeStrictBase64(input, label) {
  if (typeof input !== 'string') throw new Error(`Invalid ${label}: expected base64 string.`);
  const trimmed = input.trim();
  if (!trimmed || !BASE64_STRICT_RE.test(trimmed)) throw new Error(`Invalid ${label}: malformed base64.`);
  const decoded = Buffer.from(trimmed, 'base64');
  if (decoded.toString('base64') !== trimmed) throw new Error(`Invalid ${label}: non-canonical base64.`);
  return decoded;
}

export function canonicalUpdatePayload({ version, platformKey, sha256, size }) {
  if (typeof version !== 'string' || !VERSION_RE.test(version)) throw new Error('Invalid update version.');
  if (typeof platformKey !== 'string' || !PLATFORM_KEY_RE.test(platformKey)) throw new Error('Invalid platform key.');
  if (typeof sha256 !== 'string' || !/^[0-9a-fA-F]{64}$/.test(sha256)) throw new Error('Invalid SHA-256 digest.');
  if (!Number.isSafeInteger(size) || size <= 0) throw new Error('Invalid archive byte size.');
  return `exec-update-v1\n${version}\n${platformKey}\n${sha256.toLowerCase()}\n${size}`;
}

export function loadEd25519KeyPairFromBase64(secretB64) {
  const raw = decodeStrictBase64(secretB64, 'Ed25519 signing key');
  let seed = raw;
  let pkcs8Der = raw;
  if (raw.length === 32) {
    pkcs8Der = Buffer.concat([ED25519_PKCS8_PREFIX, raw]);
  } else if (raw.length === 48) {
    if (!raw.subarray(0, ED25519_PKCS8_PREFIX.length).equals(ED25519_PKCS8_PREFIX)) {
      throw new Error('Invalid Ed25519 PKCS#8 DER prefix.');
    }
    seed = raw.subarray(ED25519_PKCS8_PREFIX.length);
  } else {
    throw new Error('Ed25519 signing key must be a 32-byte seed or 48-byte PKCS#8 DER key.');
  }
  const privateKey = createPrivateKey({ key: pkcs8Der, format: 'der', type: 'pkcs8' });
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('Loaded private key is not Ed25519.');
  const publicKey = createPublicKey(privateKey);
  const spkiDer = publicKey.export({ format: 'der', type: 'spki' });
  if (spkiDer.length !== 44 || !spkiDer.subarray(0, ED25519_SPKI_PREFIX.length).equals(ED25519_SPKI_PREFIX)) {
    throw new Error('Unexpected Ed25519 SPKI DER encoding.');
  }
  return { privateKey, publicKey, privateKeyBase64: seed.toString('base64'), publicKeyBase64: spkiDer.subarray(-32).toString('base64') };
}

export function generateEd25519UpdateKeyPair() {
  const { privateKey } = generateKeyPairSync('ed25519');
  const loaded = loadEd25519KeyPairFromBase64(privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'));
  return { privateKeyBase64: loaded.privateKeyBase64, publicKeyBase64: loaded.publicKeyBase64 };
}

export function derivePublicKeyFromEnv(envName, environment = process.env) {
  if (typeof envName !== 'string' || !ENV_KEY_RE.test(envName)) throw new Error('Invalid env var name.');
  const raw = (environment[envName] ?? '').trim();
  return raw ? loadEd25519KeyPairFromBase64(raw).publicKeyBase64 : '';
}

export function signUpdatePayload(payload, privateKey) {
  const signature = sign(null, Buffer.from(payload, 'utf8'), privateKey);
  if (signature.length !== 64) throw new Error('Unexpected Ed25519 signature byte length.');
  return signature.toString('base64');
}

export function verifyUpdatePayloadSignature(payload, signatureBase64, publicKeyBase64) {
  const rawPublic = decodeStrictBase64(publicKeyBase64, 'Ed25519 public key');
  if (rawPublic.length !== 32) throw new Error('Ed25519 public key must be 32 raw bytes.');
  const rawSignature = decodeStrictBase64(signatureBase64, 'Ed25519 signature');
  if (rawSignature.length !== 64) throw new Error('Ed25519 signature must be 64 raw bytes.');
  const publicKey = createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, rawPublic]), format: 'der', type: 'spki' });
  return verify(null, Buffer.from(payload, 'utf8'), publicKey, rawSignature);
}

export function normalizeUpdateArch(rawArch = os.machine()) {
  const trimmed = String(rawArch ?? '').trim();
  if (trimmed === 'arm64' || trimmed === 'aarch64') return { archSuffix: 'aarch64', platformKey: 'darwin-aarch64' };
  if (trimmed === 'x86_64' || trimmed === 'x64') return { archSuffix: 'x86_64', platformKey: 'darwin-x86_64' };
  throw new Error('Unsupported macOS update architecture.');
}

export function normalizeAssetBaseUrl(rawUrl, environment = process.env) {
  let parsed;
  try { parsed = new URL(String(rawUrl ?? '').trim()); } catch { throw new Error('Invalid update asset base URL.'); }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('Update asset base URL must not contain credentials, query, or hash.');
  }
  const allowLoopback = parsed.protocol === 'http:'
    && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')
    && environment.EXEC_ALLOW_LOOPBACK_UPDATE_FEED === '1';
  if (parsed.protocol !== 'https:' && !allowLoopback) throw new Error('Update asset base URL must use https://.');
  return parsed.toString().replace(/\/+$/, '');
}

function runDitto(args, timeout = 300_000) {
  return new Promise((resolvePromise, rejectPromise) => {
    execFileCallback('/usr/bin/ditto', args, { timeout, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) rejectPromise(new Error(`ditto exited with code ${error.code ?? 'unknown'}.`));
      else resolvePromise({ stdout, stderr });
    });
  });
}

async function writeAtomically(finalPath, produceTemp) {
  const tmpPath = path.join(path.dirname(finalPath), `.${path.basename(finalPath)}.${process.pid}.${randomUUID()}.tmp`);
  try {
    await produceTemp(tmpPath);
    await rename(tmpPath, finalPath);
  } catch (error) {
    await rm(tmpPath, { force: true });
    throw error;
  }
}

export async function extractAppZip(zipPath, destinationDir) {
  await mkdir(destinationDir, { recursive: true });
  await runDitto(['-x', '-k', zipPath, destinationDir]);
}

export async function sha256AndSize(filePath) {
  const meta = await lstat(filePath);
  if (!meta.isFile() || meta.isSymbolicLink()) throw new Error('Expected regular file for SHA-256 calculation.');
  const handle = await open(filePath, 'r');
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(64 * 1024);
  let size = 0;
  try {
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
      size += bytesRead;
    }
  } finally {
    await handle.close();
  }
  if (size <= 0 || size !== meta.size) throw new Error('Archive size changed during SHA-256 digest.');
  return { sha256: hash.digest('hex'), size };
}

export async function generateUpdateArtifacts(options, environment = process.env) {
  const appPath = path.resolve(String(options.appPath ?? ''));
  const outDir = path.resolve(String(options.outDir ?? ''));
  if (!appPath.endsWith('.app')) throw new Error('Expected --app path ending in .app.');
  const appMeta = await lstat(appPath);
  if (!appMeta.isDirectory() || appMeta.isSymbolicLink()) throw new Error('Expected non-symlink .app bundle directory.');
  const rawVersion = String(options.version ?? '').trim();
  const version = rawVersion || String(JSON.parse(await readFile(path.resolve(String(options.tauriConfPath ?? '')), 'utf8')).version ?? '').trim();
  if (!VERSION_RE.test(version)) throw new Error('Invalid or missing application version.');
  const { archSuffix, platformKey } = normalizeUpdateArch(options.arch ?? os.machine());

  const requireReleaseKey = Boolean(options.requireReleaseKey)
    || (environment.EXEC_REQUIRE_SIGNING === '1' && environment.EXEC_REQUIRE_UPDATE_KEY === '1');
  const rawSecret = (options.privateKeyBase64 ?? environment.EXEC_UPDATE_SIGNING_KEY ?? '').trim();
  let keyPair = null;
  if (rawSecret) keyPair = loadEd25519KeyPairFromBase64(rawSecret);
  else if (requireReleaseKey) throw new Error('Release update signing key is required.');
  else if (options.ephemeralLocalKey) keyPair = loadEd25519KeyPairFromBase64(generateEd25519UpdateKeyPair().privateKeyBase64);

  const baseUrl = normalizeAssetBaseUrl(
    options.assetBaseUrl ?? environment.EXEC_UPDATE_ASSET_BASE_URL ?? `https://releases.exec.so/desktop/v${version}`,
    environment,
  );
  await mkdir(outDir, { recursive: true });
  const zipName = `Exec_${version}_${archSuffix}.app.zip`;
  const zipPath = path.join(outDir, zipName);
  await writeAtomically(zipPath, (tmpZip) => runDitto(['-c', '-k', '--sequesterRsrc', '--keepParent', appPath, tmpZip]));

  const { sha256, size } = await sha256AndSize(zipPath);
  const manifestPath = path.join(outDir, 'latest.json');
  if (!keyPair) {
    await rm(manifestPath, { force: true });
    return { zipPath, sha256, size, manifestPath: null, manifest: null, publicKeyBase64: null };
  }

  const payload = canonicalUpdatePayload({ version, platformKey, sha256, size });
  const signature = signUpdatePayload(payload, keyPair.privateKey);
  if (!verifyUpdatePayloadSignature(payload, signature, keyPair.publicKeyBase64)) {
    throw new Error('Generated Ed25519 update signature failed self-verification.');
  }
  const manifest = {
    schemaVersion: 1, version, pubDate: options.pubDate ?? new Date().toISOString(),
    notes: (options.notes ?? environment.EXEC_UPDATE_NOTES ?? '').trim() || null,
    platforms: { [platformKey]: { url: `${baseUrl}/${zipName}`, sha256, size, signature } },
  };
  await writeAtomically(manifestPath, (tmpManifest) => writeFile(tmpManifest, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8'));
  return { zipPath, sha256, size, manifestPath, manifest, publicKeyBase64: keyPair.publicKeyBase64 };
}

export function parseUpdateManifestArgs(argv) {
  if (argv[0] === '--generate-keypair' && argv.length === 1) return { mode: 'generate-keypair' };
  if (argv[0] === '--derive-public-key-env') {
    if (!argv[1] || argv.length !== 2) throw new Error('Usage: --derive-public-key-env <ENV_NAME>');
    return { mode: 'derive-public-key-env', envName: argv[1] };
  }
  const opts = { mode: 'package', requireReleaseKey: false, ephemeralLocalKey: false };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--require-release-key') opts.requireReleaseKey = true;
    else if (flag === '--ephemeral-local-key' || flag === '--allow-ephemeral-local-key') opts.ephemeralLocalKey = true;
    else if (Object.hasOwn(VALUE_FLAGS, flag) && argv[i + 1] !== undefined) opts[VALUE_FLAGS[flag]] = argv[++i];
    else throw new Error(`Unknown or incomplete generate-update-manifest flag: ${flag}`);
  }
  if (!opts.appPath || !opts.outDir || (!opts.version && !opts.tauriConfPath)) {
    throw new Error('Usage: generate-update-manifest.mjs --app <Exec.app> --out-dir <dir> (--tauri-conf <file> | --version <ver>)');
  }
  return opts;
}

export async function runUpdateManifestCli(argv, environment = process.env, stdout = process.stdout) {
  const parsed = parseUpdateManifestArgs(argv);
  if (parsed.mode === 'generate-keypair') stdout.write(`${JSON.stringify(generateEd25519UpdateKeyPair(), null, 2)}\n`);
  else if (parsed.mode === 'derive-public-key-env') stdout.write(derivePublicKeyFromEnv(parsed.envName, environment));
  else await generateUpdateArtifacts(parsed, environment);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  runUpdateManifestCli(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
