import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { LoopRunSnapshot } from '../model/run-page.js';
import { useLoopRunStart } from '../runtime/useLoopRunStart.js';
const mocks=vi.hoisted(()=>({start:vi.fn(),snapshot:null as LoopRunSnapshot|null}));
vi.mock('../api/run-page.js',()=>({loopRunStart:mocks.start}));
vi.mock('../runtime/useLoopRun.js',()=>({useLoopRun:()=>({snapshot:mocks.snapshot,error:null})}));
function snapshot(phase:'running'|'needs_human'):LoopRunSnapshot {
  return {loop:{id:'loop-1',name:'Dependency drift',goal:'Dependencies current',schedulePaused:false,pauseSource:null,pauseReason:null},run:{id:'run-5',number:5,pursuitId:'pursuit-1',phase,outcome:null,verdict:null,startedAtMs:1,endedAtMs:null,resumedBy:null},pause:null,events:[],workspace:{threadId:'thread-1',branch:'loop-worktree',archived:false,conversationId:'conversation-1'},resume:{allowed:phase==='needs_human',refusal:null,messageRequired:false},summary:null,report:null};
}
let host:HTMLDivElement;let root:Root;let current:ReturnType<typeof useLoopRunStart>;
const startWithRunNavigation: (loopId:string,open?:(threadId:string,conversationId:string)=>void,onOpenRun?:(loopId:string,runId:string)=>void)=>ReturnType<typeof useLoopRunStart> = useLoopRunStart;
function Probe({open,onOpenRun}:{open:(threadId:string,conversationId:string)=>void;onOpenRun?:(loopId:string,runId:string)=>void}){current=startWithRunNavigation('loop-1',open,onOpenRun);return null;}
beforeEach(()=>{Reflect.set(globalThis,'IS_REACT_ACT_ENVIRONMENT',true);host=document.createElement('div');document.body.append(host);root=createRoot(host);mocks.start.mockResolvedValue({runId:'run-5',admitted:true,reasonCode:null});});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();mocks.snapshot=null;vi.clearAllMocks();});
test('a start that pauses with a bound session never auto-opens the main workspace',async()=>{
  mocks.snapshot=snapshot('needs_human');const open=vi.fn();
  await act(async()=>root.render(<Probe open={open}/>));
  await act(async()=>{await current.start();});
  expect(open).not.toHaveBeenCalled();
});
test('a paused Run cannot advertise the main workspace as its ready action',async()=>{
  mocks.snapshot=snapshot('needs_human');
  await act(async()=>root.render(<Probe open={vi.fn()}/>));
  await act(async()=>{await current.start();});
  expect(current.canOpenWorkspace).toBe(false);
});
test('a running bound session still opens the exact workspace conversation',async()=>{
  mocks.snapshot=snapshot('running');const open=vi.fn();
  await act(async()=>root.render(<Probe open={open}/>));
  await act(async()=>{await current.start();});
  expect(open).toHaveBeenCalledExactlyOnceWith('thread-1','conversation-1');
});
test('a paused start routes to its exact Run page for the issue and answer',async()=>{
  const paused=snapshot('needs_human');
  paused.pause={code:'awaiting_input',title:'The agent needs your answer',happened:'The Run paused',issue:'Choose the registry',next:'Answer and resume',detail:null,occurredAtMs:1,awaitingInput:true,question:'Which registry?'};
  mocks.snapshot=paused;const open=vi.fn();const onOpenRun=vi.fn();
  await act(async()=>root.render(<Probe open={open} onOpenRun={onOpenRun}/>));
  await act(async()=>{await current.start();});
  expect(onOpenRun).toHaveBeenCalledExactlyOnceWith('loop-1','run-5');
  expect(open).not.toHaveBeenCalled();
});
