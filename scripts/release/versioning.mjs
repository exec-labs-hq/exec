#!/usr/bin/env node
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const STRICT_RELEASE_SEMVER_RE = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const STRICT_BARE_SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const APPLE_TEAM_ID_RE = /^.+?\(([A-Z0-9]{10})\)$/;
const TOML_HEADER_RE = /^\s*\[[^\r\n]*\]\s*(?:#.*)?$/gm;

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const DEFAULT_REPO_ROOT = path.resolve(path.dirname(SCRIPT_PATH), '../..');

let tempCounter = 0;

export function parseStrictReleaseSemver(raw) {
  if (typeof raw !== 'string') return null;
  const match = STRICT_RELEASE_SEMVER_RE.exec(raw);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) return null;
  return { major, minor, patch, normalized: `${major}.${minor}.${patch}` };
}

function compareSemver(left, right) {
  if (left.major !== right.major) return left.major - right.major;
  if (left.minor !== right.minor) return left.minor - right.minor;
  return left.patch - right.patch;
}

export function computeNextReleaseVersion(releases, options = {}) {
  if (!Array.isArray(releases)) throw new TypeError('Expected releases to be an array');
  const { overrideVersion } = options ?? {};

  let highest = null;
  for (const item of releases) {
    let rawTag = null;
    if (typeof item === 'string') {
      rawTag = item;
    } else if (typeof item === 'object' && item !== null) {
      if (item.draft === true || item.prerelease === true || item.isDraft === true || item.isPrerelease === true) continue;
      rawTag = item.tag_name ?? item.tagName ?? null;
    }
    const parsed = parseStrictReleaseSemver(rawTag);
    if (!parsed) continue;
    if (!highest || compareSemver(parsed, highest) > 0) highest = parsed;
  }

  if (overrideVersion !== undefined && overrideVersion !== null && overrideVersion !== '') {
    if (typeof overrideVersion !== 'string') throw new Error('Override version must be a string');
    const parsedOverride = parseStrictReleaseSemver(overrideVersion);
    if (!parsedOverride) throw new Error(`Invalid override version "${overrideVersion}"; expected strict X.Y.Z`);
    if (highest && compareSemver(highest, parsedOverride) >= 0) {
      throw new Error(`Override version ${parsedOverride.normalized} must be greater than ${highest.normalized}`);
    }
    return parsedOverride.normalized;
  }

  if (!highest) return '0.1.0';
  return `${highest.major}.${highest.minor}.${highest.patch + 1}`;
}

export function parseAppleTeamId(signingIdentity) {
  if (typeof signingIdentity !== 'string') throw new Error('Apple signing identity must be a string');
  const match = APPLE_TEAM_ID_RE.exec(signingIdentity.trim());
  if (!match) {
    throw new Error('Invalid Apple signing identity; expected trailing (<10-char uppercase alphanumeric TEAMID>)');
  }
  return match[1];
}

function updateJsonVersion(rawContent, label, version) {
  let parsed;
  try {
    parsed = JSON.parse(rawContent);
  } catch (error) {
    throw new Error(`Failed to parse ${label}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed) || typeof parsed.version !== 'string') {
    throw new Error(`${label} must contain a top-level string "version" field`);
  }
  parsed.version = version;
  return `${JSON.stringify(parsed, null, 2)}\n`;
}

function updateTomlPackageVersion(content, { label, headerPattern, packageName, version }) {
  const headers = [...content.matchAll(TOML_HEADER_RE)];
  const matches = [];
  for (let i = 0; i < headers.length; i += 1) {
    const header = headers[i];
    const headerToken = header[0].replace(/#.*$/, '').trim();
    if (!headerPattern.test(headerToken)) continue;
    const bodyStart = header.index + header[0].length;
    const bodyEnd = i + 1 < headers.length ? headers[i + 1].index : content.length;
    const body = content.slice(bodyStart, bodyEnd);
    const nameRe = new RegExp(`^\\s*name\\s*=\\s*"${packageName}"\\s*(?:#.*)?$`, 'm');
    if (nameRe.test(body)) matches.push({ bodyStart, bodyEnd, body });
  }
  if (matches.length !== 1) {
    throw new Error(`${label} must have exactly one section for name = "${packageName}" (found ${matches.length})`);
  }
  const [{ bodyStart, bodyEnd, body }] = matches;
  const versionRe = /^(\s*version\s*=\s*)"([^"\r\n]+)"(\s*(?:#.*)?)$/gm;
  const versionMatches = [...body.matchAll(versionRe)];
  if (versionMatches.length !== 1) {
    throw new Error(`${label} section for "${packageName}" must have exactly one string version field`);
  }
  const nextBody = body.replace(versionRe, (_, prefix, _prev, suffix) => `${prefix}"${version}"${suffix}`);
  return `${content.slice(0, bodyStart)}${nextBody}${content.slice(bodyEnd)}`;
}

