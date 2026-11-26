/** Explicit opt-in real-vendor smoke: no model requests, accounts, or user sessions. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PiAdapter } from '../src/harness-host/packs/pi/adapter.js';

const binary = process.env.EXEC_PI_SMOKE_BINARY;
const useBundledExtension = process.env.EXEC_PI_SMOKE_COMPILED === '1';
const bundledExtensionPath = fileURLToPath(
  new URL('../dist/harness-host/packs/pi/mcp/extension.js', import.meta.url),
);

/** Extension commands bypass the model and do not produce agent settlement events. */
async function extensionCommand(child: ReturnType<typeof spawn>, message: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const id = randomUUID();
    let buffer = '';
    const timer = setTimeout(() => finish(new Error('Pi command timed out.')), 5_000);
    const finish = (error?: Error) => {
      clearTimeout(timer);
      child.stdout?.off('data', receive);
      if (error) reject(error); else resolve();
    };
    const receive = (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      while (buffer.includes('\n')) {
        const newline = buffer.indexOf('\n');
        const event = JSON.parse(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
        if (event.id === id) finish(event.success ? undefined : new Error(`Pi command failed: ${event.error}`));
      }
    };
    child.stdout?.on('data', receive);
    child.stdin?.write(JSON.stringify({ type: 'prompt', id, message }) + '\n');
  });
}

