#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveSigningConfiguration } from './sign-app-bundle.mjs';

const KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const FORBIDDEN_OSS_BUNDLE_TOKENS = Object.freeze([
  'VITE_DESKTOP_PERMISSION_BYPASS', 'VITE_EXEC_FORCE_ONBOARDING', 'VITE_AUTH_DIAG',
  'EXEC_ALLOW_LOOPBACK_UPDATE_FEED', 'EXEC_UPDATE_TEST_PUBLIC_KEY',
]);
const FORBIDDEN_CLERK_KEY_REGEX = /\bpk_(?:test|live)_[A-Za-z0-9]{8,}/;

const HERMETIC_OSS_ALLOWED_KEYS = Object.freeze([
  'PATH', 'HOME', 'USER', 'LOGNAME', 'TMPDIR', 'SHELL', 'LANG', 'LC_ALL', 'TERM',
  'SDKROOT', 'DEVELOPER_DIR', 'LIBRARY_PATH', 'CARGO_HOME', 'CARGO_TARGET_DIR',
  'EXEC_SIDECAR_CARGO_TARGET_DIR', 'EXEC_ENGINE_CARGO_TARGET_DIR', 'CARGO_INCREMENTAL', 'EXEC_INTEL_ORT_LIB_DIR',
  'CARGO_BUILD_JOBS', 'RUSTUP_HOME', 'GOPATH', 'GOMODCACHE', 'GOCACHE', 'GOTOOLCHAIN',
  'APPLE_SIGNING_IDENTITY', 'EXEC_LOCAL_SIGNING_IDENTITY', 'EXEC_NOTARY_PROFILE',
  'EXEC_NOTARY_KEYCHAIN', 'EXEC_REQUIRE_SIGNING', 'EXEC_OSS_POSTGRES_PREFIX',
  'EXEC_LINUX_RUNNER_BUNDLE_DIR', 'EXEC_REQUIRE_UPDATE_KEY', 'EXEC_UPDATE_PUBLIC_KEY',
  'EXEC_UPDATE_SIGNING_KEY', 'EXEC_UPDATE_MANIFEST_URL', 'EXEC_OSS_UPDATE_MANIFEST_URL',
  'EXEC_UPDATE_ASSET_BASE_URL', 'EXEC_UPDATE_NOTES',
]);

export function buildHermeticOssEnvironment(environment = process.env) {
  const clean = {};
  for (const key of HERMETIC_OSS_ALLOWED_KEYS) {
    const val = environment[key];
    if (typeof val === 'string' && val.length > 0) clean[key] = val;
  }
  clean.EXEC_OSS_MODE = 'true';
  clean.EXEC_OSS_HERMETIC = '1';
  return clean;
}

export function parseDotenvContent(content) {
  const parsed = {};
  for (const [idx, rawLine] of content.split(/\r?\n/).entries()) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const withoutExport = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed;
    const eqIndex = withoutExport.indexOf('=');
    if (eqIndex <= 0) throw new Error(`Invalid .env entry at line ${idx + 1}: expected KEY=VALUE`);
    const key = withoutExport.slice(0, eqIndex).trim();
    if (!KEY_PATTERN.test(key)) throw new Error(`Invalid .env key at line ${idx + 1}: ${key}`);
    let value = withoutExport.slice(eqIndex + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    } else {
      const commentIdx = value.indexOf(' #');
      if (commentIdx >= 0) value = value.slice(0, commentIdx).trim();
    }
    parsed[key] = value;
  }
  return parsed;
}

export function isReleaseOrHermeticEnv(environment = process.env) {
  return environment.EXEC_OSS_HERMETIC === '1'
    || environment.EXEC_REQUIRE_SIGNING === '1'
    || Boolean(environment.EXEC_NOTARY_PROFILE?.trim());
}

export function buildSafeEnvironment(envFilePath, environment = process.env, { optional = false, refuseOnRelease = false } = {}) {
  if (refuseOnRelease && isReleaseOrHermeticEnv(environment)) {
    if (environment.EXEC_OSS_HERMETIC === '1') {
      throw new Error('Refusing to load .env when EXEC_OSS_HERMETIC=1.');
    }
    const merged = { ...environment };
    for (const k of ['EXEC_ALLOW_LOOPBACK_UPDATE_FEED', 'EXEC_UPDATE_TEST_PUBLIC_KEY']) delete merged[k];
    merged.EXEC_OSS_MODE = /^(1|true)$/i.test((merged.EXEC_OSS_MODE ?? '').trim()) ? 'true' : 'false';
    return merged;
  }
  if (!existsSync(envFilePath)) {
    if (optional) {
      const merged = { ...environment };
      merged.EXEC_OSS_MODE = /^(1|true)$/i.test((merged.EXEC_OSS_MODE ?? '').trim()) ? 'true' : 'false';
      return merged;
    }
    throw new Error(`Missing ${envFilePath} (copy .env.example first).`);
  }
  const meta = lstatSync(envFilePath);
  if (!meta.isFile() || meta.isSymbolicLink()) {
    throw new Error(`Refusing non-regular .env file: ${envFilePath}`);
  }
  const fileEntries = parseDotenvContent(readFileSync(envFilePath, 'utf8'));
  const merged = { ...fileEntries, ...environment };
  const rawOss = merged.VITE_EXEC_OSS_MODE ?? merged.EXEC_OSS_MODE ?? '';
  const isOss = /^(1|true)$/i.test(String(rawOss).trim());
  merged.EXEC_OSS_MODE = isOss ? 'true' : 'false';
  return merged;
}

