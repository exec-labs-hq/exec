import {act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {afterEach,beforeEach,expect,test,vi} from 'vitest';
import {useNotificationOpener} from '../useNotificationOpener.js';
const mocks=vi.hoisted(()=>({resolve:vi.fn(),take:vi.fn(),notice:vi.fn(),listeners:new Map<string,()=>void>()}));
vi.mock('../../api.js',()=>({resolveNotificationTarget:mocks.resolve}));
vi.mock('../../../loops/public.js',()=>({publishLoopsNotice:mocks.notice}));
vi.mock('../../../../platform/tauri/client.js',()=>({invokeFinite:mocks.take}));
vi.mock('../../../../platform/tauri/events.js',()=>({on:(name:string,handler:()=>void)=>{mocks.listeners.set(name,handler);return Promise.resolve(()=>mocks.listeners.delete(name));}}));
let root:Root;let host:HTMLDivElement;let open:(id:string)=>Promise<void>;const navigate=vi.fn();
function Probe({user,native=false}:{user:string|null;native?:boolean}){open=useNotificationOpener(user,navigate,native);return null;}
beforeEach(()=>{Reflect.set(globalThis,'IS_REACT_ACT_ENVIRONMENT',true);host=document.createElement('div');document.body.append(host);root=createRoot(host);mocks.take.mockResolvedValue(null);});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.clearAllMocks();mocks.listeners.clear();});
test('a late resolution cannot navigate a different account, including same-user reentry',async()=>{
 let finish!:(value:unknown)=>void;mocks.resolve.mockReturnValue(new Promise(resolve=>{finish=resolve;}));
 await act(async()=>root.render(<Probe user="a"/>));const pending=open('opaque');
 await act(async()=>root.render(<Probe user="b"/>));await act(async()=>root.render(<Probe user="a"/>));
 await act(async()=>{finish({kind:'loop_run',loopId:'foreign',runId:'run'});await pending;});expect(navigate).not.toHaveBeenCalled();
});
test('cold activation waits for sign-in and ignores broadcast identifiers',async()=>{
 await act(async()=>root.render(<Probe user={null} native/>));expect(mocks.take).not.toHaveBeenCalled();
 mocks.take.mockResolvedValueOnce('owned-id').mockResolvedValue(null);mocks.resolve.mockResolvedValue({kind:'loop_run',loopId:'loop',runId:'run'});
 await act(async()=>root.render(<Probe user="a" native/>));expect(mocks.resolve).toHaveBeenCalledWith('owned-id');expect(navigate).toHaveBeenCalledWith('loop-run:loop:run');
 await act(async()=>mocks.listeners.get('exec://notification-activation')?.());expect(mocks.resolve).toHaveBeenCalledTimes(1);
});
test('a deleted target goes to Loops with its saved notice and signed-out clicks do nothing',async()=>{
 mocks.resolve.mockResolvedValue({kind:'loops_index',notice:'This Loop was deleted.'});await act(async()=>root.render(<Probe user="a"/>));await act(async()=>open('id'));
 expect(navigate).toHaveBeenCalledWith('loops');expect(mocks.notice).toHaveBeenCalledWith('This Loop was deleted.');
 await act(async()=>root.render(<Probe user={null}/>));await open('id');expect(mocks.resolve).toHaveBeenCalledTimes(1);
});
