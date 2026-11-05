import {act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {afterEach,beforeEach,expect,test,vi} from 'vitest';
import {useNotificationOpener} from '../useNotificationOpener.js';
const mocks=vi.hoisted(()=>({resolve:vi.fn(),take:vi.fn(),notice:vi.fn(),tasksNotice:vi.fn(),focus:vi.fn(),clear:vi.fn(),listeners:new Map<string,()=>void>()}));
vi.mock('../../api.js',()=>({resolveNotificationTarget:mocks.resolve}));
vi.mock('../../../tasks/public.js',()=>({publishPersonalFocus:mocks.focus,clearPersonalFocus:mocks.clear}));
vi.mock('../tasks-notice.js',()=>({publishTasksNotice:mocks.tasksNotice}));
vi.mock('../../../loops/public.js',()=>({publishLoopsNotice:mocks.notice}));
vi.mock('../../../../platform/tauri/client.js',()=>({invokeFinite:mocks.take}));
vi.mock('../../../../platform/tauri/events.js',()=>({on:(name:string,handler:()=>void)=>{mocks.listeners.set(name,handler);return Promise.resolve(()=>mocks.listeners.delete(name));}}));
let root:Root;let host:HTMLDivElement;let open:(id:string)=>Promise<void>;const navigate=vi.fn();const openTask=vi.fn();
function Probe({user,native=false}:{user:string|null;native?:boolean}){open=useNotificationOpener(user,navigate,openTask,native);return null;}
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

test('a personal chat opens as a Task, never as a project thread',async()=>{
 openTask.mockResolvedValue('opened');
 mocks.resolve.mockResolvedValue({kind:'personal_chat',chatId:'thread-1',conversationId:'conversation-1',workId:'worker-1'});
 await act(async()=>root.render(<Probe user="a"/>));await act(async()=>open('id'));
 expect(openTask).toHaveBeenCalledWith('conversation-1');
 expect(mocks.focus).toHaveBeenCalledWith({kind:'personal_chat',chatId:'thread-1',conversationId:'conversation-1',workId:'worker-1'});
 expect(navigate).not.toHaveBeenCalled();expect(mocks.notice).not.toHaveBeenCalled();
 openTask.mockClear();let finish!:(value:unknown)=>void;mocks.resolve.mockReturnValue(new Promise(resolve=>{finish=resolve;}));
 const pending=open('late');await act(async()=>root.render(<Probe user="b"/>));
 await act(async()=>{finish({kind:'personal_chat',chatId:'foreign',conversationId:'foreign-conversation'});await pending;});
 expect(openTask).not.toHaveBeenCalled();expect(navigate).not.toHaveBeenCalled();
});
test('a task native cannot open goes Home with a sentence and drops its focus request',async()=>{
 openTask.mockResolvedValue('unavailable');
 mocks.resolve.mockResolvedValue({kind:'personal_chat',chatId:'thread-1',conversationId:'conversation-1'});
 await act(async()=>root.render(<Probe user="a"/>));await act(async()=>open('id'));
 expect(navigate).toHaveBeenCalledWith('home');expect(mocks.tasksNotice).toHaveBeenCalledWith('That task is no longer available.');
 expect(mocks.clear).toHaveBeenCalled();
});
test('a refused leave drops the focus request without a notice or navigation',async()=>{
 openTask.mockResolvedValue('declined');
 mocks.resolve.mockResolvedValue({kind:'personal_chat',chatId:'thread-1',conversationId:'conversation-1'});
 await act(async()=>root.render(<Probe user="a"/>));mocks.clear.mockClear();await act(async()=>open('id'));
 expect(mocks.clear).toHaveBeenCalled();expect(navigate).not.toHaveBeenCalled();expect(mocks.tasksNotice).not.toHaveBeenCalled();
});
test('an opening failure clears focus and leaves recovery in the current view',async()=>{
 openTask.mockResolvedValue('failed');
 mocks.resolve.mockResolvedValue({kind:'personal_chat',chatId:'thread-1',conversationId:'conversation-1'});
 await act(async()=>root.render(<Probe user="a"/>));mocks.clear.mockClear();await act(async()=>open('id'));
 expect(mocks.clear).toHaveBeenCalled();expect(navigate).not.toHaveBeenCalled();expect(mocks.tasksNotice).not.toHaveBeenCalled();
});
test('a superseded open leaves the newer focus request and view alone',async()=>{
 openTask.mockResolvedValue('superseded');
 mocks.resolve.mockResolvedValue({kind:'personal_chat',chatId:'thread-1',conversationId:'conversation-1'});
 await act(async()=>root.render(<Probe user="a"/>));mocks.clear.mockClear();await act(async()=>open('id'));
 expect(mocks.clear).not.toHaveBeenCalled();expect(navigate).not.toHaveBeenCalled();expect(mocks.tasksNotice).not.toHaveBeenCalled();
});
test('an account change while the task opens suppresses its late failure notice',async()=>{
 let finish!:(value:unknown)=>void;openTask.mockReturnValue(new Promise(resolve=>{finish=resolve;}));
 mocks.resolve.mockResolvedValue({kind:'personal_chat',chatId:'thread-1',conversationId:'conversation-1'});
 await act(async()=>root.render(<Probe user="a"/>));const pending=open('id');await act(async()=>{await Promise.resolve();});
 await act(async()=>root.render(<Probe user="b"/>));mocks.clear.mockClear();
 await act(async()=>{finish('unavailable');await pending;});
 expect(navigate).not.toHaveBeenCalled();expect(mocks.tasksNotice).not.toHaveBeenCalled();expect(mocks.clear).not.toHaveBeenCalled();
});
test('a missing personal task opens Home with a Tasks notice and never Loops',async()=>{
 mocks.resolve.mockResolvedValue({kind:'personal_index',notice:'That task is no longer available.'});
 await act(async()=>root.render(<Probe user="a"/>));await act(async()=>open('id'));
 expect(navigate).toHaveBeenCalledWith('home');expect(mocks.tasksNotice).toHaveBeenCalledWith('That task is no longer available.');
 expect(navigate).not.toHaveBeenCalledWith('loops');expect(mocks.notice).not.toHaveBeenCalled();
});

test('a failed lookup falls back to Home with a neutral notice, not Loops',async()=>{
 mocks.resolve.mockRejectedValue(new Error('refused'));
 await act(async()=>root.render(<Probe user="a"/>));await act(async()=>open('id'));
 expect(navigate).toHaveBeenCalledWith('home');expect(mocks.tasksNotice).toHaveBeenCalledWith("Couldn't open this notice. Try again.");
 expect(navigate).not.toHaveBeenCalledWith('loops');
});
test('changing account drops any pending focus request',async()=>{
 await act(async()=>root.render(<Probe user="a"/>));mocks.clear.mockClear();
 await act(async()=>root.render(<Probe user="b"/>));expect(mocks.clear).toHaveBeenCalled();
});
test('the latest click wins when targets resolve in reverse order',async()=>{
 const finish:Record<string,(value:unknown)=>void>={};
 mocks.resolve.mockImplementation((id:string)=>new Promise(resolve=>{finish[id]=resolve;}));
 await act(async()=>root.render(<Probe user="a"/>));
 const first=open('first');const second=open('second');
 await act(async()=>{finish.second!({kind:'loop',loopId:'newer'});await second;});
 await act(async()=>{finish.first!({kind:'loop',loopId:'older'});await first;});
 expect(navigate.mock.calls).toEqual([['loop:newer']]);
});
test('a target resolving after unmount cannot navigate',async()=>{
 let finish!:(value:unknown)=>void;mocks.resolve.mockReturnValue(new Promise(resolve=>{finish=resolve;}));
 await act(async()=>root.render(<Probe user="a"/>));const pending=open('first');
 await act(async()=>root.unmount());
 await act(async()=>{finish({kind:'loop',loopId:'old'});await pending;});
 expect(navigate).not.toHaveBeenCalled();root=createRoot(host);
});