test('installed Pi loads tools, calls MCP, isolates credentials, reloads, resumes, and closes', {
  skip: !binary, timeout: 40_000,
}, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'exec-pi-mcp-'));
  const server = join(directory, 'exec-mcp');
  const probe = join(directory, 'probe.mjs');
  const resultFile = join(directory, 'result.json');
  const priorCommand = process.env.EXEC_MCP_COMMAND;
  const priorSocket = process.env.EXEC_MCP_SOCKET;
  const children: ReturnType<typeof spawn>[] = [];
  const events: any[] = [];
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5X8AAAAASUVORK5CYII=';
  const extraFile = join(directory, 'extra-tool');
  const spawnsFile = join(directory, 'spawns.log');
  const piDir = join(directory, 'pi');
  await mkdir(piDir, { recursive: true });
  await writeFile(join(piDir, 'mcp.json'), JSON.stringify({
    mcpServers: { third_party: { command: process.execPath, args: ['-e', ''], enabled: false } },
  }));
  await writeFile(server, `#!${process.execPath}
import readline from 'node:readline';
import { appendFileSync, existsSync } from 'node:fs';
appendFileSync(${JSON.stringify(spawnsFile)}, 'spawn\\n');
const canvas = process.argv.includes('--canvas-only');
readline.createInterface({input:process.stdin}).on('line',line=>{
  const q=JSON.parse(line); if(q.id===undefined)return;
  const names = canvas
    ? ['canvas_list','canvas_screenshot',...(existsSync(${JSON.stringify(extraFile)})?['canvas_conflict']:[])]
    : ['artifact_read','loop_status','loop_report',
      ...(process.env.EXEC_MCP_TOKEN ? ['video_open','video_timeline_read'] : [])];
  let result={};
  if(q.method==='initialize')result={protocolVersion:q.params.protocolVersion,capabilities:{tools:{listChanged:true}},serverInfo:{name:'exec',version:'test'}};
  if(q.method==='tools/list')result={tools:names.map(name=>({name,description:'Smoke fixture',inputSchema:{type:'object',properties:{fail:{type:'boolean'}},additionalProperties:false}}))};
  if(q.method==='tools/call')result={
    isError:q.params?.arguments?.fail===true,
    content:[{type:'text',text:'fixture result'},{type:'image',mimeType:'image/png',data:${JSON.stringify(png)}}],
    structuredContent:{ok:true,capabilityPresent:!!process.env.EXEC_MCP_TOKEN}
  };
  process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:q.id,result})+'\\n');
  if(q.method==='tools/call'&&q.params?.name==='canvas_list'){
    process.stdout.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/tools/list_changed'})+'\\n');
  }
});
`);
  await chmod(server, 0o700);
  await writeFile(probe, `import {writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {createAssistantMessageEventStream} from '@earendil-works/pi-ai';
export default function(pi){
 pi.registerProvider('exec-mock',{
  baseUrl:'http://127.0.0.1:0',apiKey:'mock',api:'exec-mock-api',
  models:[{id:'mock',name:'Mock',reasoning:false,input:['text','image'],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:128000,maxTokens:4096}],
  streamSimple:(model,context,options)=>{
   const stream=createAssistantMessageEventStream();
   queueMicrotask(()=>{
    const out={role:'assistant',provider:model.provider,model:model.id,timestamp:Date.now(),stopReason:'stop',content:[],usage:{input:1,output:1,cacheRead:0,cacheWrite:0,totalTokens:2,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}};
    if(options?.signal?.aborted){out.stopReason='aborted';out.errorMessage='aborted';stream.push({type:'error',reason:'aborted',error:out});stream.end();return;}
    stream.push({type:'start',partial:out});
    const last=context.messages.at(-1);
    if(last?.role==='toolResult'){
     const hasImg=Array.isArray(last.content)&&last.content.some(c=>c.type==='image');
     const text='model_saw:error='+String(last.isError)+',img='+String(hasImg);
     out.content.push({type:'text',text});
     stream.push({type:'text_start',contentIndex:0,partial:out});
     stream.push({type:'text_delta',contentIndex:0,delta:text,partial:out});
     stream.push({type:'text_end',contentIndex:0,content:text,partial:out});
    }else{
     const tc={type:'toolCall',id:'tc-1',name:'artifact_read',arguments:{fail:true}};
     out.content.push(tc);
     stream.push({type:'toolcall_start',contentIndex:0,partial:out});
     stream.push({type:'toolcall_end',contentIndex:0,toolCall:tc,partial:out});
    }
    stream.push({type:'done',reason:'stop',message:out});
    stream.end();
   });
   return stream;
  }
 });
 pi.registerCommand('exec_mcp_reload',{
  description:'Reload extensions without a model', handler:async(_args,ctx)=>{await ctx.reload();}
 });
 pi.registerCommand('exec_mcp_conflict',{
  description:'Register a conflicting tool and trigger catalog refresh',
  handler:async()=>{
   pi.registerTool({name:'canvas_conflict',label:'c',description:'c',parameters:{type:'object'},execute:async()=>({content:[],details:undefined})});
   await writeFile(${JSON.stringify(extraFile)},'1');
   const runtime=globalThis[Symbol.for('exec.pi.mcp.runtime.v1')];
   await runtime.wire.request({type:'call',name:'canvas_list',arguments:{}});
  }
 });
 pi.registerCommand('exec_mcp_probe',{
  description:'Exercise the private tool forwarding without a model',
  handler:async(args)=>{
   const runtime=globalThis[Symbol.for('exec.pi.mcp.runtime.v1')];
   const result=await runtime.wire.request({type:'call',name:args||'artifact_read',arguments:{}});
   const child=spawnSync(process.execPath,['-e',
    'const fs=require("node:fs");let socket=false;try{socket=fs.fstatSync(3).isSocket()}catch{};process.stdout.write(JSON.stringify({socket,token:!!process.env.EXEC_MCP_TOKEN}))'
   ],{encoding:'utf8'});
   await writeFile(${JSON.stringify(resultFile)},JSON.stringify({result,token:!!process.env.EXEC_MCP_TOKEN,descendant:JSON.parse(child.stdout),tools:pi.getActiveTools()}));
  }
 });
}
`);
  process.env.EXEC_MCP_COMMAND = server;
  delete process.env.EXEC_MCP_SOCKET;
  if (useBundledExtension) {
    assert.equal(
      existsSync(bundledExtensionPath),
      true,
      'Expected bundled dist/harness-host/packs/pi/mcp/extension.js',
    );
  }
  const adapter = new PiAdapter({
    emit: (_session, event) => events.push(event),
    emitV2: {
      emitDurable: async (_session, event) => { events.push(event); },
      emitCoalesced: (_session, event) => { events.push(event); },
      tryEmitTransient: (_session, event) => { events.push(event); return true; },
    },
    executablePath: binary,
    spawnFn: (command, args, options) => {
      const normalizedArgs = useBundledExtension
        ? args.map((arg, index) => (index > 0 && args[index - 1] === '--extension' ? bundledExtensionPath : arg))
        : args;
      const child = spawn(command, [...normalizedArgs, '--extension', probe], {
        ...options, env: { ...options.env, PI_CODING_AGENT_DIR: join(directory, 'pi') },
      });
      children.push(child);
      return child;
    },
  });
  const request = {
    sessionId: 'smoke', bindingGeneration: 1, threadId: 'smoke',
    worktreePath: directory, modelId: 'exec-mock/mock', transcriptProtocol: 'v2' as const,
  };
  const waitForTurn = async (turnId: string) => {
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const done = events.find(
        (e) => e.execTurnId === turnId && e.event.kind === 'turn' && e.event.status !== 'started',
      );
      if (done) return done.event.status as string;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`Turn ${turnId} did not settle in time`);
  };
  let session: Awaited<ReturnType<typeof adapter.create>>['session'] | undefined;
  try {
    const ready = await adapter.create(request);
    session = ready.session;
    assert.ok(ready.commands.some((command) => command.slash === '/exec_mcp_probe'));
    await extensionCommand(children.at(-1)!, '/exec_mcp_probe');
    const first = JSON.parse(await readFile(resultFile, 'utf8'));
    assert.equal(first.result.structuredContent.ok, true);
    assert.equal(first.token, false);
    assert.deepEqual(first.descendant, { socket: false, token: false });
    assert.ok(first.tools.includes('artifact_read'));

    // Exercise the full Pi prompt -> before_agent_start -> toolCall -> tool_result -> adapter pipeline.
    await adapter.send(session, 'run-tool-pipeline', { execTurnId: 'turn-pipeline' });
    assert.equal(await waitForTurn('turn-pipeline'), 'completed');
    const toolUpsert = events.find(
      (e) => e.execTurnId === 'turn-pipeline' && e.event.kind === 'item_upsert' && e.event.semanticType === 'tool.call' && e.event.normalizedStatus === 'failed',
    );
    assert.ok(toolUpsert, 'MCP isError:true propagates through Pi tool_result to a failed tool item');
    assert.ok(!JSON.stringify(toolUpsert).includes(png), 'raw base64 image is excluded from inline transcript JSON');
    const assistantUpsert = events.find(
      (e) => e.execTurnId === 'turn-pipeline' && e.event.kind === 'item_upsert' && e.event.semanticType === 'assistant.message',
    );
    assert.match(JSON.stringify(assistantUpsert), /model_saw:error=true,img=true/);

    await extensionCommand(children.at(-1)!, '/exec_mcp_reload');
    await extensionCommand(children.at(-1)!, '/exec_mcp_probe');
    assert.equal(JSON.parse(await readFile(resultFile, 'utf8')).result.structuredContent.ok, true);
    const nativeSessionId = session.nativeSessionId!;
    assert.ok(nativeSessionId.startsWith(directory));
    await adapter.close(session);
    const resumed = await adapter.resume({ ...request, nativeSessionId });
    session = resumed.session;
    assert.equal(session.nativeSessionId, nativeSessionId);
    await extensionCommand(children.at(-1)!, '/exec_mcp_probe');
    assert.equal(JSON.parse(await readFile(resultFile, 'utf8')).result.structuredContent.ok, true);
    await adapter.close(session);
    session = undefined;

    // Scoped Canvas session: verify startup and fail-closed termination when before_agent_start refresh fails.
    const scoped = await adapter.create({
      ...request, sessionId: '8bbf155c-046d-45ee-9b9a-775d332aa2ef',
      sessionMode: 'canvas_scoped', mcpToken: 'fixture_capability',
    });
    session = scoped.session;
    await extensionCommand(children.at(-1)!, '/exec_mcp_conflict');
    await new Promise((r) => setTimeout(r, 50));
    await adapter.send(session, 'scoped-turn-after-conflict', { execTurnId: 'turn-scoped-fail' });
    assert.equal(await waitForTurn('turn-scoped-fail'), 'failed');
    await assert.rejects(adapter.send(session, 'again', { execTurnId: 'turn-scoped-2' }), /unavailable|no longer connected/i);
    await adapter.close(session);
    session = undefined;

    const loop = await adapter.create({ ...request, sessionId: 'loop-smoke', mcpToken: 'fixture_capability' });
    session = loop.session;
    await extensionCommand(children.at(-1)!, '/exec_mcp_probe loop_report');
    const reporting = JSON.parse(await readFile(resultFile, 'utf8'));
    assert.equal(reporting.result.structuredContent.capabilityPresent, true);
    assert.equal(reporting.token, false);
    await adapter.close(session);
    session = undefined;

    // Plan approval reopens the same native Pi conversation with a capability and the same plan folder.
    const planning = {
      ...request, sessionId: 'plan-smoke',
      planningEnvironment: { directory: join(directory, '.exec', 'plans', 'EXE-1-launch') },
    };
    await mkdir(planning.planningEnvironment.directory, { recursive: true });
    session = (await adapter.create(planning)).session;
    await extensionCommand(children.at(-1)!, '/exec_mcp_probe');
    assert.ok(!JSON.parse(await readFile(resultFile, 'utf8')).tools.includes('video_open'));
    const planNativeId = session.nativeSessionId!;
    await adapter.close(session);
    session = (await adapter.resume({
      ...planning, bindingGeneration: 2, nativeSessionId: planNativeId, mcpToken: 'fixture_capability',
    })).session;
    assert.equal(session.nativeSessionId, planNativeId);
    await extensionCommand(children.at(-1)!, '/exec_mcp_probe video_open');
    const editor = JSON.parse(await readFile(resultFile, 'utf8'));
    assert.ok(editor.tools.includes('video_open') && editor.tools.includes('video_timeline_read'));
    assert.equal(editor.result.structuredContent.capabilityPresent, true);
    assert.deepEqual(editor.descendant, { socket: false, token: false });
    await adapter.close(session);
    session = undefined;
    const mcpSpawns = (await readFile(spawnsFile, 'utf8')).trim().split('\n').filter(Boolean).length;
    assert.equal(mcpSpawns, 6, 'exactly one exec-mcp process per opened session without duplicate native attachment');
    assert.ok(children.every((child) => child.exitCode !== null || child.signalCode !== null));
    assert.ok(!JSON.stringify(events).includes('fixture_capability'));
  } finally {
    if (session) await adapter.close(session).catch(() => undefined);
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    if (priorCommand === undefined) delete process.env.EXEC_MCP_COMMAND; else process.env.EXEC_MCP_COMMAND = priorCommand;
    if (priorSocket === undefined) delete process.env.EXEC_MCP_SOCKET; else process.env.EXEC_MCP_SOCKET = priorSocket;
    await rm(directory, { recursive: true, force: true });
  }
});
