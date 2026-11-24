import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { LoopRunSnapshot } from '../model/run-page.js';
import { useLoopRunStart } from '../runtime/useLoopRunStart.js';
const mocks=vi.hoisted(()=>({snapshot:null as LoopRunSnapshot|null}));
vi.mock('../runtime/useLoopRun.js',()=>({useLoopRun:()=>({snapshot:mocks.snapshot,error:null})}));
vi.mock('../api/run-page.js',()=>({loopRunStart:vi.fn()}));
let host:HTMLDivElement;let root:Root;let current:ReturnType<typeof useLoopRunStart>;
function Probe({open}:{open:(threadId:string,conversationId:string)=>void}){current=useLoopRunStart('loop-1',open);return null;}
function snapshot(phase:'queued'|'preparing'|'running'|'settled'):LoopRunSnapshot {
  return {loop:{id:'loop-1',name:'Dependency drift',goal:'Dependencies current',schedulePaused:false,pauseSource:null,pauseReason:null},run:{id:'run-5',number:5,pursuitId:'pursuit-1',phase,outcome:null,verdict:null,startedAtMs:1,endedAtMs:null,resumedBy:null},pause:null,events:[],workspace:{threadId:'thread-1',branch:'loop-worktree',archived:false,conversationId:'conversation-1'},resume:{allowed:false,refusal:null,messageRequired:false},summary:null,report:null};
}
beforeEach(()=>{Reflect.set(globalThis,'IS_REACT_ACT_ENVIRONMENT',true);host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();mocks.snapshot=null;});
test('a conversation allocated during preparation does not make the workspace ready',async()=>{
  for(const phase of ['queued','preparing'] as const){
    mocks.snapshot=snapshot(phase);const open=vi.fn();
    await act(async()=>root.render(<Probe open={open}/>));
    expect(current.canOpenWorkspace).toBe(false);
    await act(async()=>current.openWorkspace());
    expect(open).not.toHaveBeenCalled();
  }
});
test('a kept settled workspace does not replace the next Run primary action',async()=>{
  mocks.snapshot=snapshot('settled');const open=vi.fn();
  await act(async()=>root.render(<Probe open={open}/>));
  expect(current.canOpenWorkspace).toBe(false);
  await act(async()=>current.openWorkspace());expect(open).not.toHaveBeenCalled();
});
test('only a live running bound session exposes the detail primary workspace action',async()=>{
  mocks.snapshot=snapshot('running');const open=vi.fn();
  await act(async()=>root.render(<Probe open={open}/>));
  expect(current.canOpenWorkspace).toBe(true);
  await act(async()=>current.openWorkspace());
  expect(open).toHaveBeenCalledExactlyOnceWith('thread-1','conversation-1');
});
