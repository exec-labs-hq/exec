#!/usr/bin/env node
// `tauri build` refuses a release when a Tauri npm package and its Rust crate differ in major.minor.
// Dependabot bumps the two ecosystems in separate pull requests, and no pull-request job runs `tauri build`,
// so a skew would only surface on release day. This compares the two lockfiles on every pull request instead.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** `tauri` <-> `@tauri-apps/api`, `tauri-plugin-x` <-> `@tauri-apps/plugin-x`. */
export function npmNameForCrate(crate) {
  if (crate === 'tauri') return '@tauri-apps/api';
  return crate.startsWith('tauri-plugin-') ? `@tauri-apps/plugin-${crate.slice('tauri-plugin-'.length)}` : null;
}

export function crateVersionsFromCargoLock(text) {
  const versions = new Map();
  for (const block of text.split('[[package]]')) {
    const name = /^name = "([^"]+)"/m.exec(block)?.[1];
    const version = /^version = "([^"]+)"/m.exec(block)?.[1];
    if (name && version && npmNameForCrate(name)) versions.set(name, version);
  }
  return versions;
}

const majorMinor = (version) => version.split('.').slice(0, 2).join('.');

export function findTauriSkew(cargoLockText, packageLock) {
  const skews = [];
  for (const [crate, crateVersion] of crateVersionsFromCargoLock(cargoLockText)) {
    const npmName = npmNameForCrate(crate);
    const npmVersion = packageLock.packages?.[`node_modules/${npmName}`]?.version;
    if (npmVersion && majorMinor(npmVersion) !== majorMinor(crateVersion)) {
      skews.push(`${crate} ${crateVersion} (Cargo.lock) vs ${npmName} ${npmVersion} (package-lock.json)`);
    }
  }
  return skews;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const cargoLock = readFileSync(path.join(root, 'apps/desktop/src-tauri/Cargo.lock'), 'utf8');
  const packageLock = JSON.parse(readFileSync(path.join(root, 'apps/desktop/package-lock.json'), 'utf8'));
  const skews = findTauriSkew(cargoLock, packageLock);
  if (skews.length) {
    process.stderr.write(`Tauri npm and Rust versions must share major.minor, or "tauri build" fails:\n  ${skews.join('\n  ')}\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write('Tauri npm packages and Rust crates are aligned.\n');
  }
}
