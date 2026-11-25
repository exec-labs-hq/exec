#!/usr/bin/env node

/**
 * vendor.mjs
 * Copies pinned browser runtime files from node_modules and builds ExecKit into
 * packages/editor/vendor/ and writes/verifies packages/editor/vendor.lock.json.
 *
 * Usage:
 *   node scripts/vendor.mjs           # emit vendored runtimes and write vendor.lock.json
 *   node scripts/vendor.mjs --check   # verify vendor/ files match vendor.lock.json sha256
 */

import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_ROOT = fileURLToPath(new URL('..', import.meta.url));

const VENDOR_MANIFEST = [
  {
    file: 'vendor/hf-runtime.iife.js',
    packageName: '@hyperframes/core',
    sourceRel: 'dist/hyperframe.runtime.iife.js',
    expectedVersion: '0.9.46',
    fallbackLicense: 'Apache-2.0',
  },
  {
    file: 'vendor/gsap.min.js',
    packageName: 'gsap',
    sourceRel: 'dist/gsap.min.js',
    expectedVersion: '3.15.0',
    fallbackLicense: "Standard 'no charge' license: https://gsap.com/standard-license.",
  },
  {
    file: 'vendor/player.js',
    packageName: '@hyperframes/player',
    sourceRel: 'dist/hyperframes-player.global.js',
    expectedVersion: '0.9.46',
    fallbackLicense: 'Apache-2.0',
  },
];

const EXEC_KIT_LOCK_SPEC = {
  file: 'vendor/exec-kit.iife.js',
  source: 'packages/editor/src/motion/kit',
  version: '0.0.1',
  license: 'original',
  parts: ['scope-js.ts', 'core-js.ts', 'timeline-js.ts', 'uidemo-js.ts'],
};

function parseArgs(argv) {
  let check = false;
  let root = DEFAULT_ROOT;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check') {
      check = true;
    } else if (arg === '--root') {
      const next = argv[i + 1];
      if (!next) throw new Error('Missing value for --root');
      root = resolve(next);
      i += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { check, root };
}

