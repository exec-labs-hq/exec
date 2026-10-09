import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { PlanBoardItem } from '../../plans/model/plan-board.js';
import { defaultLoopSettings } from '../model/contracts.js';
import { emptyDraft } from '../model/loop-configuration.js';
import { useLoopConfigurationOptions } from '../runtime/useLoopConfigurationOptions.js';
const mocks=vi.hoisted(()=>({plans:vi.fn()}));
vi.mock('../../agents/public.js',()=>({readLastChatAgent:()=>null,useReadyHarnesses:()=>({items:[],status:'ready'})}));
vi.mock('../../plans/public.js',()=>({planBoardList:mocks.plans}));
vi.mock('../../../platform/tauri/harness/catalog.js',()=>({getRepositoryHarnessModels:async()=>({models:[]})}));
const onUpdate=vi.fn();
const draft={...emptyDraft('repo-1'),settings:{...defaultLoopSettings(),harnessId:'codex'}};
let current:ReturnType<typeof useLoopConfigurationOptions>;
function Probe(){current=useLoopConfigurationOptions(draft,true,onUpdate);return null;}
let host:HTMLDivElement;let root:Root;
beforeEach(()=>{Reflect.set(globalThis,'IS_REACT_ACT_ENVIRONMENT',true);host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.clearAllMocks();});
function plan(id:string,updatedAt:string):PlanBoardItem {
  return {folder:id,id,kind:'feature',lane:'planned',invalidReason:null,title:id,summary:'A representative plan',updatedAt,threadId:null,authorHarnessId:null,workspaceThreadId:null,checklistDone:0,checklistTotal:2,files:[],latestReview:null};
}
test('existing plans are newest first even when the board response is grouped in another order',async()=>{
  const old=plan('OLD','2026-10-01T00:00:00Z');const latest=plan('NEW','2026-10-05T00:00:00Z');
  mocks.plans.mockResolvedValue({projectName:'Atlas',items:[old,latest],truncated:false});
  await act(async()=>root.render(<Probe/>));
  expect(current.planLoading).toBe(false);
  expect(current.plans.map(item=>item.id)).toEqual(['NEW','OLD']);
});
