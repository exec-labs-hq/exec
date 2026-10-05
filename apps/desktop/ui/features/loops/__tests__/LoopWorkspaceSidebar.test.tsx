import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { loopWorkspacePresentation, type LoopWorkspaceMetadata } from '../model/sidebar-workspace.js';
import { LoopWorkspacePausedAction, LoopWorkspaceSidebarMark } from '../components/LoopWorkspaceSidebar.js';

const kept: LoopWorkspaceMetadata = {state: 'active', loopId: 'loop-1', loopName: 'Dependency drift', loopRunId: 'run-5', loopRunPhase: 'settled', loopNeedsHuman: false};
const paused: LoopWorkspaceMetadata = {...kept, loopRunPhase: 'needs_human', loopNeedsHuman: true};
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {await act(async () => root.unmount()); host.remove();});

test('a retained settled Loop workspace keeps the Loop glyph and provenance', async () => {
  expect(loopWorkspacePresentation(kept)).toEqual({label: 'From Loop: Dependency drift', needsHuman: false, pausedRun: null});
  await act(async () => root.render(<LoopWorkspaceSidebarMark thread={kept} />));
  expect(host.querySelector('[aria-label="From Loop: Dependency drift"]')).not.toBeNull();
  expect(host.querySelector('svg')).not.toBeNull();
});

test('ordinary and archived workspaces have no Loop mark or Run action', async () => {
  for (const thread of [{state: 'active'} as const, {...paused, state: 'archived'} as const, {...paused, state: 'archiving'} as const]) {
    expect(loopWorkspacePresentation(thread)).toBeNull();
    await act(async () => root.render(<><LoopWorkspaceSidebarMark thread={thread} /><LoopWorkspacePausedAction thread={thread} onOpenLoopRun={vi.fn()} /></>));
    expect(host.textContent).toBe('');
  }
});

test('the paused action opens its authoritative Run without activating the workspace', async () => {
  const onWorkspace = vi.fn(); const onRun = vi.fn();
  await act(async () => root.render(<div onClick={onWorkspace}><LoopWorkspacePausedAction thread={paused} onOpenLoopRun={onRun} /></div>));
  const button = host.querySelector<HTMLButtonElement>('button');
  expect(button?.textContent).toBe('View Run');
  expect(button?.getAttribute('aria-label')).toBe('View paused Run for Dependency drift');
  await act(async () => button?.click());
  expect(onRun).toHaveBeenCalledExactlyOnceWith('loop-1', 'run-5');
  expect(onWorkspace).not.toHaveBeenCalled();
});

test('phase and explicit needs-human both expose the owned latest Run', () => {
  expect(loopWorkspacePresentation({...paused, loopNeedsHuman: false})?.pausedRun).toEqual({loopId:'loop-1',runId:'run-5'});
  expect(loopWorkspacePresentation({...kept, loopNeedsHuman: true})?.pausedRun).toEqual({loopId:'loop-1',runId:'run-5'});
  expect(loopWorkspacePresentation({...paused, loopRunId: null})?.pausedRun).toBeNull();
});

test('missing Run or route callback never creates a start or workspace action', async () => {
  for (const thread of [kept, {...paused, loopRunId: null}, paused]) {
    await act(async () => root.render(<LoopWorkspacePausedAction thread={thread} />));
    expect(host.querySelector('button')).toBeNull();
  }
});

test('missing Loop title has honest provenance without borrowing a workspace title', () => {
  expect(loopWorkspacePresentation({...kept, loopName: null})?.label).toBe('From Loop');
});
