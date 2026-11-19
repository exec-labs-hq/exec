import assert from 'node:assert/strict';
import { execFile as execFileCallback, spawn } from 'node:child_process';
import { cp, lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execFile = promisify(execFileCallback);
const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function terminateProcessTree(child) {
  try {
    if (process.platform !== 'win32' && child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
    else child.kill('SIGKILL');
  } catch {
    // The child may have exited while verification was settling.
  }
}

async function readGeneratedProtocolVersion(relativePath, constantName) {
  const source = await readFile(path.join(repositoryRoot, relativePath), 'utf8');
  const match = new RegExp(`export const ${constantName} = (\\d+) as const;`).exec(source);
  const parsed = match ? Number.parseInt(match[1], 10) : Number.NaN;
  if (!Number.isSafeInteger(parsed)) throw new Error(`Could not parse ${constantName} from ${relativePath}`);
  return parsed;
}

export async function assertNoAncestorNodeModules(directory) {
  let current = path.resolve(directory);
  for (;;) {
    const candidate = path.join(current, 'node_modules');
    const exists = await lstat(candidate).then(() => true, (e) => {
      if (e.code === 'ENOENT') return false;
      throw e;
    });
    if (exists) throw new Error(`Sterile smoke directory has ancestor node_modules: ${candidate}`);
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

const sterileEnv = (sterileDir, extra = {}) => ({ HOME: sterileDir, PATH: '/usr/bin:/bin', ...extra });

function runNdjsonHandshake({ label, node, entrypoint, cwd, env, timeoutMs, helloFrame, verifyReady, sendShutdown }) {
  const child = spawn(node, [entrypoint], {
    cwd,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr = `${stderr}${chunk}`.slice(-4_000); });
  const output = createInterface({ input: child.stdout, crlfDelay: Infinity });
  return new Promise((resolve, reject) => {
    let settled = false;
    let ready = false;
    let shuttingDown = false;
    const timer = setTimeout(() => fail('did not finish handshake before deadline'), timeoutMs);
    const finish = (cb, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      output.close();
      cb(value);
    };
    const fail = (reason) => {
      terminateProcessTree(child);
      const detail = stderr.trim();
      finish(reject, new Error(`${label} ${reason}${detail ? `\n${detail}` : ''}`));
    };
    child.on('error', (err) => fail(`could not start: ${err.message}`));
    child.stdin.on('error', (err) => fail(`stdin failed: ${err.message}`));
    child.on('exit', (code, signal) => {
      if (settled) return;
      if (!ready) fail(`exited before ready (code ${String(code)}, signal ${String(signal)})`);
      else if (!shuttingDown || code !== 0 || signal !== null) {
        fail(`did not stop cleanly (code ${String(code)}, signal ${String(signal)})`);
      } else finish(resolve);
    });
    output.on('line', (line) => {
      let message;
      try { message = JSON.parse(line); } catch { fail(`emitted invalid JSON: ${line.slice(0, 200)}`); return; }
      if (message.t === 'fatal') fail(`reported fatal error: ${String(message.message)}`);
      else if (message.t === 'ready') {
        if (ready) { fail('emitted duplicate ready frame'); return; }
        try { verifyReady(message); } catch (err) { fail(err instanceof Error ? err.message : String(err)); return; }
        ready = true;
        shuttingDown = true;
        sendShutdown(child.stdin);
      }
    });
    child.stdin.write(`${JSON.stringify(helloFrame)}\n`);
  });
}

export async function verifyStagedVoiceInputRuntime(paths, startTimeoutMs, sterileDir) {
  const protocolVersion = await readGeneratedProtocolVersion(
    'packages/core/src/voice-input/protocol.generated.ts',
    'VOICE_INPUT_PROTOCOL_VERSION',
  );
  const sockets = new Set();
  let resolveUpgrade;
  const upgraded = new Promise((resolve) => { resolveUpgrade = resolve; });
  const wsServer = http.createServer();
  wsServer.on('upgrade', (req, socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    const key = String(req.headers['sec-websocket-key'] ?? '');
    const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    resolveUpgrade();
  });
  await new Promise((resolve, reject) => {
    wsServer.once('error', reject);
    wsServer.listen(0, '127.0.0.1', () => resolve());
  });
  const port = wsServer.address().port;
  try {
    await runNdjsonHandshake({
      label: 'Staged Voice Input runtime',
      node: paths.node,
      entrypoint: paths.voiceInputEntrypoint,
      cwd: sterileDir,
      env: sterileEnv(sterileDir, { EXEC_AUDIO_ENGINE_LOOPBACK: '1', EXEC_API_BASE_URL: `http://127.0.0.1:${port}` }),
      timeoutMs: startTimeoutMs,
      helloFrame: { t: 'hello', v: protocolVersion },
      verifyReady: (msg) => {
        if (msg.v !== protocolVersion) throw new Error(`unexpected protocol v${String(msg.v)}`);
        if (msg.engine_ok !== true) throw new Error('expected ready.engine_ok === true via loopback exec-audiod');
      },
      sendShutdown: (stdin) => {
        stdin.write(`${JSON.stringify({ t: 'auth_session', access_token: 'smoke-tok', expires_at: Math.floor(Date.now() / 1000) + 600, generation: 1 })}\n`);
        stdin.write('{"t":"bind_conversation","conversation_id":"c1","spoken_replies":true}\n{"t":"ptt_start"}\n');
        void upgraded.then(() => {
          stdin.write('{"t":"shutdown"}\n');
          stdin.end();
          for (const socket of sockets) socket.destroy();
        });
      },
    });
    await upgraded;
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => wsServer.close(() => resolve()));
  }
}

export async function verifyStagedHarnessHostRuntime(paths, startTimeoutMs, sterileDir) {
  const protocolVersion = await readGeneratedProtocolVersion(
    'packages/core/src/harness-host/protocol.generated.ts',
    'HARNESS_PROTOCOL_VERSION',
  );
  await runNdjsonHandshake({
    label: 'Staged Harness Host runtime',
    node: paths.node,
    entrypoint: paths.harnessEntrypoint,
    cwd: sterileDir,
    env: sterileEnv(sterileDir),
    timeoutMs: startTimeoutMs,
    helloFrame: { t: 'hello', v: protocolVersion },
    verifyReady: (msg) => {
      if (msg.v !== protocolVersion) throw new Error(`unexpected protocol v${String(msg.v)}`);
      if (!Array.isArray(msg.packs) || msg.packs.length === 0) throw new Error('expected non-empty pack list');
    },
    sendShutdown: (stdin) => { stdin.write('{"t":"shutdown"}\n'); stdin.end(); },
  });
}

export async function verifyStagedCheckExecUiCli(paths, timeoutMs, sterileDir) {
  const validFile = path.join(sterileDir, 'valid.exec-ui');
  const invalidFile = path.join(sterileDir, 'invalid.exec-ui');
  await writeFile(validFile, '<card title="Status"><text>ok</text></card>\n');
  await writeFile(invalidFile, '{not json\n<card title="Broken"><text>unclosed');
  const execOpts = { cwd: sterileDir, env: sterileEnv(sterileDir), timeout: timeoutMs };

  const validOut = await execFile(paths.node, [paths.checkExecUiEntrypoint, '--file', validFile], execOpts);
  assert.equal(JSON.parse(validOut.stdout).ok, true);

  const invalidOut = await execFile(paths.node, [paths.checkExecUiEntrypoint, '--file', invalidFile], execOpts);
  const parsedInvalid = JSON.parse(invalidOut.stdout);
  assert.equal(parsedInvalid.ok, false);
  assert.ok(Array.isArray(parsedInvalid.diagnostics) && parsedInvalid.diagnostics.length > 0);

  const missingArgExit = await execFile(paths.node, [paths.checkExecUiEntrypoint], execOpts).then(() => 0, (e) => e.code);
  assert.equal(missingArgExit, 1);
}

export async function verifyStagedPiExtension(paths, timeoutMs, sterileDir) {
  const source = await readFile(paths.piExtensionEntrypoint, 'utf8');
  assert.equal(source.includes('__require('), false, 'Pi extension bundle must not contain __require');
  assert.equal(/\b(?:const|let|var|function)\s+require\b/.test(source), false, 'Pi extension must not redeclare require');
  assert.equal(/(?<![.$\w])require\s*=(?!=)/.test(source), false, 'Pi extension must not reassign require');
  const cjsBody = source
    .replace(/^import\s*\{([^}]+)\}\s*from\s*["']([^"']+)["'];?$/gm, (_, specs, mod) =>
      `const {${specs.replace(/\bas\b/g, ':')}} = require(${JSON.stringify(mod)});`)
    .replace(/^export\s*\{[\s\S]*?\};?$/gm, '')
    .replace(/\bimport\.meta\.url\b/g, '"file:///extension.js"');
  assert.doesNotThrow(() => new Function('exports', 'require', 'module', '__filename', '__dirname', cjsBody));

  const probe = [
    'import { realpathSync } from "node:fs";',
    `const entrypoint = ${JSON.stringify(paths.piExtensionEntrypoint)};`,
    `const mod = await import(${JSON.stringify(pathToFileURL(paths.piExtensionEntrypoint).href)});`,
    'if (mod.PI_MCP_EXTENSION_PATH !== realpathSync.native(entrypoint)) throw new Error("Pi extension canonical path mismatch");',
    'const handlers = new Map(); const tools = new Map(); let active = [];',
    'const pi = {',
    '  on: (ev, fn) => handlers.set(ev, fn),',
    '  registerTool: (def) => tools.set(def.name, { ...def, sourceInfo: { path: mod.PI_MCP_EXTENSION_PATH } }),',
    '  getAllTools: () => [...tools.values()],',
    '  getActiveTools: () => [...active],',
    '  setActiveTools: (next) => { active = [...next]; },',
    '};',
    'const wire = {',
    '  request: async (req) => req.type === "catalog"',
    `    ? { revision: 1, worktreePath: ${JSON.stringify(sterileDir)}, scoped: true, resumeSessionFile: null, instructions: "", tools: [{ name: "exec_ui", description: "UI check", inputSchema: { type: "object", properties: { source: { type: "string" } } } }] }`,
    '    : req.type === "call" ? { isError: false, content: [{ type: "text", text: "checked:ok" }] } : {},',
    '};',
    'mod.installPiMcpExtension(pi, { wire, generation: 0 });',
    `await handlers.get("session_start")({}, { cwd: ${JSON.stringify(sterileDir)}, sessionManager: { getSessionFile: () => null } });`,
    'if (!active.includes("exec_ui")) throw new Error("exec_ui not activated");',
    'const res = await tools.get("exec_ui").execute("1", { source: "<card/>" }, new AbortController().signal);',
    'if (res.content?.[0]?.text !== "checked:ok") throw new Error("unexpected exec_ui output");',
  ].join('\n');
  await execFile(paths.node, ['--input-type=module', '--eval', probe], {
    cwd: sterileDir,
    env: sterileEnv(sterileDir),
    timeout: timeoutMs,
  });
}

export async function verifyStagedCoreRuntime(paths, startTimeoutMs, exitTimeoutMs = 5_000) {
  if (paths.harnessDependencies) {
    const present = await lstat(paths.harnessDependencies).then(() => true, (e) => {
      if (e.code === 'ENOENT') return false;
      throw e;
    });
    if (present) throw new Error(`Unexpected packaged directory present: ${paths.harnessDependencies}`);
  }
  const sterileDir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'exec-staged-core-smoke-')));
  try {
    await assertNoAncestorNodeModules(sterileDir);
    const sterileHarness = path.join(sterileDir, 'exec-harness');
    const sterileCore = path.join(sterileHarness, 'core');
    const sourceHarness = path.dirname(paths.harnessCore);
    await mkdir(sterileHarness, { recursive: true });
    await Promise.all([
      cp(paths.harnessCore, sterileCore, { recursive: true }),
      cp(path.join(sourceHarness, 'engine'), path.join(sterileHarness, 'engine'), { recursive: true }),
    ]);
    const sterilePaths = {
      ...paths,
      harnessCore: sterileCore,
      harnessEntrypoint: path.join(sterileCore, 'dist/harness-host/main.js'),
      voiceInputEntrypoint: path.join(sterileCore, 'dist/voice-input/main.js'),
      checkExecUiEntrypoint: path.join(sterileCore, 'dist/harness-host/mcp/checkExecUiCli.js'),
      piExtensionEntrypoint: path.join(sterileCore, 'dist/harness-host/packs/pi/mcp/extension.js'),
    };
    const cliTimeout = startTimeoutMs + exitTimeoutMs;
    await verifyStagedVoiceInputRuntime(sterilePaths, startTimeoutMs, sterileDir);
    await verifyStagedHarnessHostRuntime(sterilePaths, startTimeoutMs, sterileDir);
    await verifyStagedCheckExecUiCli(sterilePaths, cliTimeout, sterileDir);
    await verifyStagedPiExtension(sterilePaths, cliTimeout, sterileDir);
  } finally {
    await rm(sterileDir, { recursive: true, force: true });
  }
}
