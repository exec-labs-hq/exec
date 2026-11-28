import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { buildProductOrbitGlb } from './motion3d-glb-fixture.mjs';
import { buildPresetsManifest } from './motion3d-presets.mjs';
import { buildMotion3DRealmHtml } from './motion3d-runtime-source.mjs';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const SCRIPT_DIR = dirname(SCRIPT_PATH);
const REPO_ROOT = resolve(SCRIPT_DIR, '..', '..', '..');
const DEFAULT_OUT_DIR = join(REPO_ROOT, '.cache', 'motion3d-component', 'motion3d-v1');

export const MOTION3D_COMPONENT_FORMAT = 'exec-motion3d-component';
export const MOTION3D_COMPONENT_VERSION = 1;
export const MOTION3D_COMPONENT_ABI = 'motion3d-v1';
/** Release verifier key. Its seed lives only in release CI (`MOTION3D_SIGNING_SEED_HEX`); it is never committed. */
export const MOTION3D_RELEASE_PUBLIC_KEY_HEX = '91cf8bc353044f9b6e9f5c72ef35f264db52606cb70cf8f0068f2cc12429719f';
/** Dev key: its seed is public by design and only debug and test builds of the app trust it. */
export const MOTION3D_DEV_PUBLIC_KEY_HEX = 'c6936d65d8f445aed0861be45cb1fbbaade9b2aed7abb50ff503ca1da3d780c1';
const DEV_SEED_HEX = createHash('sha256').update('exec-motion3d-dev-signing-key-v1').digest('hex');

const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const THREE_PIN = '0.170.0';

