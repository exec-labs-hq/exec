/** Opt-in installed-vendor startup probe; never sends a prompt or calls a model. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PiAdapter } from '../src/harness-host/packs/pi/adapter.js';

const binary = process.env.EXEC_PI_SMOKE_BINARY;

test('two installed Pi swarm workers start concurrently with scoped tools and read-only native tools', {
  skip: !binary, timeout: 20_000,
}, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'exec-pi-swarm-'));
  const command = join(directory, 'exec-mcp');
  const priorCommand = process.env.EXEC_MCP_COMMAND;
  const priorSocket = process.env.EXEC_MCP_SOCKET;
  const children: ReturnType<typeof spawn>[] = [];
  const tokens = ['swarm_worker_a', 'swarm_worker_b'];
  const sessions: Awaited<ReturnType<PiAdapter['create']>>['session'][] = [];
  const emitted: unknown[] = [];
  await writeFile(command, `#!${process.execPath}
import readline from 'node:readline';
readline.createInterface({input:process.stdin}).on('line',line=>{
 const q=JSON.parse(line); if(q.id===undefined)return;
 let result={};
 if(q.method==='initialize')result={protocolVersion:q.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'exec',version:'test'}};
 if(q.method==='tools/list')result={tools:['orchestration_status','orchestration_send','orchestration_wait','browser_read'].map(name=>({name,inputSchema:{type:'object'}}))};
 process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:q.id,result})+'\\n');
});
`);
  await chmod(command, 0o700);
  for (const token of tokens) await mkdir(join(directory, token));
  process.env.EXEC_MCP_COMMAND = command;
  delete process.env.EXEC_MCP_SOCKET;
  const adapter = new PiAdapter({
    emit: (_session, event) => emitted.push(event),
    executablePath: binary,
    spawnFn: (program, args, options) => {
      assert.deepEqual(args.slice(0, 4), ['--mode', 'rpc', '--tools',
        'read,grep,find,ls,orchestration_status,orchestration_send,orchestration_wait,browser_read']);
      assert.ok(args.includes('--extension'));
      assert.ok(tokens.every((token) => !JSON.stringify(options.env).includes(token)));
      const child = spawn(program, args, {
        ...options,
        env: { ...options.env, PI_CODING_AGENT_DIR: join(directory, tokens[children.length]!) },
      });
      children.push(child);
      return child;
    },
  });
  try {
    const results = await Promise.allSettled(tokens.map(async (token) => {
      const ready = await adapter.create({
        sessionId: token, bindingGeneration: 1, threadId: 'swarm',
        worktreePath: directory, mcpToken: token, filePolicy: 'read_only',
      });
      sessions.push(ready.session);
      return ready;
    }));
    assert.ok(results.every((result) => result.status === 'fulfilled'), JSON.stringify(results));
    assert.equal(sessions.length, 2);
    assert.ok(sessions.every((session) => session.nativeSessionId?.startsWith(directory)));
    assert.equal(new Set(sessions.map((session) => session.nativeSessionId)).size, 2);
    assert.ok(tokens.every((token) => !JSON.stringify(emitted).includes(token)));
    await Promise.all(sessions.map((session) => adapter.close(session)));
    assert.ok(children.every((child) => child.exitCode !== null || child.signalCode !== null));
  } finally {
    await Promise.allSettled(sessions.map((session) => adapter.close(session)));
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    if (priorCommand === undefined) delete process.env.EXEC_MCP_COMMAND; else process.env.EXEC_MCP_COMMAND = priorCommand;
    if (priorSocket === undefined) delete process.env.EXEC_MCP_SOCKET; else process.env.EXEC_MCP_SOCKET = priorSocket;
    await rm(directory, { recursive: true, force: true });
  }
});
