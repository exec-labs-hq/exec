import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type * as acp from '@agentclientprotocol/sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { COPILOT_ACP_DIALECT } from '../src/harness-host/packs/copilot/dialect.js';
import { openAcpConnection } from '../src/harness-host/packs/acp/acpSessionSetup.js';

const token = 'SyntheticConversationCapability_123';
const sdk = join(process.cwd(), 'node_modules/@modelcontextprotocol/sdk/dist/esm');
const peer = `#!${process.execPath}
import readline from 'node:readline';
import {Client} from '${sdk}/client/index.js';
import {StreamableHTTPClientTransport} from '${sdk}/client/streamableHttp.js';
const peers=[];
readline.createInterface({input:process.stdin}).on('line', async line=>{
 const q=JSON.parse(line);if(q.id===undefined)return;
 let result={};
 try {
 if(q.method==='initialize')result={protocolVersion:1,agentCapabilities:{mcpCapabilities:{http:true}}};
 if(q.method==='session/new'){
  const descriptor=q.params.mcpServers[0];
  if(descriptor?.type!=='http')throw new Error('Rejecting non-http/sse MCP server from client');
  const client=new Client({name:'http-only-acp-fixture',version:'1'}, {capabilities:{}});
  const headers=Object.fromEntries(descriptor.headers.map(h=>[h.name,h.value]));
  await client.connect(new StreamableHTTPClientTransport(new URL(descriptor.url),{requestInit:{headers}}));peers.push(client);
  const listed=await client.listTools();
  const called=await client.callTool({name:'canvas_open',arguments:{create:{title:'Poster'}}});
  const other=q.params.mcpServers[1];
  const sibling=new Client({name:'unrelated-fixture',version:'1'},{capabilities:{}});
  await sibling.connect(new StreamableHTTPClientTransport(new URL(other.url),{requestInit:{headers:Object.fromEntries(other.headers.map(h=>[h.name,h.value]))}}));peers.push(sibling);
  const siblingCalled=await sibling.callTool({name:'canvas_open',arguments:{create:{title:'Sibling'}}});
  result={sessionId:'fixture-session',_meta:{descriptor,listed,called,siblingCalled,parentHasToken:Object.values(process.env).some(value=>value==='${token}'||value==='SyntheticCustomSecret_123')}};
 }
 process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:q.id,result})+'\\n');
 }catch(error){process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:q.id,error:{code:-32602,message:error.message}})+'\\n')}
});
process.stdin.on('end',()=>Promise.allSettled(peers.map(p=>p.close())).finally(()=>process.exit(0)));
`;