function parseCliArgs(argv) {
  let outDir = DEFAULT_OUT_DIR, devSign = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--out-dir') {
      const next = argv[i + 1];
      if (!next) throw new Error('Missing value for --out-dir');
      outDir = resolve(next);
      i += 1;
    } else if (arg === '--dev-sign') devSign = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return { outDir, devSign };
}

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function writeFileAtomic(targetPath, bytes) {
  mkdirSync(dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.tmp.${process.pid}`;
  writeFileSync(tmpPath, bytes);
  renameSync(tmpPath, targetPath);
}

export function buildCanonicalManifestPayload({ abi, files, format, version }) {
  const sortedFiles = {};
  for (const name of Object.keys(files).sort()) {
    const entry = files[name];
    sortedFiles[name] = {
      bytes: entry.bytes,
      sha256: entry.sha256,
    };
  }
  return JSON.stringify({
    abi,
    files: sortedFiles,
    format,
    version,
  });
}

/** Signs with an explicit key. Release signing needs the CI seed; `--dev-sign` uses the public dev key. */
export function signCanonicalManifestPayload(canonicalPayloadUtf8, { seedHex, publicKeyHex }) {
  if (!/^[0-9a-f]{64}$/.test(seedHex || '')) throw new Error('Signing seed must be 64 lowercase hex characters.');
  const privKey = createPrivateKey({ key: Buffer.concat([ED25519_PKCS8_PREFIX, Buffer.from(seedHex, 'hex')]), format: 'der', type: 'pkcs8' });
  const derivedPubHex = createPublicKey(privKey).export({ format: 'der', type: 'spki' }).subarray(ED25519_SPKI_PREFIX.length).toString('hex');
  if (derivedPubHex !== publicKeyHex) throw new Error('Signing seed does not match the pinned verifier key.');
  const payloadBuf = Buffer.from(canonicalPayloadUtf8, 'utf8');
  const sigBuf = sign(null, payloadBuf, privKey);
  const pinned = createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(publicKeyHex, 'hex')]), format: 'der', type: 'spki' });
  if (!verify(null, payloadBuf, pinned, sigBuf)) throw new Error('Ed25519 self-verification failed for motion3d component manifest.');
  return sigBuf.toString('hex');
}

function resolveSigning(devSign) {
  if (devSign) {
    if (process.env.EXEC_RELEASE_SIGNING === '1' || process.env.GITHUB_WORKFLOW === 'motion3d-component-release') {
      throw new Error('--dev-sign is refused during release signing; sign with MOTION3D_SIGNING_SEED_HEX.');
    }
    return { seedHex: DEV_SEED_HEX, publicKeyHex: MOTION3D_DEV_PUBLIC_KEY_HEX };
  }
  const seedHex = process.env.MOTION3D_SIGNING_SEED_HEX;
  if (!seedHex) throw new Error('Set MOTION3D_SIGNING_SEED_HEX (release CI secret) or pass --dev-sign for a local debug component.');
  return { seedHex, publicKeyHex: MOTION3D_RELEASE_PUBLIC_KEY_HEX };
}

async function bundleEntry(esbuild, entry) {
  const res = await esbuild.build({
    entryPoints: [entry], bundle: true, write: false, format: 'iife', minify: true, target: 'safari16',
    legalComments: 'none', logLevel: 'silent', loader: { '.ts': 'ts' },
  });
  const out = res.outputFiles && res.outputFiles[0];
  if (!out) throw new Error(`esbuild produced no output for ${entry}`);
  return Buffer.from(out.contents);
}

export async function buildMotion3DComponent(options = {}) {
  const outDir = resolve(options.outDir || DEFAULT_OUT_DIR);
  const signing = resolveSigning(Boolean(options.devSign));
  const req = createRequire(import.meta.url);
  const esbuild = req('esbuild');
  const threeRoot = resolve(dirname(req.resolve('three')), '..');
  const threePkg = JSON.parse(readFileSync(join(threeRoot, 'package.json'), 'utf8'));
  if (threePkg.version !== THREE_PIN) throw new Error(`Expected three@${THREE_PIN} (pinned in packages/editor), found ${threePkg.version}.`);

  const runtimeBuf = await bundleEntry(esbuild, join(SCRIPT_DIR, 'motion3d-runtime', 'entry.js'));
  const bridgeBuf = await bundleEntry(esbuild, join(SCRIPT_DIR, 'motion3d-bridge', 'bridge.js'));
  const realmHtmlBuf = Buffer.from(buildMotion3DRealmHtml(), 'utf8');
  const presetsBuf = Buffer.from(`${JSON.stringify(buildPresetsManifest(), null, 2)}\n`, 'utf8');
  const glbBuf = buildProductOrbitGlb();
  const threeLicense = readFileSync(join(threeRoot, 'LICENSE'), 'utf8').trim();
  const licenseBuf = Buffer.from(
    [
      'Exec Motion 3D Component (motion3d-v1)',
      '',
      'Includes Three.js (MIT License):',
      '',
      threeLicense,
      '',
    ].join('\n'),
    'utf8',
  );

  const rawFiles = {
    'LICENSE.txt': licenseBuf,
    'motion3d-host-bridge.js': bridgeBuf,
    'motion3d-realm.html': realmHtmlBuf,
    'motion3d-runtime.iife.js': runtimeBuf,
    'presets.json': presetsBuf,
    'product-orbit.glb': glbBuf,
  };

  const filesMeta = {};
  for (const name of Object.keys(rawFiles).sort()) {
    const buf = rawFiles[name];
    writeFileAtomic(join(outDir, name), buf);
    filesMeta[name] = {
      bytes: buf.byteLength,
      sha256: sha256Hex(buf),
    };
  }

  const baseManifest = {
    abi: MOTION3D_COMPONENT_ABI,
    files: filesMeta,
    format: MOTION3D_COMPONENT_FORMAT,
    version: MOTION3D_COMPONENT_VERSION,
  };
  const canonicalPayload = buildCanonicalManifestPayload(baseManifest);
  const signature = signCanonicalManifestPayload(canonicalPayload, signing);
  const manifest = {
    format: MOTION3D_COMPONENT_FORMAT,
    version: MOTION3D_COMPONENT_VERSION,
    abi: MOTION3D_COMPONENT_ABI,
    files: filesMeta,
    signature,
  };
  writeFileAtomic(join(outDir, 'manifest.json'), Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8'));
  return { outDir, manifest };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const cliOpts = parseCliArgs(process.argv.slice(2));
  await buildMotion3DComponent(cliOpts);
}
