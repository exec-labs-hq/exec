import assert from 'node:assert/strict';
import { execFile as execFileCallback, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { Duplex } from 'node:stream';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { HARNESS_PROTOCOL_VERSION } from '../src/harness-host/protocol.generated.js';
import { isExecPiMcpExtensionPath, piMcpExtensionPath } from '../src/harness-host/packs/pi/mcp/launch.js';
import { VOICE_INPUT_PROTOCOL_VERSION } from '../src/voice-input/protocol.generated.js';

const execFile = promisify(execFileCallback);
const coreRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXPECTED_ENTRYPOINTS = [
  'harness-host/main.js',
  'harness-host/mcp/checkExecUiCli.js',
  'harness-host/packs/pi/mcp/extension.js',
  'voice-input/hey_exec.onnx',
  'voice-input/main.js',
];

async function listRelativeFiles(root: string, prefix = ''): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...(await listRelativeFiles(path.join(root, entry.name), rel)));
    else files.push(rel);
  }
  return files.sort();
}

async function assertNoAncestorNodeModules(directory: string) {
  let current = path.resolve(directory);
  for (;;) {
    assert.equal(await lstat(path.join(current, 'node_modules')).then(() => true, () => false), false);
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

test('bundled Core entrypoints run from sterile tmpdir with zero node_modules and preserve Pi extension parity', async () => {
  const sterileRoot = await mkdtemp(path.join(os.tmpdir(), 'exec-core-bundle-test-'));
  try {
    await assertNoAncestorNodeModules(sterileRoot);
    const harnessRoot = path.join(sterileRoot, 'exec-harness');
    const coreDir = path.join(harnessRoot, 'core');
    const distDir = path.join(coreDir, 'dist');
    const sterileCwd = path.join(sterileRoot, 'cwd');
    const sterileHome = path.join(sterileRoot, 'home');
    const binDir = path.join(sterileRoot, 'bin');
    await Promise.all([mkdir(coreDir, { recursive: true }), mkdir(sterileCwd), mkdir(sterileHome), mkdir(binDir)]);
    await writeFile(path.join(coreDir, 'package.json'), '{"name":"exec-core","type":"module"}\n');
    await execFile(process.execPath, [path.join(coreRoot, 'scripts/bundle.mjs'), '--outDir', distDir], {
      cwd: coreRoot,
    });

    assert.deepEqual(await listRelativeFiles(distDir), EXPECTED_ENTRYPOINTS);
    assert.equal(await lstat(path.join(coreDir, 'node_modules')).then(() => true, () => false), false);

    // 1. checkExecUiCli.js: valid markup, invalid markup, and missing CLI argument.
    const checkCli = path.join(distDir, 'harness-host/mcp/checkExecUiCli.js');
    const validUi = path.join(sterileCwd, 'valid.exec-ui');
    const invalidUi = path.join(sterileCwd, 'invalid.exec-ui');
    await writeFile(validUi, '<card title="Status"><text>Ready</text></card>\n');
    await writeFile(invalidUi, '<card title="Broken"><text>unclosed');
    const baseEnv = { HOME: sterileHome, PATH: '/usr/bin:/bin' };

    const validRes = await execFile(process.execPath, [checkCli, '--file', validUi], { cwd: sterileCwd, env: baseEnv });
    assert.equal(JSON.parse(validRes.stdout).ok, true);
    const invalidRes = await execFile(process.execPath, [checkCli, '--file', invalidUi], { cwd: sterileCwd, env: baseEnv });
    assert.equal(JSON.parse(invalidRes.stdout).ok, false);
    assert.equal(await execFile(process.execPath, [checkCli], { cwd: sterileCwd, env: baseEnv }).then(() => 0, (e) => e.code), 1);

    // 2. extension.js: jiti CJS wrapper compatibility + terminal native MCP + managed path parity.
    const bundledExtension = await realpath(path.join(distDir, 'harness-host/packs/pi/mcp/extension.js'));
    assert.ok(piMcpExtensionPath().endsWith('extension.ts') || piMcpExtensionPath().endsWith('extension.js'));
    assert.equal(isExecPiMcpExtensionPath(path.join(coreRoot, 'dist/harness-host/packs/pi/mcp/extension.js')), true);
    assert.equal(isExecPiMcpExtensionPath(bundledExtension), false);

    const extSource = await readFile(bundledExtension, 'utf8');
    const cjsBody = extSource
      .replace(/^import\s*\{([^}]+)\}\s*from\s*["']([^"']+)["'];?$/gm, (_, specs, mod) =>
        `const {${specs.replace(/\bas\b/g, ':')}} = require(${JSON.stringify(mod)});`)
      .replace(/^export\s*\{[\s\S]*?\};?$/gm, '')
      .replace(/\bimport\.meta\.url\b/g, '"file:///extension.js"');
    assert.doesNotThrow(() => new Function('exports', 'require', 'module', '__filename', '__dirname', cjsBody));

    const mockExecMcp = path.join(binDir, 'exec-mcp');
    await writeFile(mockExecMcp, `#!${process.execPath}
import readline from 'node:readline';
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const req = JSON.parse(line);
  if (req.id === undefined) return;
  let result = {};
  if (req.method === 'initialize') result = { protocolVersion: req.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'exec', version: '1.0.0' } };
  if (req.method === 'tools/list') result = { tools: [{ name: 'exec_ui', description: 'Check UI', inputSchema: { type: 'object', properties: { source: { type: 'string' } } } }] };
  if (req.method === 'tools/call') result = { isError: false, content: [{ type: 'text', text: 'mcp-ok:' + req.params.name }] };
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }) + '\\n');
});
`);
    await chmod(mockExecMcp, 0o755);

    const extProbe = [
      `const mod = await import(${JSON.stringify(pathToFileURL(bundledExtension).href)});`,
      'const handlers = new Map(); const tools = new Map(); let active = [];',
      'const pi = {',
      '  on: (ev, fn) => handlers.set(ev, fn),',
      '  registerTool: (def) => tools.set(def.name, { ...def, sourceInfo: { path: mod.PI_MCP_EXTENSION_PATH } }),',
      '  getAllTools: () => [...tools.values()],',
      '  getActiveTools: () => [...active],',
      '  setActiveTools: (next) => { active = [...next]; },',
      '};',
      'mod.default(pi);',
      `await handlers.get('session_start')({}, { cwd: ${JSON.stringify(sterileCwd)}, sessionManager: { getSessionFile: () => null } });`,
      'const out = await tools.get("exec_ui").execute("1", { source: "<card/>" }, new AbortController().signal);',
      'await handlers.get("session_shutdown")({ reason: "quit" });',
      'process.stdout.write(JSON.stringify({ path: mod.PI_MCP_EXTENSION_PATH, text: out.content[0].text }) + "\\n");',
    ].join('\n');
    const extRes = await execFile(process.execPath, ['--input-type=module', '--eval', extProbe], {
      cwd: sterileCwd,
      env: { ...baseEnv, EXEC_PI_NATIVE_MCP: '1', EXEC_MCP_COMMAND: mockExecMcp, EXEC_WORKSPACE_PATH: sterileCwd },
    });
    assert.deepEqual(JSON.parse(extRes.stdout.trim()), { path: bundledExtension, text: 'mcp-ok:exec_ui' });

    // 3. harness-host/main.js: ready handshake + managed Pi session resolves canonical bundled extension.js with no src/.
    const piArgsLog = path.join(sterileRoot, 'pi-args.json');
    const mockPi = path.join(binDir, 'pi');
    await writeFile(mockPi, `#!${process.execPath}
import fs from 'node:fs';
import readline from 'node:readline';
fs.writeFileSync(${JSON.stringify(piArgsLog)}, JSON.stringify(process.argv.slice(2)));
const pipe = fs.createReadStream(null, { fd: 3, encoding: 'utf8' });
const out = fs.createWriteStream(null, { fd: 3 });
out.write('{"id":"1","type":"catalog"}\\n');
readline.createInterface({ input: pipe }).on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.id === '1' && msg.result) {
    out.write(JSON.stringify({ id: '2', type: 'ready', revision: msg.result.revision, sessionFile: '/tmp/s.jsonl', toolNames: msg.result.tools.map((t) => t.name) }) + '\\n');
  }
});
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const cmd = JSON.parse(line);
  const data = cmd.type === 'get_state' ? { sessionFile: '/tmp/s.jsonl', isStreaming: false, thinkingLevel: 'medium', model: null } : { models: [], commands: [] };
  process.stdout.write(JSON.stringify({ id: cmd.id, type: 'response', command: cmd.type, success: true, data }) + '\\n');
});
`);
    await chmod(mockPi, 0o755);

    const hostChild = spawn(process.execPath, [path.join(distDir, 'harness-host/main.js')], {
      cwd: sterileCwd,
      env: { ...baseEnv, EXEC_MCP_COMMAND: mockExecMcp, EXEC_HARNESS_EXECUTABLES_JSON: JSON.stringify({ pi: mockPi }) },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const hostIter = createInterface({ input: hostChild.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]();
    const nextHostFrame = async () => JSON.parse((await hostIter.next()).value as string);
    hostChild.stdin.write(`${JSON.stringify({ t: 'hello', v: HARNESS_PROTOCOL_VERSION })}\n`);
    const hostReady = await nextHostFrame();
    assert.equal(hostReady.t, 'ready');
    assert.ok(hostReady.packs.includes('pi'));

    hostChild.stdin.write(`${JSON.stringify({
      t: 'request', id: 'req-1', payload: { op: 'session.create', sessionId: 's-pi', threadId: 't-pi', harnessId: 'pi', worktreePath: sterileCwd },
    })}\n`);
    assert.equal((await nextHostFrame()).ok, true);
    const spawnedPiArgs = JSON.parse(await readFile(piArgsLog, 'utf8')) as string[];
    const extFlagIdx = spawnedPiArgs.indexOf('--extension');
    assert.ok(extFlagIdx >= 0);
    assert.equal(await realpath(spawnedPiArgs[extFlagIdx + 1]), bundledExtension);

    hostChild.stdin.write('{"t":"shutdown"}\n');
    hostChild.stdin.end();
    assert.equal(await new Promise<number | null>((res) => hostChild.once('exit', (c) => res(c))), 0);

    // 4. voice-input/main.js: 2-level resolveEngineBinary() + --loopback + ws CJS WebSocket upgrade.
    const engineBin = path.join(harnessRoot, 'engine/target/release/exec-audiod');
    await mkdir(path.dirname(engineBin), { recursive: true });
    await writeFile(engineBin, `#!${process.execPath}
if (!process.argv.includes('--loopback')) process.exit(2);
const send = (obj) => {
  const payload = Buffer.from(JSON.stringify(obj), 'utf8');
  const header = Buffer.alloc(5);
  header.writeUInt32LE(1 + payload.length, 0);
  header[4] = 1;
  process.stdout.write(Buffer.concat([header, payload]));
};
let buf = Buffer.alloc(0);
process.stdin.on('data', (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  while (buf.length >= 5) {
    const len = buf.readUInt32LE(0);
    if (buf.length < 4 + len) break;
    const msg = JSON.parse(buf.subarray(5, 4 + len).toString('utf8'));
    buf = buf.subarray(4 + len);
    if (msg.t === 'hello' && msg.v === 3) send({ t: 'ready', v: 3, aec: 'none' });
    if (msg.t === 'shutdown') process.exit(0);
  }
});
`);
    await chmod(engineBin, 0o755);

    let resolveUpgrade!: (auth: string) => void;
    const upgraded = new Promise<string>((res) => {
      resolveUpgrade = res;
    });
    const upgradedSockets = new Set<Duplex>();
    const wsServer = http.createServer();
    wsServer.on('upgrade', (req, socket) => {
      upgradedSockets.add(socket);
      if (req.url === '/v1/voice/live') {
        const auth = String(req.headers.authorization ?? '');
        const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
        socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
        resolveUpgrade(auth);
      } else socket.destroy();
    });
    await new Promise<void>((res) => wsServer.listen(0, '127.0.0.1', () => res()));
    const port = (wsServer.address() as { port: number }).port;

    try {
      const voiceChild = spawn(process.execPath, [path.join(distDir, 'voice-input/main.js')], {
        cwd: sterileCwd,
        env: { ...baseEnv, EXEC_AUDIO_ENGINE_LOOPBACK: '1', EXEC_API_BASE_URL: `http://127.0.0.1:${port}` },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const voiceExit = new Promise<number | null>((res) => voiceChild.once('exit', (c) => res(c)));
      voiceChild.stdin.write(`${JSON.stringify({ t: 'hello', v: VOICE_INPUT_PROTOCOL_VERSION })}\n`);
      for await (const line of createInterface({ input: voiceChild.stdout, crlfDelay: Infinity })) {
        const msg = JSON.parse(line);
        if (msg.t === 'ready') {
          assert.equal(msg.engine_ok, true);
          voiceChild.stdin.write(`${JSON.stringify({ t: 'auth_session', access_token: 'tok-ws', expires_at: Math.floor(Date.now() / 1000) + 600, generation: 1 })}\n`);
          voiceChild.stdin.write('{"t":"bind_conversation","conversation_id":"c1","spoken_replies":true}\n{"t":"ptt_start"}\n');
          break;
        }
      }
      assert.equal(await upgraded, 'Bearer tok-ws');
      voiceChild.stdin.write('{"t":"shutdown"}\n');
      voiceChild.stdin.end();
      for (const s of upgradedSockets) s.destroy();
      assert.equal(await voiceExit, 0);
    } finally {
      for (const s of upgradedSockets) s.destroy();
      wsServer.closeAllConnections();
      await new Promise<void>((res) => wsServer.close(() => res()));
    }
  } finally {
    await rm(sterileRoot, { recursive: true, force: true });
  }
});