async function writeTextAtomically(targetPath, content) {
  tempCounter += 1;
  const tmpPath = path.join(path.dirname(targetPath), `.${path.basename(targetPath)}.${process.pid}.${Date.now()}.${tempCounter}.tmp`);
  try {
    await writeFile(tmpPath, content, 'utf8');
    await rename(tmpPath, targetPath);
  } catch (error) {
    await rm(tmpPath, { force: true });
    throw error;
  }
}

export async function stampWorkspaceVersion(repoRoot, version) {
  if (typeof repoRoot !== 'string' || repoRoot.trim() === '') throw new Error('repoRoot must be a non-empty path');
  if (typeof version !== 'string' || !STRICT_BARE_SEMVER_RE.test(version) || !parseStrictReleaseSemver(version)) {
    throw new Error(`Invalid workspace version "${version}"; expected strict X.Y.Z`);
  }

  const root = path.resolve(repoRoot);
  const tauriConfPath = path.join(root, 'apps/desktop/src-tauri/tauri.conf.json');
  const desktopPkgPath = path.join(root, 'apps/desktop/package.json');
  const cargoTomlPath = path.join(root, 'apps/desktop/src-tauri/Cargo.toml');
  const cargoLockPath = path.join(root, 'apps/desktop/src-tauri/Cargo.lock');

  const [tauriRaw, pkgRaw, cargoTomlRaw, cargoLockRaw] = await Promise.all([
    readFile(tauriConfPath, 'utf8'),
    readFile(desktopPkgPath, 'utf8'),
    readFile(cargoTomlPath, 'utf8'),
    readFile(cargoLockPath, 'utf8'),
  ]);

  const nextTauri = updateJsonVersion(tauriRaw, 'apps/desktop/src-tauri/tauri.conf.json', version);
  const nextPkg = updateJsonVersion(pkgRaw, 'apps/desktop/package.json', version);
  const nextCargoToml = updateTomlPackageVersion(cargoTomlRaw, {
    label: 'apps/desktop/src-tauri/Cargo.toml',
    headerPattern: /^\[package\]$/,
    packageName: 'app-native',
    version,
  });
  const nextCargoLock = updateTomlPackageVersion(cargoLockRaw, {
    label: 'apps/desktop/src-tauri/Cargo.lock',
    headerPattern: /^\[\[package\]\]$/,
    packageName: 'app-native',
    version,
  });

  await Promise.all([
    writeTextAtomically(tauriConfPath, nextTauri),
    writeTextAtomically(desktopPkgPath, nextPkg),
    writeTextAtomically(cargoTomlPath, nextCargoToml),
    writeTextAtomically(cargoLockPath, nextCargoLock),
  ]);
}

export async function runVersioningCli(argv, stdout = process.stdout) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (i + 1 >= argv.length) throw new Error(`Missing value for flag ${arg}`);
    if (arg === '--next-from-json') opts.nextFromJson = argv[++i];
    else if (arg === '--override') opts.overrideVersion = argv[++i];
    else if (arg === '--stamp') opts.stampVersion = argv[++i];
    else if (arg === '--root') opts.repoRoot = argv[++i];
    else if (arg === '--extract-team-id') opts.signingIdentity = argv[++i];
    else throw new Error(`Unknown flag: ${arg}`);
  }

  const modes = [opts.nextFromJson, opts.stampVersion, opts.signingIdentity].filter((v) => v !== undefined).length;
  if (modes !== 1) {
    throw new Error('Usage: versioning.mjs (--next-from-json <file> [--override <ver>] | --stamp <ver> [--root <dir>] | --extract-team-id <id>)');
  }
  if (opts.overrideVersion !== undefined && opts.nextFromJson === undefined) throw new Error('--override requires --next-from-json');
  if (opts.repoRoot !== undefined && opts.stampVersion === undefined) throw new Error('--root requires --stamp');

  if (opts.nextFromJson !== undefined) {
    const raw = await readFile(opts.nextFromJson, 'utf8');
    const releases = JSON.parse(raw);
    stdout.write(`${computeNextReleaseVersion(releases, { overrideVersion: opts.overrideVersion })}\n`);
    return;
  }
  if (opts.stampVersion !== undefined) {
    await stampWorkspaceVersion(opts.repoRoot ?? DEFAULT_REPO_ROOT, opts.stampVersion);
    return;
  }
  stdout.write(`${parseAppleTeamId(opts.signingIdentity)}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runVersioningCli(process.argv.slice(2)).catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