export function verifyOssFrontendDistHygiene(distDir) {
  if (!existsSync(distDir)) throw new Error(`Missing built frontend directory: ${distDir}`);
  const textExt = new Set(['.js', '.mjs', '.cjs', '.html', '.css', '.json']);
  const stack = [distDir];
  let scannedFiles = 0;
  while (stack.length > 0) {
    const dir = stack.pop();
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      const meta = lstatSync(full);
      if (meta.isSymbolicLink()) throw new Error(`Refusing symlink in frontend dist: ${full}`);
      if (meta.isDirectory()) stack.push(full);
      else if (meta.isFile() && textExt.has(path.extname(name))) {
        scannedFiles += 1;
        const body = readFileSync(full, 'utf8');
        for (const token of FORBIDDEN_OSS_BUNDLE_TOKENS) {
          if (body.includes(token)) {
            throw new Error(`OSS frontend bundle hygiene failed: forbidden token ${token} found in ${path.relative(distDir, full)}`);
          }
        }
        const keyMatch = body.match(FORBIDDEN_CLERK_KEY_REGEX);
        if (keyMatch) {
          throw new Error(`OSS frontend bundle hygiene failed: Clerk publishable key ${keyMatch[0].slice(0, 12)}... found in ${path.relative(distDir, full)}`);
        }
      }
    }
  }
  if (scannedFiles === 0) throw new Error(`No built frontend assets found in ${distDir}`);
  return scannedFiles;
}

export function resolveDmgFilename(tauriConfPath, rawMachine = os.machine()) {
  const conf = JSON.parse(readFileSync(tauriConfPath, 'utf8'));
  const version = String(conf.version ?? '').trim();
  if (!version) throw new Error(`Missing version in ${tauriConfPath}`);
  const rawArch = String(rawMachine).trim();
  if (!rawArch) throw new Error('Unable to determine host architecture for DMG name.');
  const arch = rawArch === 'arm64' ? 'aarch64' : rawArch;
  return `Exec_${version}_${arch}.dmg`;
}

async function runCli(argv) {
  if (argv[0] === '--preflight-signing') {
    await resolveSigningConfiguration({
      ...process.env,
      EXEC_REQUIRE_SIGNING: process.env.EXEC_REQUIRE_SIGNING
        ?? (process.env.APPLE_SIGNING_IDENTITY?.trim() ? '1' : '0'),
    });
    return;
  }
  if (argv[0] === '--get') {
    const [, envFileArg, varName] = argv;
    if (!envFileArg || !varName) throw new Error('--get requires <.env> <KEY>');
    const merged = buildSafeEnvironment(path.resolve(envFileArg), process.env);
    process.stdout.write(String(merged[varName] ?? ''));
    return;
  }
  if (argv[0] === '--verify-oss-dist') {
    if (!argv[1]) throw new Error('--verify-oss-dist requires <distDir>');
    verifyOssFrontendDistHygiene(path.resolve(argv[1]));
    return;
  }
  if (argv[0] === '--print-dmg-name') {
    if (!argv[1]) throw new Error('--print-dmg-name requires <tauri.conf.json>');
    process.stdout.write(`${resolveDmgFilename(path.resolve(argv[1]), argv[2] || os.machine())}\n`);
    return;
  }
  let envFile = null;
  let optional = false;
  let refuseOnRelease = false;
  let hermeticOss = false;
  let sep = -1;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--') { sep = i; break; }
    if (argv[i] === '--env-file') envFile = path.resolve(argv[++i] ?? '');
    else if (argv[i] === '--optional') optional = true;
    else if (argv[i] === '--refuse-on-release') refuseOnRelease = true;
    else if (argv[i] === '--hermetic-oss') hermeticOss = true;
    else throw new Error(`Unknown safe-dotenv flag: ${argv[i]}`);
  }
  const cmdArgs = sep >= 0 ? argv.slice(sep + 1) : [];
  if ((!envFile && !hermeticOss) || cmdArgs.length === 0) {
    throw new Error('Usage: safe-dotenv.mjs (--env-file <.env> | --hermetic-oss) [--optional] [--refuse-on-release] -- <command> [args...]');
  }
  const childEnv = hermeticOss
    ? buildHermeticOssEnvironment(process.env)
    : buildSafeEnvironment(envFile, process.env, { optional, refuseOnRelease });
  const child = spawn(cmdArgs[0], cmdArgs.slice(1), { stdio: 'inherit', env: childEnv });
  const forward = (sig) => { if (child.exitCode === null) child.kill(sig); };
  process.on('SIGINT', forward);
  process.on('SIGTERM', forward);
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (exitCode, signal) => resolve(exitCode ?? (signal ? 128 : 1)));
  });
  process.exitCode = code;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
