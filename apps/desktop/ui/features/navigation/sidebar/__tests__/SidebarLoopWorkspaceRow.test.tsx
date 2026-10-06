import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Thread } from '../../../../entities/workspace/model/workspace.js';
import type { LoopWorkspaceMetadata } from '../../../loops/model/sidebar-workspace.js';
import { LoopWorkspaceSidebarMark, LoopWorkspacePausedAction } from '../../../loops/components/LoopWorkspaceSidebar.js';
import { SidebarSecondaryWorktreeRow } from '../SidebarSecondaryWorktreeRow.js';
vi.mock('../../../loops/public.js', () => ({LoopWorkspaceSidebarMark, LoopWorkspacePausedAction}));
const thread: Thread & LoopWorkspaceMetadata = {id:'thread-1',repositoryId:'repo-1',title:'Dependency drift - Oct 5',branch:'loop-worktree',worktreePath:'/tmp/fixture',state:'active',lastActive:1,pinned:false,createdAt:1,updatedAt:1,loopId:'loop-1',loopName:'Dependency drift',loopRunId:'run-5',loopRunPhase:'needs_human',loopNeedsHuman:true};
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {Reflect.set(globalThis,'IS_REACT_ACT_ENVIRONMENT',true);host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(async () => {await act(async () => root.unmount());host.remove();});

test('View Run is a sibling button and opens only the paused owned Run', async () => {
  const onNavigate=vi.fn(); const onOpenLoopRun=vi.fn();
  await act(async () => root.render(<SidebarSecondaryWorktreeRow thread={thread} run={undefined} onNavigate={onNavigate} onOpenLoopRun={onOpenLoopRun} />));
  const buttons=host.querySelectorAll('button');
  expect(buttons).toHaveLength(2);
  expect(buttons[1]?.parentElement).toBe(buttons[0]?.parentElement);
  expect(buttons[1]?.getAttribute('aria-label')).toBe('View paused Run for Dependency drift');
  await act(async () => buttons[1]?.click());
  expect(onOpenLoopRun).toHaveBeenCalledExactlyOnceWith('loop-1','run-5');
  expect(onNavigate).not.toHaveBeenCalled();
});

test('a kept completed row still has provenance and its normal workspace action', async () => {
  const onNavigate=vi.fn(); const onOpenLoopRun=vi.fn();
  const completed: Thread & LoopWorkspaceMetadata = {...thread,loopRunPhase:'settled',loopNeedsHuman:false};
  await act(async () => root.render(<SidebarSecondaryWorktreeRow thread={completed} run={undefined} onNavigate={onNavigate} onOpenLoopRun={onOpenLoopRun} />));
  expect(host.querySelector('[aria-label="From Loop: Dependency drift"]')).not.toBeNull();
  expect(host.querySelectorAll('button')).toHaveLength(1);
  await act(async () => host.querySelector('button')?.click());
  expect(onNavigate).toHaveBeenCalledExactlyOnceWith('thread:thread-1');
  expect(onOpenLoopRun).not.toHaveBeenCalled();
});
