import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SpawnFn } from '../src/harness-host/transport/childProcessChannel.js';

export async function ownedServerFixture(healthy = true) {
  const root = await mkdtemp(join(tmpdir(), 'exec-opencode-close-'));
  const script = join(root, 'server.cjs');
  await writeFile(script, `
const http = require('node:http');
const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
const expected = 'Basic ' + Buffer.from('exec:' + process.env.OPENCODE_SERVER_PASSWORD).toString('base64');
process.on('SIGTERM', () => {});
const server = http.createServer((request, response) => {
  if (request.headers.authorization !== expected) { response.writeHead(401); response.end(); return; }
  response.setHeader('Content-Type', 'application/json');
  response.end(JSON.stringify({healthy:${JSON.stringify(healthy)}}));
});
server.listen(port, '127.0.0.1', () => {
  process.stdout.write('opencode server listening on http://127.0.0.1:' + server.address().port + '\\n');
});
`, { flag: 'wx' });
  const children: Array<{ child: ChildProcess; stop: (signal: NodeJS.Signals) => boolean; exited: Promise<void> }> = [];
  const spawnFn: SpawnFn = (_command, args, options) => {
    const child = spawn(process.execPath, [script, ...args], options);
    const stop = child.kill.bind(child);
    let refusedKill = false;
    child.kill = signal => {
      if (signal === 'SIGKILL' && !refusedKill) { refusedKill = true; return false; }
      return stop(signal);
    };
    const exited = new Promise<void>((resolve, reject) => {
      child.once('exit', () => resolve()); child.once('error', reject);
    });
    children.push({ child, stop, exited });
    return child;
  };
  return {
    children,
    options: { command: process.execPath, cwd: root, spawnFn, logTag: 'owned-fixture', log: () => {},
      portAttempts: 3, startTimeoutMs: healthy ? 5_000 : 500 },
    async cleanup() {
      for (const { child, stop } of children) {
        // Exact retained Child only; never signal a numeric group after reap.
        if (child.exitCode === null && child.signalCode === null) stop('SIGKILL');
      }
      await Promise.all(children.map(entry => entry.exited));
      await rm(root, { recursive: true, force: true });
    },
  };
}
