import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SpawnFn } from '../src/harness-host/transport/childProcessChannel.js';

/** Owned launch recorder, not an installed OpenCode or MCP vendor proof. */
export async function environmentFixture(outputText?: string) {
  const directory = await mkdtemp(join(tmpdir(), 'exec-opencode-env-'));
  const script = join(directory, 'parent.cjs');
  const recorder = join(directory, 'recorder.cjs');
  await writeFile(recorder, `
const fs = require('node:fs');
fs.writeFileSync(process.argv[2], JSON.stringify({
  token: process.env.EXEC_MCP_TOKEN ?? null,
  config: process.env.OPENCODE_CONFIG_CONTENT ?? null,
}), {flag:'wx',mode:0o600});
`, { flag: 'wx', mode: 0o600 });
  await writeFile(script, `
const http = require('node:http');
const path = require('node:path');
const {spawn} = require('node:child_process');
const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
const expected = 'Basic ' + Buffer.from('exec:' + process.env.OPENCODE_SERVER_PASSWORD).toString('base64');
const output = ${JSON.stringify(outputText ?? '')};
if (output) { process.stdout.write(output); process.stderr.write(output); }
const statuses = {};
const children = new Set();
function record(file, environment = {}) {
  return new Promise((resolve, reject) => {
    // Source-backed MCP environment inheritance boundary, using owned Node only.
    const child = spawn(process.execPath, [path.join(__dirname,'recorder.cjs'), path.join(__dirname,file)], {
      env: {...process.env,...environment}, stdio:'ignore', detached:false,
    });
    children.add(child);
    child.once('error', reject);
    child.once('exit', code => { children.delete(child); code === 0 ? resolve() : reject(new Error('Recorder failed')); });
  });
}
const server = http.createServer(async (request, response) => {
  if (request.headers.authorization !== expected) { response.writeHead(401); response.end(); return; }
  response.setHeader('Content-Type','application/json');
  if (request.url === '/mcp' && request.method === 'POST') {
    let body = '';
    for await (const chunk of request) { body += chunk; if (body.length > 262144) { response.writeHead(413); response.end('{}'); return; } }
    const {name,config} = JSON.parse(body);
    require('node:fs').writeFileSync(path.join(__dirname,'attachment.json'), JSON.stringify({name,config}), {flag:'wx',mode:0o600});
    await record('scoped.json', config.environment);
    statuses[name] = {status:'connected'};
    response.end(JSON.stringify(statuses));
  } else if (request.url === '/mcp') response.end(JSON.stringify(statuses));
  else if (request.url === '/global/health') response.end('{"healthy":true}');
  else if (request.url === '/session') response.end('{"id":"owned-native-session"}');
  else if (request.url === '/command') response.end('[]');
  else if (request.url === '/config/providers') response.end('{"providers":[],"default":{}}');
  else if (request.url === '/event') { response.setHeader('Content-Type','text/event-stream'); response.flushHeaders(); }
  else response.end('{}');
});
process.on('SIGTERM', () => {
  const exits = [...children].map(child => new Promise(resolve => {
    child.once('exit', resolve);
    child.kill('SIGKILL');
  }));
  server.closeAllConnections();
  server.close(() => Promise.all(exits).then(() => process.exit(0)));
});
record('unrelated.json').then(() => server.listen(port,'127.0.0.1', () => {
  process.stdout.write('\\nopencode server listening on http://127.0.0.1:' + server.address().port + '\\n');
})).catch(() => process.exit(1));
`, { flag: 'wx', mode: 0o600 });
  const children: Array<{ child: ChildProcess; exited: Promise<void> }> = [];
  let outputReady!: () => void;
  const diagnosticsReady = new Promise<void>(resolve => { outputReady = resolve; });
  if (!outputText) outputReady();
  const spawnFn: SpawnFn = (_command, args, options) => {
    const child = spawn(process.execPath, [script, ...args], options);
    const observed = new Set<string>();
    const observe = (stream: string) => {
      observed.add(stream);
      if (observed.size === 2) outputReady();
    };
    child.stdout?.once('data', () => observe('stdout'));
    child.stderr?.once('data', () => observe('stderr'));
    const exited = new Promise<void>((resolve, reject) => {
      child.once('exit', () => resolve());
      child.once('error', reject);
    });
    children.push({ child, exited });
    return child;
  };
  return {
    directory, children, spawnFn, diagnosticsReady,
    async read(file: string): Promise<unknown> { return JSON.parse(await readFile(join(directory, file), 'utf8')); },
    async cleanup() {
      for (const { child } of children) {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      }
      const timer = setTimeout(() => {
        for (const { child } of children) {
          if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        }
      }, 2_000);
      try { await Promise.all(children.map(entry => entry.exited)); }
      finally { clearTimeout(timer); await rm(directory, { recursive: true, force: true }); }
    },
  };
}
