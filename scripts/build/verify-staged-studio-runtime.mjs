import assert from 'node:assert/strict';
import { execFile as execFileCallback, spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { assertNoAncestorNodeModules } from './verify-staged-voice-runtime.mjs';

const execFile = promisify(execFileCallback);
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// (module (func (export "add") (param i32 i32) (result i32) local.get 0 local.get 1 i32.add))
const MINIMAL_ADD_WASM = [
  0, 97, 115, 109, 1, 0, 0, 0, 1, 7, 1, 96, 2, 127, 127, 1, 127,
  3, 2, 1, 0, 7, 7, 1, 3, 97, 100, 100, 0, 0, 10, 9, 1, 7, 0, 32, 0, 32, 1, 106, 11,
];

export const REQUIRED_NODE_ENTITLEMENTS = Object.freeze([
  'com.apple.security.cs.allow-jit',
  'com.apple.security.cs.allow-unsigned-executable-memory',
]);

function terminateProcessTree(child) {
  try {
    if (process.platform !== 'win32' && child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
    else child.kill('SIGKILL');
  } catch { /* child may have exited while settling */ }
}

export function parseCodesignDisplay(output) {
  const identifier = /^Identifier=(.+)$/m.exec(output)?.[1]?.trim() ?? null;
  const flagsLine = /^CodeDirectory .*?\bflags=0x[0-9a-fA-F]+\(([^)]*)\)/m.exec(output)?.[1] ?? '';
  const flags = flagsLine.split(',').map((item) => item.trim()).filter(Boolean);
  const authorities = [...output.matchAll(/^Authority=(.+)$/gm)].map((match) => match[1].trim());
  const adhoc = /^Signature=adhoc$/m.test(output) || flags.includes('adhoc');
  const rawTeam = /^TeamIdentifier=(.+)$/m.exec(output)?.[1]?.trim() ?? null;
  const teamIdentifier = rawTeam && rawTeam !== 'not set' ? rawTeam : null;
  const timestamp = /^Timestamp=(.+)$/m.exec(output)?.[1]?.trim() ?? null;
  return { identifier, flags, hardenedRuntime: flags.includes('runtime'), authorities, adhoc, teamIdentifier, timestamp };
}

export function validateExecutableSigningPolicy(display, {
  expectedIdentifier, mode, requireHardenedRuntime = true, expectedTeam = null,
}) {
  if (mode !== 'local' && mode !== 'release') throw new Error(`Unsupported signing verification mode: ${String(mode)}`);
  if (display.identifier !== expectedIdentifier) {
    throw new Error(`Expected codesign identifier ${expectedIdentifier}, got ${String(display.identifier)}.`);
  }
  if ((mode === 'release' || requireHardenedRuntime) && !display.hardenedRuntime) {
    throw new Error(`${expectedIdentifier} must enable Hardened Runtime (flags runtime).`);
  }
  if (mode === 'release') {
    if (display.adhoc || display.authorities.length === 0) {
      throw new Error(`Release signing requires a non-adhoc certificate for ${expectedIdentifier}.`);
    }
    if (!display.teamIdentifier || !/^[A-Z0-9]{10}$/.test(display.teamIdentifier)) {
      throw new Error(`Release signing requires a valid TeamIdentifier for ${expectedIdentifier}.`);
    }
    if (!display.timestamp) throw new Error(`Release signing requires a secure timestamp for ${expectedIdentifier}.`);
    if (expectedTeam && display.teamIdentifier !== expectedTeam) {
      throw new Error(`Signing TeamIdentifier mismatch on ${expectedIdentifier}: expected ${expectedTeam}, got ${display.teamIdentifier}.`);
    }
  }
  return display.teamIdentifier;
}

export function validateNodeEntitlements(entitlements, mode) {
  if (!entitlements || typeof entitlements !== 'object' || Array.isArray(entitlements)) {
    throw new Error('Packaged Node runtime is missing an entitlements dictionary.');
  }
  for (const key of REQUIRED_NODE_ENTITLEMENTS) {
    if (entitlements[key] !== true) {
      throw new Error(`Packaged Node runtime is missing required entitlement ${key}=true.`);
    }
  }
  if (mode === 'release' && entitlements['com.apple.security.get-task-allow'] === true) {
    throw new Error('Release-signed Node runtime must not enable com.apple.security.get-task-allow.');
  }
}

async function readCodesignDisplay(targetPath) {
  const { stdout, stderr } = await execFile(
    '/usr/bin/codesign',
    ['--display', '--verbose=4', targetPath],
    { timeout: 10_000, maxBuffer: 512 * 1024 },
  );
  return parseCodesignDisplay(`${stdout}\n${stderr}`);
}

async function readEntitlementsDictionary(executablePath) {
  const { stdout: xml } = await execFile(
    '/usr/bin/codesign',
    ['--display', '--entitlements', '-', '--xml', executablePath],
    { timeout: 10_000, maxBuffer: 512 * 1024 },
  );
  if (!xml.trim()) {
    throw new Error(`No entitlements embedded in ${executablePath}`);
  }
  const child = spawn('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  child.stdin.on('error', () => {});
  const timer = setTimeout(() => child.kill('SIGKILL'), 5_000);
  const exitCode = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
    child.stdin.end(xml);
  }).finally(() => clearTimeout(timer));
  if (exitCode !== 0) {
    throw new Error(`Could not decode entitlements plist for ${executablePath}: ${stderr.trim()}`);
  }
  return JSON.parse(stdout);
}

