import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useLoopRunResume } from '../runtime/useLoopRunResume.js';
import { runPage, resumedPage } from './LoopRun-fixtures.js';
import type { LoopRunSnapshot } from '../model/run-page.js';

const mocks = vi.hoisted(() => ({resume: vi.fn(), target: null as LoopRunSnapshot | null}));
vi.mock('../api/run-page.js', () => ({loopRunResume: mocks.resume}));
vi.mock('../runtime/useLoopRun.js', () => ({useLoopRun: (_loop: string, run: string | null) => ({snapshot: run ? mocks.target : null, error: null, refresh: vi.fn()})}));
let host: HTMLDivElement;
let root: Root;
let state: ReturnType<typeof useLoopRunResume>;
const openWorkspace = vi.fn();
const openRun = vi.fn();
function Probe() {
  const [source, setSource] = useState(runPage());
  state = useLoopRunResume({loopId:'loop-1',runId:'run-1',onBack:vi.fn(),onOpenRun:openRun,onOpenWorkspace:openWorkspace}, source, async () => {
    const updated = {...source, run:{...source.run, resumedBy:'run-2'}};
    setSource(updated); return updated;
  });
  return null;
}
beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  mocks.resume.mockResolvedValue({runId:'run-2',admitted:true,reasonCode:null});
});
afterEach(async () => {await act(async () => root.unmount()); host.remove(); vi.clearAllMocks();});
async function resume(target: LoopRunSnapshot) {
  mocks.target = target;
  await act(async () => root.render(<Probe />));
  await act(async () => state.setAnswer('Use the approved registry.'));
  await act(async () => state.resume());
}
const bound = (phase: LoopRunSnapshot['run']['phase'], paused: boolean) => resumedPage({
  run:{...resumedPage().run,phase},
  pause:paused ? runPage().pause : null,
  workspace:{threadId:'thread-1',branch:'loop-work',archived:false,conversationId:'new-conversation'},
});

test('an immediately re-paused Resume opens its Run rather than its newly bound workspace', async () => {
  await resume(bound('needs_human', true));
  expect(openWorkspace).not.toHaveBeenCalled();
  expect(state.stage).toBe('paused');
  expect(state.canOpenWorkspace).toBe(false);
  await act(async () => state.onOpenResumedRun());
  expect(openRun).toHaveBeenCalledWith('loop-1', 'run-2');
});

test('a native pause snapshot forbids workspace navigation while phase still says running', async () => {
  await resume(bound('running', true));
  expect(openWorkspace).not.toHaveBeenCalled();
  expect(state.canOpenWorkspace).toBe(false);
  await act(async () => state.onOpenBoundWorkspace());
  expect(openWorkspace).not.toHaveBeenCalled();
});

test('needs-human phase forbids workspace navigation even before pause details arrive', async () => {
  await resume(bound('needs_human', false));
  expect(openWorkspace).not.toHaveBeenCalled();
  expect(state.canOpenWorkspace).toBe(false);
});

test('an active resumed Run still opens exactly its newly bound conversation', async () => {
  await resume(bound('running', false));
  expect(openWorkspace).toHaveBeenCalledExactlyOnceWith('thread-1', 'new-conversation');
  expect(state.canOpenWorkspace).toBe(true);
  expect(openRun).not.toHaveBeenCalled();
});

test('a failed source refresh refuses to attach to an already-running receipt', async () => {
  mocks.resume.mockResolvedValueOnce({runId:'run-other',admitted:false,reasonCode:'already_running'});
  function NullRefreshProbe() {
    const [source] = useState(runPage());
    state = useLoopRunResume(
      {loopId:'loop-1',runId:'run-1',onBack:vi.fn(),onOpenRun:openRun,onOpenWorkspace:openWorkspace},
      source,
      async () => null,
    );
    return null;
  }
  mocks.target = bound('running', false);
  await act(async () => root.render(<NullRefreshProbe />));
  await act(async () => state.setAnswer('Use the approved registry.'));
  await act(async () => state.resume());
  expect(state.stage).toBe('idle');
  expect(state.error).not.toBeNull();
  expect(openWorkspace).not.toHaveBeenCalled();
});
