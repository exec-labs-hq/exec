import { act, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useSpokenDestinations } from '../useSpokenDestinations.js';
import type { VoiceToolContext } from '../../model/voice-tools.js';
import type { PersonalDestinationPage } from '../../../../platform/tauri/harness/personal-identity.js';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const native = vi.hoisted(() => ({page:vi.fn<(q:unknown)=>Promise<PersonalDestinationPage>>(),answer:vi.fn(async()=>{})}));
vi.mock('../../../../platform/tauri/harness/personal-identity.js',()=>({harnessPersonalDestinationPage:native.page,harnessPersonalIdentityGet:vi.fn()}));
vi.mock('../../../../platform/tauri/voice.js',()=>({voiceToolResult:native.answer}));
let host:HTMLDivElement;
let root:ReturnType<typeof createRoot>;
let handle:ReturnType<typeof useSpokenDestinations>;
const choose=vi.fn();
const initial:VoiceToolContext={destination:{kind:'tasks'},projects:[],ready:[],agentPick:null,chooseDestination:choose,chooseAgent:vi.fn()};
function Harness({revision=0,account='one'}:{revision?:number;account?:string}){
 const context=useRef({...initial});
 handle=useSpokenDestinations(context,{accountId:account,selectionRevision:revision,callLive:true});
 return null;
}
beforeEach(async()=>{vi.clearAllMocks();host=document.createElement('div');document.body.append(host);root=createRoot(host);await act(async()=>root.render(<Harness/>));});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();});
const page=(id:string):PersonalDestinationPage=>({items:[{conversationId:id,scopeId:'personal',title:id,appearance:{preset:'teal',isDefault:true},harnessId:'codex',modelId:null}],nextCursor:null});
const request=(id:string)=>({callId:id,name:'switch_destination',arguments:JSON.stringify({kind:'bot',name:id})});

test('duplicate call IDs share lookup and change the destination once',async()=>{
 let finish!:(p:PersonalDestinationPage)=>void;
 native.page.mockImplementation(()=>new Promise(resolve=>{finish=resolve;}));
 handle(request('a'));handle(request('a'));
 expect(native.page).toHaveBeenCalledTimes(1);
 await act(async()=>finish(page('a')));
 expect(choose).toHaveBeenCalledTimes(1);
 expect(choose).toHaveBeenCalledWith({kind:'tasks',conversationId:'a'});
 handle(request('a'));await act(async()=>{});
 expect(choose).toHaveBeenCalledTimes(1);
});

test('a newer spoken destination owns selection even if an older lookup finishes last',async()=>{
 const pending:Array<(p:PersonalDestinationPage)=>void>=[];
 native.page.mockImplementation(()=>new Promise(resolve=>pending.push(resolve)));
 handle(request('a'));handle(request('b'));
 await act(async()=>pending[1]!(page('b')));
 await act(async()=>pending[0]!(page('a')));
 expect(choose.mock.calls).toEqual([[{kind:'tasks',conversationId:'b'}]]);
});

test('a clicked selection or account change fences a pending spoken lookup',async()=>{
 let finish!:(p:PersonalDestinationPage)=>void;
 native.page.mockImplementation(()=>new Promise(resolve=>{finish=resolve;}));
 handle(request('a'));
 await act(async()=>root.render(<Harness revision={1}/>));
 await act(async()=>finish(page('a')));
 expect(choose).not.toHaveBeenCalled();
 handle(request('b'));
 await act(async()=>root.render(<Harness revision={1} account="two"/>));
 await act(async()=>finish(page('b')));
 expect(choose).not.toHaveBeenCalled();
});