function sha256Bytes(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function sha256File(filePath) {
  return sha256Bytes(readFileSync(filePath));
}

function buildExecKitBundleFromSource(root) {
  const kitDir = join(root, 'src', 'motion', 'kit');
  const extracted = EXEC_KIT_LOCK_SPEC.parts.map((partFile) => {
    const full = join(kitDir, partFile);
    if (!existsSync(full)) {
      throw new Error(`Missing ExecKit source part: ${full}`);
    }
    const raw = readFileSync(full, 'utf8');
    const match = /\/\*__EXEC_KIT_PART__\*\/\n?([\s\S]*?)\n?\/\*__EXEC_KIT_PART_END__\*\//.exec(raw);
    if (!match) {
      throw new Error(`ExecKit part markers missing in ${full}`);
    }
    return match[1];
  });

  return [
    '/* ExecKit v0.0.1 - deterministic motion kit for Exec Video */',
    '(function () {',
    '  "use strict";',
    ...extracted,
    '  var kit = {',
    '    get id() { return resolveCompId(); },',
    '    _flush: flushCanvasLoops,',
    '    withComp: withComp,',
    '    param: param,',
    '    brand: brand,',
    '    rng: rng,',
    '    words: words,',
    '    fit: fit,',
    '    countUp: countUp,',
    '    typewriter: typewriter,',
    '    draw: draw,',
    '    stagger: stagger,',
    '    _scope: makeScope,',
    '    canvasLoop: canvasLoop,',
    '    uiDemo: { run: runUiDemo }',
    '  };',
    '  win.ExecKit = kit;',
    '  globalThis.ExecKit = kit;',
    '})();',
    '',
  ].join('\n');
}

function readPackageMeta(root, item) {
  const pkgDir = join(root, 'node_modules', item.packageName);
  const pkgJsonPath = join(pkgDir, 'package.json');
  if (!existsSync(pkgJsonPath)) {
    throw new Error(`Missing installed package ${item.packageName} at ${pkgJsonPath}`);
  }
  const pkgJson = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
  if (pkgJson.version !== item.expectedVersion) {
    throw new Error(
      `Version mismatch for ${item.packageName}: expected ${item.expectedVersion}, got ${pkgJson.version}`,
    );
  }
  const sourcePath = join(pkgDir, item.sourceRel);
  if (!existsSync(sourcePath)) {
    throw new Error(`Missing artifact ${item.sourceRel} in ${item.packageName}@${pkgJson.version}`);
  }
  const license = typeof pkgJson.license === 'string' && pkgJson.license.trim().length > 0
    ? pkgJson.license.trim()
    : item.fallbackLicense;
  return {
    sourcePath,
    source: `${item.packageName}/${item.sourceRel}`,
    version: pkgJson.version,
    license,
  };
}

function writeVendorFiles(root) {
  const vendorDir = join(root, 'vendor');
  rmSync(vendorDir, { recursive: true, force: true });
  mkdirSync(vendorDir, { recursive: true });

  const files = [];
  for (const item of VENDOR_MANIFEST) {
    const meta = readPackageMeta(root, item);
    const destPath = resolve(root, item.file);
    mkdirSync(dirname(destPath), { recursive: true });
    copyFileSync(meta.sourcePath, destPath);
    files.push({
      file: item.file,
      source: meta.source,
      version: meta.version,
      sha256: sha256File(destPath),
      license: meta.license,
    });
  }

  const kitSource = buildExecKitBundleFromSource(root);
  const kitDest = resolve(root, EXEC_KIT_LOCK_SPEC.file);
  writeFileSync(kitDest, kitSource, 'utf8');
  files.push({
    file: EXEC_KIT_LOCK_SPEC.file,
    source: EXEC_KIT_LOCK_SPEC.source,
    version: EXEC_KIT_LOCK_SPEC.version,
    sha256: sha256File(kitDest),
    license: EXEC_KIT_LOCK_SPEC.license,
  });

  const lockPath = join(root, 'vendor.lock.json');
  writeFileSync(lockPath, `${JSON.stringify({ files }, null, 2)}\n`);
  console.log(`[vendor] Wrote ${files.length} vendored runtime files and updated vendor.lock.json`);
}

function checkVendorFiles(root) {
  const lockPath = join(root, 'vendor.lock.json');
  const vendorDir = join(root, 'vendor');
  const errors = [];

  if (!existsSync(lockPath)) errors.push(`Missing lockfile: ${lockPath}`);
  if (!existsSync(vendorDir)) errors.push(`Missing vendor directory: ${vendorDir}`);
  if (errors.length > 0) return errors;

  const parsed = JSON.parse(readFileSync(lockPath, 'utf8'));
  if (!Array.isArray(parsed.files) || parsed.files.length === 0) {
    return ['vendor.lock.json must contain a non-empty files array'];
  }

  const lockedNames = new Set();
  for (const entry of parsed.files) {
    if (typeof entry.file !== 'string' || !entry.file.startsWith('vendor/')) {
      errors.push(`Invalid locked file path: ${String(entry.file)}`);
      continue;
    }
    if (entry.file.split('/').some((seg) => seg === '..' || seg === '.')) {
      errors.push(`Path traversal not allowed in vendor.lock.json: ${entry.file}`);
      continue;
    }
    lockedNames.add(entry.file);
    const fullPath = resolve(root, entry.file);
    if (!fullPath.startsWith(`${resolve(vendorDir)}/`)) {
      errors.push(`Resolved path escapes vendor/: ${entry.file}`);
      continue;
    }
    if (!existsSync(fullPath)) {
      errors.push(`Missing vendored file: ${entry.file}`);
      continue;
    }
    if (typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(entry.sha256)) {
      errors.push(`Invalid sha256 format for ${entry.file}`);
      continue;
    }
    const actualHash = sha256File(fullPath);
    if (actualHash !== entry.sha256) {
      errors.push(`SHA-256 mismatch for ${entry.file}: expected ${entry.sha256}, got ${actualHash}`);
    }
  }

  const actualFiles = readdirSync(vendorDir)
    .filter((name) => !name.startsWith('.'))
    .map((name) => `vendor/${name}`);
  for (const rel of actualFiles) {
    if (!lockedNames.has(rel)) errors.push(`Unlisted file in vendor/: ${rel}`);
  }

  if (existsSync(join(root, 'node_modules'))) {
    for (const item of VENDOR_MANIFEST) {
      const locked = parsed.files.find((entry) => entry.file === item.file);
      if (!locked) {
        errors.push(`Required manifest entry missing from vendor.lock.json: ${item.file}`);
        continue;
      }
      try {
        const meta = readPackageMeta(root, item);
        if (locked.version !== meta.version || locked.source !== meta.source) {
          errors.push(`Lock metadata mismatch for ${item.file} against installed ${item.packageName}`);
        }
        if (locked.sha256 !== sha256File(meta.sourcePath)) {
          errors.push(`SHA-256 mismatch between vendor.lock.json and installed ${meta.source}`);
        }
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err));
      }
    }
  }

  if (existsSync(join(root, 'src', 'motion', 'kit'))) {
    const kitLocked = parsed.files.find((entry) => entry.file === EXEC_KIT_LOCK_SPEC.file);
    if (!kitLocked) {
      errors.push(`Required manifest entry missing from vendor.lock.json: ${EXEC_KIT_LOCK_SPEC.file}`);
    } else {
      const expectedHash = sha256Bytes(Buffer.from(buildExecKitBundleFromSource(root), 'utf8'));
      if (kitLocked.sha256 !== expectedHash) {
        errors.push(`SHA-256 mismatch between vendor.lock.json and ${EXEC_KIT_LOCK_SPEC.source}`);
      }
    }
  }

  return errors;
}

const { check, root } = parseArgs(process.argv.slice(2));
if (check) {
  const errors = checkVendorFiles(root);
  if (errors.length > 0) {
    for (const error of errors) console.error(`[vendor:check] ${error}`);
    process.exit(1);
  }
  console.log('[vendor:check] All vendored files match vendor.lock.json.');
} else {
  writeVendorFiles(root);
}
