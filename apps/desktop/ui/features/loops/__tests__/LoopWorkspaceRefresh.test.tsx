import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Workspace } from '../../../entities/workspace/model/workspace.js';
import { useLoopWorkspaceRefresh } from '../runtime/useLoopWorkspaceRefresh.js';
const mocks=vi.hoisted(()=>({load:vi.fn(),listen:vi.fn()}));
vi.mock('../../../platform/tauri/projects/workspace.js',()=>({loadWorkspace:mocks.load}));
vi.mock('../../../platform/tauri/events.js',()=>({on:mocks.listen}));
const empty:Workspace={version:1,repositories:[],threads:[]};
function snapshot(id:string):Workspace{return {...empty,threads:[{id,repositoryId:'repo-1',title:id,branch:id,worktreePath:'/tmp/fixture',state:'active',lastActive:1,pinned:false,createdAt:1,updatedAt:1}]};}
function pending(){let resolve!:(value:Workspace)=>void;let reject!:(error:Error)=>void;const promise=new Promise<Workspace>((yes,no)=>{resolve=yes;reject=no;});void promise.catch(()=>undefined);return {promise,resolve,reject};}
let host:HTMLDivElement;let root:Root;let refresh:()=>void;
let loaded:boolean;
const listeners=new Map<string,()=>void>();const unlisten=vi.fn();
function Probe({userId,onSnapshot,onError}:{userId:string|null;onSnapshot:(value:Workspace)=>void;onError?:()=>void}){({ refresh, loaded } = useLoopWorkspaceRefresh({userId,onSnapshot,onError}));return null;}
beforeEach(()=>{
  Reflect.set(globalThis,'IS_REACT_ACT_ENVIRONMENT',true);host=document.createElement('div');document.body.append(host);root=createRoot(host);
  mocks.listen.mockImplementation(async(name:string,callback:()=>void)=>{listeners.set(name,callback);return unlisten;});
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();listeners.clear();vi.clearAllMocks();});
async function render(userId:string|null,onSnapshot:(value:Workspace)=>void,onError?:()=>void){await act(async()=>root.render(<Probe userId={userId} onSnapshot={onSnapshot} onError={onError}/>));}
test('signed-out ownership clears old workspaces and issues no reads or subscriptions',async()=>{
  const onSnapshot=vi.fn();await render(null,onSnapshot);refresh();
  expect(onSnapshot).toHaveBeenLastCalledWith(empty);
  expect(mocks.load).not.toHaveBeenCalled();expect(mocks.listen).not.toHaveBeenCalled();
});
test('owner mount clears the previous view then hydrates the native workspace',async()=>{
  const read=pending();mocks.load.mockReturnValue(read.promise);const onSnapshot=vi.fn();
  await render('user-a',onSnapshot);
  expect(loaded).toBe(false);
  expect(onSnapshot).toHaveBeenCalledExactlyOnceWith(empty);expect(mocks.load).toHaveBeenCalledTimes(1);
  await act(async()=>read.resolve(snapshot('a-thread')));
  expect(onSnapshot).toHaveBeenLastCalledWith(snapshot('a-thread'));
  expect(loaded).toBe(true);
  expect([...listeners.keys()]).toEqual(['exec://loops-changed','exec://loop-run-changed']);
});
test('event bursts keep one in-flight read and one trailing refresh',async()=>{
  const first=pending();const second=pending();mocks.load.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const onSnapshot=vi.fn();await render('user-a',onSnapshot);
  await act(async()=>{for(let i=0;i<25;i++){listeners.get('exec://loops-changed')?.();listeners.get('exec://loop-run-changed')?.();refresh();}});
  expect(mocks.load).toHaveBeenCalledTimes(1);
  await act(async()=>first.resolve(snapshot('before-pause')));
  expect(mocks.load).toHaveBeenCalledTimes(2);
  await act(async()=>second.resolve(snapshot('paused-thread')));
  expect(onSnapshot).toHaveBeenLastCalledWith(snapshot('paused-thread'));expect(mocks.load).toHaveBeenCalledTimes(2);
});
test('old-owner receipt and events cannot write into the new account',async()=>{
  const a=pending();const b=pending();mocks.load.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
  const onSnapshot=vi.fn();await render('user-a',onSnapshot);const oldEvent=listeners.get('exec://loops-changed');
  await render('user-b',onSnapshot);onSnapshot.mockClear();
  await act(async()=>{oldEvent?.();a.resolve(snapshot('private-a'));});
  expect(onSnapshot).not.toHaveBeenCalled();expect(mocks.load).toHaveBeenCalledTimes(2);
  await act(async()=>b.resolve(snapshot('b-thread')));
  expect(onSnapshot).toHaveBeenCalledExactlyOnceWith(snapshot('b-thread'));
});
test('sign-out invalidates an unfinished read and its error callback',async()=>{
  const a=pending();mocks.load.mockReturnValueOnce(a.promise);const onSnapshot=vi.fn();const onError=vi.fn();
  await render('user-a',onSnapshot,onError);await render(null,onSnapshot,onError);onSnapshot.mockClear();
  await act(async()=>a.reject(new Error('the old account could not load')));
  expect(onSnapshot).not.toHaveBeenCalled();expect(onError).not.toHaveBeenCalled();expect(unlisten).toHaveBeenCalledTimes(2);
});
test('callback updates do not resubscribe or lose an in-flight owner receipt',async()=>{
  const a=pending();mocks.load.mockReturnValueOnce(a.promise);const oldCallback=vi.fn();const nextCallback=vi.fn();
  await render('user-a',oldCallback);await render('user-a',nextCallback);
  await act(async()=>a.resolve(snapshot('a-thread')));
  expect(oldCallback).toHaveBeenCalledExactlyOnceWith(empty);expect(nextCallback).toHaveBeenCalledExactlyOnceWith(snapshot('a-thread'));
  expect(mocks.load).toHaveBeenCalledTimes(1);expect(mocks.listen).toHaveBeenCalledTimes(2);
});
test('the active owner can retry after a read failure',async()=>{
  mocks.load.mockRejectedValueOnce(new Error('temporary')).mockResolvedValueOnce(snapshot('a-thread'));
  const onSnapshot=vi.fn();const onError=vi.fn();await render('user-a',onSnapshot,onError);
  expect(loaded).toBe(false);
  expect(onError).toHaveBeenCalledOnce();await act(async()=>refresh());
  expect(loaded).toBe(true);
  expect(onSnapshot).toHaveBeenLastCalledWith(snapshot('a-thread'));
});