export async function verifyBundleSigningPolicy(app, paths, mode) {
  const macos = path.dirname(paths.daemon);
  const targets = [
    [app, 'com.exec.app'],
    [paths.notifyApp, 'com.exec.app.exec-notify'],
    [paths.mediaApp, 'com.exec.app.exec-media'],
    [paths.daemon, 'com.exec.app.execd'],
    [path.join(macos, 'exec-mcp'), 'com.exec.app.exec-mcp'],
    [path.join(macos, 'exec-memoryd'), 'com.exec.app.exec-memoryd'],
    [path.join(macos, 'exec-memory-ingest'), 'com.exec.app.exec-memory-ingest'],
    [paths.engine, 'com.exec.app.exec-audiod'],
    [paths.node, 'com.exec.app.node'],
  ];

  let sharedTeam = null;
  for (const [targetPath, expectedIdentifier] of targets) {
    await execFile('/usr/bin/codesign', ['--verify', '--strict', '--verbose=2', targetPath], {
      timeout: 15_000,
      maxBuffer: 512 * 1024,
    });
    const display = await readCodesignDisplay(targetPath);
    const team = validateExecutableSigningPolicy(display, {
      expectedIdentifier,
      mode,
      requireHardenedRuntime: true,
      expectedTeam: sharedTeam,
    });
    if (mode === 'release' && team) sharedTeam = team;
  }

  const nodeEntitlements = await readEntitlementsDictionary(paths.node);
  validateNodeEntitlements(nodeEntitlements, mode);
}

export async function verifyPackagedNodeWasm(paths, timeoutMs = 15_000) {
  const sterileDir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'exec-node-wasm-smoke-')));
  try {
    await assertNoAncestorNodeModules(sterileDir);
    const script = [
      `const bytes = new Uint8Array(${JSON.stringify(MINIMAL_ADD_WASM)});`,
      'const { instance } = await WebAssembly.instantiate(bytes);',
      'if (instance.exports.add(19, 23) !== 42) throw new Error("unexpected WASM result");',
    ].join('\n');
    await execFile(paths.node, ['--input-type=module', '--eval', script], {
      cwd: sterileDir,
      env: { HOME: sterileDir, PATH: '/usr/bin:/bin' },
      timeout: timeoutMs,
      maxBuffer: 256 * 1024,
    });
  } finally {
    await rm(sterileDir, { recursive: true, force: true });
  }
}

