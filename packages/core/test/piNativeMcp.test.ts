import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { installPiMcpExtension, PI_MCP_EXTENSION_PATH } from '../src/harness-host/packs/pi/mcp/extension.js';
import type { PiExtensionAPI, PiExtensionContext } from '../src/harness-host/packs/pi/mcp/extensionTypes.js';

const core = process.cwd();

for (const recover of [false, true]) test(`native Pi ${recover ? 'recovers from an empty startup catalog' : 'registers without fd3'}, reuses its child across reload and closes it on quit`,
  { timeout: 12_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'exec-native-pi-'));
  const command = join(root, 'exec-mcp');
  const starts = join(root, 'starts');
  const recovered = join(root, 'recovered');
  const script = join(root, 'extension.mts');
  await writeFile(command, `#!${process.execPath}
import readline from 'node:readline';import {appendFileSync,existsSync} from 'node:fs';
appendFileSync('${starts}',String(process.pid)+'\\n');
if(${recover}){const timer=setInterval(()=>{if(existsSync('${recovered}')){clearInterval(timer);process.stdout.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/tools/list_changed'})+'\\n')}},10);timer.unref()}
readline.createInterface({input:process.stdin}).on('line',line=>{
 const q=JSON.parse(line);if(q.id===undefined)return;let result={};
 if(q.method==='initialize')result={protocolVersion:q.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'exec',version:'1'},instructions:'Use Canvas and artifact tools.'};
 if(q.method==='tools/list')result={tools:${recover}&&!existsSync('${recovered}')?[]:['canvas_list','artifact_list','canvas_open'].map(name=>({name,inputSchema:{type:'object',properties:{create:{type:'object',properties:{title:{type:'string'}}}}}}))};
 if(q.method==='tools/call')result={content:[{type:'text',text:JSON.stringify({name:q.params.name,args:q.params.arguments,hasToken:!!process.env.EXEC_MCP_TOKEN,pid:process.pid})}]};
 process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:q.id,result})+'\\n');
});

`);
  await chmod(command, 0o700);
  await writeFile(script, `
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import extension,{PI_MCP_EXTENSION_PATH} from '${core}/src/harness-host/packs/pi/mcp/extension.ts';
let handlers=new Map(),tools=new Map(),active=[];
const api={on:(name,handler)=>handlers.set(name,handler),getAllTools:()=>[...tools.values()],getActiveTools:()=>active,setActiveTools:names=>{active=names},registerTool:tool=>tools.set(tool.name,{...tool,sourceInfo:{path:PI_MCP_EXTENSION_PATH}})};
const ctx={cwd:'${root}',sessionManager:{getSessionFile:()=>'/native-session'},abort:()=>{throw new Error('Native tools were not ready')}};
const timer=setTimeout(()=>{console.log(JSON.stringify({error:'Native extension did not attach without fd3.'}));process.exit(1)},4000);
try{
 extension(api);await handlers.get('session_start')?.({},ctx);
 if(${recover}){
  assert.equal(tools.size,0,'An empty startup catalog must stay unavailable');
  await assert.rejects(()=>handlers.get('before_agent_start')({systemPrompt:''},ctx),/Native tools were not ready/);
  await writeFile('${recovered}','ready');
  const deadline=Date.now()+2000;
  while(true){try{await handlers.get('before_agent_start')({systemPrompt:''},ctx);break}catch(error){if(Date.now()>=deadline)throw error;await new Promise(resolve=>setTimeout(resolve,20))}}
 }
 assert.ok(tools.has('canvas_list'),'Canvas tools were not registered');
 const first=await tools.get('canvas_open').execute('call',{create:{title:'Poster'}});
 const result=JSON.parse(first.content[0].text);
 assert.equal(result.hasToken,false);assert.deepEqual(result.args,{create:{title:'Poster'}});
 await handlers.get('session_shutdown')?.({reason:'reload'},ctx);process.kill(result.pid,0);
 handlers=new Map();tools=new Map();active=[];extension(api);await handlers.get('session_start')?.({},ctx);
 assert.ok(tools.has('artifact_list'),'Artifact tools were not reattached');
 const second=JSON.parse((await tools.get('artifact_list').execute('call2',{})).content[0].text);
 assert.equal(result.pid,second.pid,'Reload started another MCP child');
 await handlers.get('session_shutdown')?.({reason:'quit'},ctx);
 assert.throws(()=>process.kill(result.pid,0));
 clearTimeout(timer);console.log(JSON.stringify({registered:true,reloaded:true,closed:true}));process.exit(0);
}catch(error){clearTimeout(timer);console.log(JSON.stringify({error:error.message}));process.exit(1)}
`);
  try {
    const env: Record<string, string | undefined> = { ...process.env, EXEC_PI_NATIVE_MCP: '1', EXEC_MCP_COMMAND: command,
      EXEC_WORKSPACE_PATH: root, EXEC_MCP_TOKEN: 'AmbientOtherSessionProof' };
    delete env.EXEC_PI_MCP_FD;
    const outcome = await new Promise<{ code: number | null; output: string }>((resolve, reject) => {
      const child = spawn(process.execPath, ['--import', join(core, 'node_modules/tsx/dist/loader.mjs'), script],
        { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
      let output = '';
      child.stdout.on('data', bytes => { output += String(bytes); });
      child.stderr.on('data', () => undefined);
      child.once('error', reject);
      child.once('exit', code => resolve({ code, output }));
    });
    assert.equal(outcome.code, 0, outcome.output);
    assert.deepEqual(JSON.parse(outcome.output.trim()), { registered: true, reloaded: true, closed: true });
    assert.equal((await readFile(starts, 'utf8')).trim().split('\n').length, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('native Pi blocks the turn when registration acknowledgement fails', async () => {
  const handlers = new Map<string, (event: any, context: PiExtensionContext) => any>();
  const tools = new Map<string, any>();
  let active: string[] = [];
  let failReady = false;
  let aborted = 0;
  let calls = 0;
  const api: PiExtensionAPI = {
    on: (name, handler) => handlers.set(name, handler),
    registerTool: tool => tools.set(tool.name, { ...tool, sourceInfo: { path: PI_MCP_EXTENSION_PATH } }),
    getAllTools: () => [...tools.values()], getActiveTools: () => active,
    setActiveTools: names => { active = names; },
  };
  const context: PiExtensionContext = {
    cwd: '/project', sessionManager: { getSessionFile: () => undefined },
    abort: () => { aborted += 1; },
  };
  installPiMcpExtension(api, { generation: 0, wire: { required: true, request: async request => {
    if (request.type === 'catalog') return { revision: 1, scoped: false, resumeSessionFile: null,
      worktreePath: '/project', instructions: '', tools: [{ name: 'canvas_list', inputSchema: { type: 'object' } }] };
    if (request.type === 'ready' && failReady && !request.error) throw new Error('Registration acknowledgement failed');
    if (request.type === 'call') calls += 1;
    return { content: [{ type: 'text', text: 'ready' }] };
  } } });
  await handlers.get('session_start')!({}, context);
  failReady = true;
  await assert.rejects(handlers.get('before_agent_start')!({ systemPrompt: '' }, context), /acknowledgement failed/);
  assert.equal(aborted, 1);
  assert.equal(handlers.get('tool_call')!({ toolName: 'canvas_list' }, context).block, true);
  await assert.rejects(tools.get('canvas_list').execute('call', {}), /no longer available/);
  assert.equal(calls, 0);
  failReady = false;
  await handlers.get('before_agent_start')!({ systemPrompt: '' }, context);
  await tools.get('canvas_list').execute('call', {});
  assert.equal(calls, 1);
});
