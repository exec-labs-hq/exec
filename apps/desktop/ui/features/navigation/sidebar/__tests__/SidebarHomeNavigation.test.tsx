import { act, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { TaskSummary } from '../../../../entities/harness/model/tasks.js';
import { SidebarHost } from '../SidebarHost.js';
import { DEFAULT_PANELS, type SidebarPanels, type SidebarProps } from '../model.js';

const createBot = vi.hoisted(() => vi.fn());
const setPanels = vi.hoisted(() => vi.fn());
let panels: SidebarPanels = DEFAULT_PANELS;

vi.mock('../../../tasks/public.js', () => ({useBotCreation:()=>createBot,PersonalBotIdentityDialog:()=>null}));
vi.mock('../../command-palette/ExecCommandPalette.js', () => ({
  ExecCommandPalette: ({onNavigate}:{onNavigate:(target:string)=>void}) => <div>
    <button type="button" onClick={()=>onNavigate('new')}>Palette New bot</button>
    <button type="button" onClick={()=>onNavigate('home')}>Palette Home</button>
  </div>,
}));
vi.mock('../SidebarRepositoryPanel.js', () => ({SidebarRepositoryPanel:()=>null}));
vi.mock('../SidebarAccountButton.js', () => ({SidebarAccountButton:()=>null}));
vi.mock('@clerk/react', () => ({useUser:()=>({user:null})}));
vi.mock('../useThreadSessions.js', () => ({useThreadSessions:()=>({activeParallelCount:0})}));
vi.mock('../../../orchestration/public.js', () => ({useOptionalOrchestration:()=>null}));
vi.mock('../useSidebarController.js', () => ({useSidebarController:()=>({
  attentionCount:0,memoryAttentionCount:0,openRepositoryTarget:vi.fn(),paletteOpen:false,panels,
  repositoryMenuAnchor:createRef<HTMLButtonElement>(),repositoryMenuOpen:false,setPaletteOpen:vi.fn(),setPanels,
  setRepositoryMenuOpen:vi.fn(),startRepositoryWork:vi.fn(),startWidthDrag:vi.fn(),
})}));
vi.mock('@astryxdesign/core/Icon', () => ({Icon:()=> <span />}));
vi.mock('@astryxdesign/core/Tooltip', () => ({Tooltip:({children}:{children:React.ReactNode})=>children}));

Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(()=>{
  vi.clearAllMocks();
  panels=DEFAULT_PANELS;
  setPanels.mockImplementation((next: React.SetStateAction<SidebarPanels>)=>{panels=typeof next==='function'?next(panels):next;});
  host=document.createElement('div');
  document.body.append(host);
  root=createRoot(host);
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();});

const task = (conversationId: string, purpose?: 'personal'): TaskSummary => ({
  conversationId, scopeId: 's', title: conversationId, purpose, harnessDisplayName: null, modelDisplayName: null, state: 'idle', updatedAt: 1,
});

async function show(collapsed:boolean, overrides: Partial<SidebarProps> = {}) {
  const props: SidebarProps = {
    workspace:{version:1,repositories:[],threads:[]},activeThreadId:null,selectedRepositoryId:null,
    activeTaskConversationId:'research',activePage:'live',collapsed,width:240,onResizeWidth:vi.fn(),onNavigate:vi.fn(),
    onRepositoryAction:vi.fn(),onStartRepositoryWork:vi.fn(),onRemoveThread:vi.fn(),onDeleteRepository:vi.fn(),
    taskState:{tasks:[],nextCursor:null},onOpenTask:vi.fn(),
    ...overrides,
  };
  await act(async()=>root.render(<SidebarHost {...props} />));
  return props;
}
const button = (name:string) => {
  const target=[...host.querySelectorAll<HTMLButtonElement>('button')].find(item=>item.getAttribute('aria-label')===name||item.textContent===name);
  if(!target) throw new Error(`Missing ${name}`);
  return target;
};

test.each([false,true])('Home retains the new-work navigation path while explicit bot actions open setup (collapsed=%s)',async collapsed=>{
  const props=await show(collapsed);
  await act(async()=>button('Home').click());
  expect(props.onNavigate).toHaveBeenCalledExactlyOnceWith('new');
  expect(createBot).not.toHaveBeenCalled();
  await act(async()=>button('New bot').click());
  expect(createBot).toHaveBeenCalledExactlyOnceWith('sidebar');
  expect(props.onNavigate).toHaveBeenCalledTimes(1);
  if(!collapsed) {
    await act(async()=>button('Create bot').click());
    expect(createBot).toHaveBeenCalledTimes(2);
    expect(props.onNavigate).toHaveBeenCalledTimes(1);
  }
});

test('palette New bot still opens setup and palette Home stays a navigation destination',async()=>{
  const props=await show(false);
  await act(async()=>button('Palette New bot').click());
  expect(createBot).toHaveBeenCalledExactlyOnceWith('sidebar');
  expect(props.onNavigate).not.toHaveBeenCalled();
  await act(async()=>button('Palette Home').click());
  expect(props.onNavigate).toHaveBeenCalledExactlyOnceWith('home');
  expect(createBot).toHaveBeenCalledTimes(1);
});

test('collapsed Bots expands the sidebar onto the Bots panel when Projects was open',async()=>{
  panels={repositoriesCollapsed:false,tasksCollapsed:true};
  const onExpand=vi.fn();
  await show(true,{onExpand,activeTaskConversationId:null,activePage:''});
  await act(async()=>button('Bots').click());
  expect(setPanels).toHaveBeenCalledExactlyOnceWith({repositoriesCollapsed:true,tasksCollapsed:false});
  expect(onExpand).toHaveBeenCalledOnce();
  expect(setPanels.mock.invocationCallOrder[0]!).toBeLessThan(onExpand.mock.invocationCallOrder[0]!);

  await show(false,{onExpand,activeTaskConversationId:null,activePage:''});
  expect(host.querySelector('[aria-controls="sidebar-tasks"]')?.getAttribute('aria-expanded')).toBe('true');
  const tasksPanel=host.querySelector<HTMLElement>('#sidebar-tasks')!;
  expect(tasksPanel.getAttribute('aria-hidden')).toBe('false');
  expect(tasksPanel.inert).toBe(false);

  await show(true,{onExpand:undefined,activeTaskConversationId:null,activePage:''});
  expect(host.querySelector('[aria-label^="Bots"]')).toBeNull();
});

test('collapsed Bots highlight tracks live loaded and off-page bots, keeps legacy tasks on Earlier tasks, and clears on pages',async()=>{
  const taskState={scopeId:'s',tasks:[task('bot-1','personal'),task('legacy-1')],nextCursor:'c2'};
  const onExpand=vi.fn();

  await show(true,{onExpand,taskState,activeTaskConversationId:'bot-1',activePage:''});
  expect(button('Bots').getAttribute('data-active')).toBe('true');
  expect(button('Bots').getAttribute('aria-current')).toBe('true');
  expect(button('Earlier tasks').className).not.toContain('bg-accent');

  await show(true,{onExpand,taskState,activeTaskConversationId:'bot-off-page',activePage:''});
  expect(button('Bots').getAttribute('data-active')).toBe('true');
  expect(button('Bots').getAttribute('aria-current')).toBe('true');
  expect(button('Earlier tasks').className).not.toContain('bg-accent');

  await show(true,{onExpand,taskState,activeTaskConversationId:'legacy-1',activePage:''});
  expect(button('Earlier tasks').className).toContain('bg-accent');
  expect(button('Bots').getAttribute('data-active')).toBeNull();
  expect(button('Bots').getAttribute('aria-current')).toBeNull();
  expect(button('Bots').className).not.toContain('bg-accent');

  for (const activePage of ['plans','settings']) {
    await show(true,{onExpand,taskState,activeTaskConversationId:'bot-1',activePage});
    expect(button('Bots').getAttribute('data-active')).toBeNull();
    expect(button('Bots').getAttribute('aria-current')).toBeNull();
    expect(button('Bots').className).not.toContain('bg-accent');
  }
});