export async function verifyStagedStudioRuntime(paths, startTimeoutMs = 15_000, exitTimeoutMs = 5_000) {
  const studioRoot = path.dirname(paths.studioHostEntrypoint);
  const fullWasm = await stat(path.join(studioRoot, 'node_modules/canvaskit-wasm/bin/full/canvaskit.wasm'));
  assert.ok(fullWasm.isFile() && fullWasm.size > 1024, 'Expected Studio full CanvasKit WASM.');
  for (const excluded of ['bin/canvaskit.wasm', 'bin/canvaskit.js']) {
    await assert.rejects(stat(path.join(studioRoot, 'node_modules/canvaskit-wasm', excluded)), { code: 'ENOENT' });
  }
  const sterileRoot = await realpath(await mkdtemp(path.join(os.tmpdir(), 'exec-studio-pkg-smoke-')));
  const sterileStudioDir = path.join(sterileRoot, 'studio');
  const sterileEntrypoint = path.join(sterileStudioDir, path.basename(paths.studioHostEntrypoint));
  const projectDir = path.join(sterileRoot, 'project');
  const wiringDir = path.join(sterileRoot, 'wiring');
  const blobDir = path.join(sterileRoot, 'blobs');
  await assertNoAncestorNodeModules(sterileRoot);
  await Promise.all([
    cp(studioRoot, sterileStudioDir, { recursive: true }),
    mkdir(projectDir, { recursive: true }),
    mkdir(wiringDir, { recursive: true }),
    mkdir(blobDir, { recursive: true }),
  ]);

  const child = spawn(paths.node, [sterileEntrypoint], {
    cwd: sterileRoot,
    env: { HOME: sterileRoot, PATH: '/usr/bin:/bin' },
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr = `${stderr}${chunk}`.slice(-4_000); });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const pending = new Map();
  let readySettled = false;
  let shuttingDown = false;
  let readyResolve;
  let readyReject;
  const readyPromise = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
  let savedResolve;
  let savedReject;
  const saved = new Promise((resolve, reject) => { savedResolve = resolve; savedReject = reject; });
  saved.catch(() => undefined);
  let exitResolve;
  let exitReject;
  const exited = new Promise((resolve, reject) => { exitResolve = resolve; exitReject = reject; });

  const failHost = (reason) => {
    terminateProcessTree(child);
    const detail = stderr.trim();
    const err = new Error(`Packaged Studio host ${reason}${detail ? `: ${detail}` : ''}`);
    if (!readySettled) { readySettled = true; readyReject(err); }
    savedReject(err);
    for (const waiter of pending.values()) waiter.reject(err);
    pending.clear();
    if (shuttingDown) exitReject(err);
  };

  child.on('error', (err) => failHost(`could not start (${err.message})`));
  child.stdin.on('error', (err) => { if (!shuttingDown) failHost(`stdin failed (${err.message})`); });
  child.on('exit', (code, signal) => {
    if (shuttingDown) exitResolve({ code, signal });
    else failHost(`exited unexpectedly (code=${String(code)}, signal=${String(signal)})`);
  });

  lines.on('line', (line) => {
    let msg;
    try { msg = JSON.parse(line); } catch { failHost(`emitted invalid JSON: ${line.slice(0, 160)}`); return; }
    if (msg.t === 'ready' && !readySettled) { readySettled = true; readyResolve(msg); }
    else if (msg.t === 'evt' && msg.name === 'project.saved') savedResolve();
    else if (msg.t === 'res' && pending.has(msg.id)) {
      const waiter = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.ok) waiter.resolve(msg.value);
      else waiter.reject(new Error(`Studio host error on req ${msg.id}: ${JSON.stringify(msg.error)}`));
    }
  });

  let nextId = 1;
  const request = (op, args) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    child.stdin.write(`${JSON.stringify({ t: 'req', id, op, args, deadlineMs: startTimeoutMs })}\n`);
  });

  const hardTimer = setTimeout(() => failHost('exceeded verification deadline'), startTimeoutMs + exitTimeoutMs);
  try {
    const ready = await readyPromise;
    assert.equal(ready.v, 1, 'Unexpected Studio host protocol version.');
    const created = await request('project.create', { projectDir, title: 'Package Smoke' });
    const opened = await request('project.open', {
      projectDir, wiringDir, blobDir, clientId: 'package-smoke-client', actor: 'person:package-smoke',
    });
    assert.equal(opened.projectId, created.projectId);
    await request('tool.call', {
      projectId: created.projectId,
      tool: 'create_canvas_frame',
      args: { name: 'Smoke Frame', width: 240, height: 160 },
      actor: 'agent:package-smoke',
    });
    const shot = await request('screenshot', { projectId: created.projectId, maxSide: 256 });
    const shotPng = Buffer.from(String(shot.png ?? shot.data ?? ''), 'base64');
    assert.ok(shotPng.length > PNG_MAGIC.length && shotPng.subarray(0, 8).equals(PNG_MAGIC),
      'Studio CanvasKit screenshot did not produce valid PNG bytes.');
    // preview.render snapshots durable state, so wait for the debounced autosave to commit the frame.
    await saved;
    await request('preview.render', { projectId: created.projectId });
    const previewBytes = await readFile(path.join(projectDir, 'preview.png'));
    assert.ok(previewBytes.length > PNG_MAGIC.length && previewBytes.subarray(0, 8).equals(PNG_MAGIC),
      'Studio preview.render did not write a valid preview.png.');

    shuttingDown = true;
    child.stdin.write('{"t":"shutdown"}\n');
    const { code, signal } = await exited;
    if (code !== 0 || signal !== null) {
      throw new Error(`Packaged Studio host did not exit cleanly (code=${code}, signal=${signal}): ${stderr.trim()}`);
    }
  } finally {
    clearTimeout(hardTimer);
    lines.close();
    if (child.exitCode === null && child.signalCode === null) terminateProcessTree(child);
    await rm(sterileRoot, { recursive: true, force: true });
  }
}