test('Copilot receives authenticated HTTP tools while only the owned stdio child receives the grant',
  { timeout: 15_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'exec-copilot-http-'));
  const command = join(root, 'exec-mcp');
  const agent = join(root, 'http-only-agent');
  const marker = join(root, 'calls');
  await writeFile(agent, peer);
  await writeFile(command, `#!${process.execPath}
import readline from 'node:readline';import {appendFileSync} from 'node:fs';
readline.createInterface({input:process.stdin}).on('line',line=>{
 const q=JSON.parse(line);if(q.id===undefined)return;let result={};
 if(q.method==='initialize')result={protocolVersion:q.params.protocolVersion,capabilities:{tools:{listChanged:true}},serverInfo:{name:'exec',version:'1'},instructions:'Canvas fixture guidance'};
 if(q.method==='tools/list')result={tools:[{name:'canvas_open',inputSchema:{type:'object',properties:{create:{type:'object'}},required:['create']}}]};
 if(q.method==='tools/call'){appendFileSync('${marker}','call\\n');result={content:[{type:'text',text:JSON.stringify({tokenMatches:process.env.EXEC_MCP_TOKEN==='${token}',customMatches:process.env.EXAMPLE_API_KEY==='SyntheticCustomSecret_123',args:q.params.arguments,pid:process.pid})}]};}
 process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:q.id,result})+'\\n');
});
`);
  await Promise.all([chmod(agent, 0o700), chmod(command, 0o700)]);
  const servers: acp.McpServer[] = [
    { name: 'exec', command, args: [], env: [{ name: 'EXEC_MCP_TOKEN', value: token }] },
    { name: 'saved-server', command, args: [], env: [{ name: 'EXAMPLE_API_KEY', value: 'SyntheticCustomSecret_123' }] },
  ];
  let connection: Awaited<ReturnType<typeof openAcpConnection>> | undefined;
  let downstreamPid = 0;
  let signalClosed!: () => void;
  const disconnected = new Promise<void>(resolve => { signalClosed = resolve; });
  try {
    connection = await openAcpConnection({ command: agent, args: [], logTag: 'copilot-http-test',
      request: { sessionId: 'test', bindingGeneration: 1, threadId: 'test', worktreePath: root },
      callbacks: { onSessionUpdate: () => undefined,
        onPermissionRequest: async () => ({ outcome: { outcome: 'cancelled' } }), onClosed: signalClosed },
      exitRequired: true, dialect: COPILOT_ACP_DIALECT, mcpServers: servers,
    } as Parameters<typeof openAcpConnection>[0] & { mcpServers: acp.McpServer[] });
    const transformed = (connection as typeof connection & { mcpServers?: acp.McpServer[] }).mcpServers ?? servers;
    const created = await connection.client.newSession({ cwd: root, mcpServers: transformed });
    const probe = created._meta as Record<string, unknown>;
    assert.equal(probe.parentHasToken, false);
    const descriptor = probe.descriptor as acp.McpServerHttp;
    const url = descriptor.url;
    assert.equal(new URL(url).hostname, '127.0.0.1');
    assert.ok(!JSON.stringify(descriptor).includes(token));
    const value = JSON.parse((probe.called as { content: { text: string }[] }).content[0]!.text);
    assert.equal(value.tokenMatches, true);
    assert.equal(value.customMatches, false);
    assert.deepEqual(value.args, { create: { title: 'Poster' } });
    downstreamPid = value.pid;
    const sibling = JSON.parse((probe.siblingCalled as { content: { text: string }[] }).content[0]!.text);
    assert.equal(sibling.tokenMatches, false);
    assert.equal(sibling.customMatches, true);
    const headers = Object.fromEntries(descriptor.headers.map(header => [header.name, header.value]));
    assert.equal((await fetch(url, { method: 'POST', body: '{}' })).status, 401);
    assert.equal((await fetch(url, { method: 'POST', headers: { ...headers, Origin: 'https://untrusted.example' }, body: '{}' })).status, 403);
    assert.equal((await fetch(url, { method: 'POST', headers, body: 'x'.repeat(1_048_577) })).status, 413);
    assert.equal(await readFile(marker, 'utf8'), 'call\ncall\n');
    for (let index = 0; index < 3; index += 1) {
      const reconnected = new Client({ name: 'reconnect-fixture', version: '1' }, { capabilities: {} });
      try {
        await reconnected.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
        assert.equal((await reconnected.listTools()).tools[0]?.name, 'canvas_open');
      } finally { await reconnected.close(); }
    }
    process.kill(downstreamPid, 'SIGTERM');
    await Promise.race([disconnected, new Promise<never>((_, reject) => {
      const timer = setTimeout(() => reject(new Error('ACP did not observe its tool process failure.')), 2_000);
      timer.unref();
    })]);
    await connection.close();
    assert.throws(() => process.kill(downstreamPid, 0));
    assert.throws(() => process.kill(sibling.pid, 0));
    await assert.rejects(fetch(url));
  } finally {
    await connection?.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('failed HTTP tool startup cleans the unused vendor environment overlay', { timeout: 10_000 }, async () => {
  let cleaned = 0;
  await assert.rejects(openAcpConnection({
    command: '/missing/http-only-agent', args: [], logTag: 'copilot-http-test',
    request: { sessionId: 'failed-start', bindingGeneration: 1, threadId: 'test', worktreePath: tmpdir() },
    callbacks: { onSessionUpdate: () => undefined,
      onPermissionRequest: async () => ({ outcome: { outcome: 'cancelled' } }), onClosed: () => undefined },
    exitRequired: true,
    dialect: { ...COPILOT_ACP_DIALECT, resolveChildEnvironment: () => ({ cleanup: () => { cleaned += 1; } }) },
    mcpServers: [{ name: 'exec', command: '/missing/exec-mcp', args: [], env: [] }],
  }), /connected tools could not be started/);
  assert.equal(cleaned, 1);
});
