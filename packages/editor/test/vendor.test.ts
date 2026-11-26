import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { EXEC_VIDEO_PACKAGE, EXEC_VIDEO_VERSION } from '../src/index.js';

interface VendorLockEntry {
  file: string;
  source: string;
  version: string;
  sha256: string;
  license: string;
}

interface VendorLockFile {
  files: VendorLockEntry[];
}

const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));
const LOCK_PATH = join(PACKAGE_ROOT, 'vendor.lock.json');
const VENDOR_DIR = join(PACKAGE_ROOT, 'vendor');
const UPSTREAM_PATH = join(PACKAGE_ROOT, 'UPSTREAM.md');
const VENDOR_SCRIPT = join(PACKAGE_ROOT, 'scripts', 'vendor.mjs');

const REQUIRED_RUNTIMES = [
  { file: 'vendor/hf-runtime.iife.js', pkg: '@hyperframes/core', version: '0.9.46' },
  { file: 'vendor/gsap.min.js', pkg: 'gsap', version: '3.15.0' },
  { file: 'vendor/player.js', pkg: '@hyperframes/player', version: '0.9.46' },
] as const;

function sha256Hex(filePath: string): string {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function readLock(): VendorLockFile {
  assert.ok(existsSync(LOCK_PATH), 'packages/editor/vendor.lock.json must exist');
  const parsed = JSON.parse(readFileSync(LOCK_PATH, 'utf8')) as VendorLockFile;
  assert.ok(Array.isArray(parsed.files), 'vendor.lock.json must contain a files array');
  return parsed;
}

test('package exports its sentinel metadata without runtime side effects', () => {
  assert.equal(EXEC_VIDEO_PACKAGE, 'exec-video');
  assert.equal(EXEC_VIDEO_VERSION, '0.0.1');
});

test('vendor.lock.json lists all pinned runtimes and every vendored file matches its sha256', () => {
  const lock = readLock();
  const byFile = new Map(lock.files.map((entry) => [entry.file, entry]));

  for (const required of REQUIRED_RUNTIMES) {
    const entry = byFile.get(required.file);
    assert.ok(entry, `Missing required vendor entry: ${required.file}`);
    assert.equal(entry.version, required.version, `Unexpected version for ${required.file}`);
    assert.ok(
      entry.source.startsWith(`${required.pkg}/`),
      `Source path for ${required.file} must start with ${required.pkg}/ (got ${entry.source})`,
    );
    assert.match(entry.sha256, /^[0-9a-f]{64}$/u, `Invalid sha256 for ${required.file}`);
    assert.ok(entry.license.trim().length > 0, `Missing license for ${required.file}`);
  }

  assert.ok(existsSync(VENDOR_DIR), 'packages/editor/vendor/ directory must exist');
  const actualVendorFiles = readdirSync(VENDOR_DIR)
    .filter((name) => !name.startsWith('.'))
    .map((name) => `vendor/${name}`)
    .sort();
  const lockedVendorFiles = lock.files.map((entry) => entry.file).sort();
  assert.deepEqual(actualVendorFiles, lockedVendorFiles, 'vendor/ directory must match vendor.lock.json');

  for (const entry of lock.files) {
    assert.ok(entry.file.startsWith('vendor/'), `Locked file must stay under vendor/: ${entry.file}`);
    const fullPath = resolve(PACKAGE_ROOT, entry.file);
    assert.ok(fullPath.startsWith(`${VENDOR_DIR}/`), `Path traversal refused: ${entry.file}`);
    assert.ok(existsSync(fullPath), `Missing vendored file: ${entry.file}`);
    assert.equal(sha256Hex(fullPath), entry.sha256, `SHA-256 mismatch for ${entry.file}`);
  }
});

test('vendored gsap.min.js preserves the original GreenSock license header', () => {
  const gsapPath = join(VENDOR_DIR, 'gsap.min.js');
  assert.ok(existsSync(gsapPath), 'vendor/gsap.min.js must exist');
  const header = readFileSync(gsapPath, 'utf8').slice(0, 400);
  assert.match(header, /GSAP 3\.15\.0/u);
  assert.match(header, /@license Copyright/u);
  assert.match(header, /https:\/\/gsap\.com\/standard-license\./u);
});

test('UPSTREAM.md documents every vendored runtime file and its exact source path', () => {
  assert.ok(existsSync(UPSTREAM_PATH), 'packages/editor/UPSTREAM.md must exist');
  const upstream = readFileSync(UPSTREAM_PATH, 'utf8');
  const lock = readLock();
  for (const entry of lock.files) {
    assert.ok(upstream.includes(entry.file), `UPSTREAM.md must mention ${entry.file}`);
    assert.ok(upstream.includes(entry.source), `UPSTREAM.md must mention ${entry.source}`);
    assert.ok(upstream.includes(entry.version), `UPSTREAM.md must mention version ${entry.version}`);
  }
});

test('third-party license notices and package.json devDependencies stay complete and accurate', () => {
  const licensesDir = join(PACKAGE_ROOT, 'licenses');
  for (const file of ['GSAP-Standard-No-Charge-Notice.txt', 'MIT-PostCSS.txt', 'MIT-Pretext.txt', 'Apache-2.0-Hyperframes.txt']) {
    assert.ok(existsSync(join(licensesDir, file)), `Missing license notice: licenses/${file}`);
  }
  const hyperframesLic = readFileSync(join(licensesDir, 'Apache-2.0-Hyperframes.txt'), 'utf8');
  assert.ok(hyperframesLic.includes('END OF TERMS AND CONDITIONS'));
  assert.equal(hyperframesLic.includes('[yyyy]'), false);
  assert.equal(hyperframesLic.includes('[name of copyright owner]'), false);

  const pkgJson = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8')) as {
    devDependencies?: Record<string, string>;
  };
  assert.equal(pkgJson.devDependencies?.['@hyperframes/lint'], '0.9.46');
  assert.ok(Boolean(pkgJson.devDependencies?.['linkedom']));
});

test('vendor:check passes on clean tree and fails when a vendored file is modified', () => {
  assert.ok(existsSync(VENDOR_SCRIPT), 'packages/editor/scripts/vendor.mjs must exist');

  const okRun = spawnSync(process.execPath, [VENDOR_SCRIPT, '--check'], {
    cwd: PACKAGE_ROOT,
    encoding: 'utf8',
    timeout: 15_000,
  });
  assert.equal(okRun.status, 0, okRun.stdout + okRun.stderr);

  const scratch = mkdtempSync(join(tmpdir(), 'exec-video-vendor-check-'));
  try {
    cpSync(LOCK_PATH, join(scratch, 'vendor.lock.json'));
    cpSync(VENDOR_DIR, join(scratch, 'vendor'), { recursive: true });
    const tampered = join(scratch, 'vendor', 'gsap.min.js');
    writeFileSync(tampered, `${readFileSync(tampered, 'utf8')}\n// tampered\n`);

    const badRun = spawnSync(process.execPath, [VENDOR_SCRIPT, '--check', '--root', scratch], {
      cwd: PACKAGE_ROOT,
      encoding: 'utf8',
      timeout: 15_000,
    });
    assert.notEqual(badRun.status, 0, 'vendor:check must fail when a vendored file is modified');
    assert.match(badRun.stdout + badRun.stderr, /sha256|mismatch/iu);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
