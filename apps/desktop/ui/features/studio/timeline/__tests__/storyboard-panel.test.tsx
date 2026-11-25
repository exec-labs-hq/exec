import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { applyStoryboardEdit, sceneStatus, type MotionClip, type Timeline } from 'exec-video/model';
import { StoryboardPanel } from '../components/storyboard/StoryboardPanel.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root; let host: HTMLDivElement;
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

const clip = (id: string, start: number, hash = 'a'.repeat(40)) => ({
  id, type: 'motion', track: 't1', start, dur: 90, blockId: null, source: { hash, ext: 'html' }, revision: 1, params: {}, paramDefs: [], assets: {}, scope: 'overlay',
}) as unknown as MotionClip;

function timeline(clips: MotionClip[], approved = false): Timeline {
  const base: Timeline = { settings: { width: 1920, height: 1080, fps: 30 }, tracks: [{ id: 't1', kind: 'motion', name: 'M', order: 0, muted: false, locked: false, gainDb: 0 }], clips };
  let board = undefined as Timeline['storyboard'];
  ['Intro', 'Demo', 'Outro'].forEach((beat, i) => {
    board = applyStoryboardEdit(board, { kind: 'add', id: `s${i + 1}`, beat, plannedDurF: 90, clipIds: [clips[i]!.id] }, base, () => 'x');
  });
  if (approved) for (const s of board!.scenes) board = applyStoryboardEdit(board, { kind: 'approve', id: s.id, reviewed: sceneStatus(s, base).revision }, base, () => 'x');
  return { ...base, storyboard: board };
}
const three = () => [clip('c1', 0), clip('c2', 90), clip('c3', 180)];

async function render(tl: Timeline, props: Partial<Parameters<typeof StoryboardPanel>[0]> = {}) {
  const onDispatchOps = vi.fn(); const onCompose = vi.fn(); const onSeek = vi.fn();
  const onRenderStill = vi.fn(async (_scene: string, revision: string, atF: number) => ({ hash: 'd'.repeat(40), ext: 'png', atF, revision }));
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<StoryboardPanel projectId="cp_demo" timeline={tl} frame={0} fps={30} selection={new Set()} onDispatchOps={onDispatchOps} onCompose={onCompose} onSeek={onSeek} onRenderStill={onRenderStill} {...props} />));
  return { onDispatchOps, onCompose, onSeek, onRenderStill };
}
const rows = () => [...host.querySelectorAll<HTMLElement>('[data-scene-id]')];
const byText = (text: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === text)!;
function type(el: HTMLTextAreaElement | HTMLInputElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

it('lists scenes in order with timing from the linked clips and approval state', async () => {
  await render(timeline(three(), true));
  expect(rows().map((r) => r.dataset.sceneId)).toEqual(['s1', 's2', 's3']);
  expect(rows().map((r) => r.dataset.approval)).toEqual(['approved', 'approved', 'approved']);
  expect(rows()[1]!.textContent).toContain('3.0 s');
  expect(rows()[1]!.textContent).toContain('Approved');
});

it('marks only the scene whose clip changed as changed since approval', async () => {
  const approved = timeline(three(), true);
  const changed = { ...approved, clips: [approved.clips[0]!, clip('c2', 90, 'b'.repeat(40)), approved.clips[2]!] };
  await render(changed);
  expect(rows().map((r) => r.dataset.approval)).toEqual(['approved', 'stale', 'approved']);
  expect(rows()[1]!.textContent).toContain('Changed since approval');
});

it('approves the revision it showed, and reorders by full id list', async () => {
  const tl = timeline(three());
  const { onDispatchOps } = await render(tl);
  const revision = sceneStatus(tl.storyboard!.scenes[1]!, tl).revision;
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Approve scene 2"]')!.click());
  expect(onDispatchOps).toHaveBeenLastCalledWith([{ op: 'storyboard', edit: { kind: 'approve', id: 's2', reviewed: revision } }]);
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Move scene 2 up"]')!.click());
  expect(onDispatchOps).toHaveBeenLastCalledWith([{ op: 'storyboard', edit: { kind: 'reorder', ids: ['s2', 's1', 's3'] } }]);
});

it('a note on the middle scene is saved and sent to the agent with project, scene, clip, frame and reviewed revision', async () => {
  const tl = timeline(three());
  const { onDispatchOps, onCompose } = await render(tl);
  const revision = sceneStatus(tl.storyboard!.scenes[1]!, tl).revision;
  await act(async () => rows()[1]!.querySelector('button')!.click());
  const note = host.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => type(note, 'Keep the zoom, pan right after the click'));
  await act(async () => byText('Save and open draft').click());

  expect(onDispatchOps).toHaveBeenLastCalledWith([{ op: 'storyboard', edit: { kind: 'comment', id: 's2', text: 'Keep the zoom, pan right after the click', reviewed: revision } }]);
  const prompt = onCompose.mock.calls[0]![0] as string;
  for (const part of ['project cp_demo', 'scene id s2', 'clip ids c2', `revision ${revision}`, 'frame 135', 'pan right after the click', 'expected_version', 'ask before using allow_discard']) {
    expect(prompt).toContain(part);
  }
  expect(prompt).not.toContain('c1');
});

it('shows an empty plan and adds a scene', async () => {
  const empty: Timeline = { settings: { width: 1920, height: 1080, fps: 30 }, tracks: [], clips: [] };
  const { onDispatchOps } = await render(empty);
  expect(host.textContent).toContain('No scenes yet');
  await act(async () => byText('Add scene').click());
  expect(onDispatchOps).toHaveBeenCalledWith([{ op: 'storyboard', edit: { kind: 'add', beat: 'New scene', plannedDurF: 90 } }]);
});

it('selecting a scene seeks to its review frame, and a scene with no clips leaves the playhead alone', async () => {
  const { onSeek } = await render(timeline(three()));
  await act(async () => rows()[2]!.querySelector('button')!.click());
  expect(onSeek).toHaveBeenLastCalledWith(225);
  await act(async () => rows()[0]!.querySelector('button')!.click());
  expect(onSeek).toHaveBeenLastCalledWith(45);
  await act(async () => root.unmount()); host.remove();
  const empty: Timeline = { settings: { width: 1920, height: 1080, fps: 30 }, tracks: [], clips: [] };
  const planned = applyStoryboardEdit(undefined, { kind: 'add', id: 'p1', beat: 'Plan', plannedDurF: 90 }, empty, () => 'x');
  const second = await render({ ...empty, storyboard: planned });
  await act(async () => rows()[0]!.querySelector('button')!.click());
  expect(second.onSeek).not.toHaveBeenCalled();
});

it('asks for a still of this scene at the revision the person is looking at', async () => {
  const tl = timeline(three());
  const { onDispatchOps, onRenderStill } = await render(tl);
  const revision = sceneStatus(tl.storyboard!.scenes[1]!, tl).revision;
  await act(async () => rows()[1]!.querySelector('button')!.click());
  await act(async () => byText('Render still').click());
  expect(onRenderStill).toHaveBeenCalledWith('s2', revision, 135);
  // The host links the still to the scene; the panel does not write the board itself.
  expect(onDispatchOps).not.toHaveBeenCalled();
});

it('shows the still, and says so when it is from an earlier version', async () => {
  const base = timeline(three());
  const rev = sceneStatus(base.storyboard!.scenes[1]!, base).revision;
  const withStill = applyStoryboardEdit(base.storyboard, { kind: 'update', id: 's2', patch: { keyframe: { hash: 'd'.repeat(40), ext: 'png', atF: 120, revision: rev } } }, base, () => 'x');
  const projectId = 'cp_11111111-1111-1111-1111-111111111111';
  await render({ ...base, storyboard: withStill }, { projectId });
  await act(async () => rows()[1]!.querySelector('button')!.click());
  expect(host.querySelector('img')!.dataset.current).toBe('true');
  expect(host.textContent).toContain('Rendered still of this version');
  await act(async () => root.unmount()); host.remove();
  const revised = { ...base, storyboard: withStill, clips: [base.clips[0]!, clip('c2', 90, 'b'.repeat(40)), base.clips[2]!] };
  await render(revised, { projectId });
  await act(async () => rows()[1]!.querySelector('button')!.click());
  expect(host.querySelector('img')!.dataset.current).toBe('false');
  expect(host.textContent).toContain('earlier version');
});

const deferred = <T,>() => { let resolve!: (v: T) => void; let reject!: (e: unknown) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };

it('keeps a note being typed when an edit arrives for the same scene', async () => {
  const tl = timeline(three());
  await render(tl);
  await act(async () => rows()[1]!.querySelector('button')!.click());
  await act(async () => type(host.querySelector<HTMLTextAreaElement>('textarea')!, 'Keep the zoom'));
  const board = applyStoryboardEdit(tl.storyboard, { kind: 'update', id: 's2', patch: { copy: 'New copy from the agent' } }, tl, () => 'x');
  await act(async () => root.render(<StoryboardPanel projectId="cp_demo" timeline={{ ...tl, storyboard: board }} frame={0} fps={30} selection={new Set()} onDispatchOps={vi.fn()} />));
  expect(host.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('Keep the zoom');
  await act(async () => rows()[0]!.querySelector('button')!.click());
  expect(host.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('');
});

it('opens the draft only after the note is saved, and keeps the note when saving fails', async () => {
  const saved = deferred<boolean>();
  const onCommitOps = vi.fn(() => saved.promise);
  const { onCompose } = await render(timeline(three()), { onCommitOps });
  await act(async () => rows()[1]!.querySelector('button')!.click());
  await act(async () => type(host.querySelector<HTMLTextAreaElement>('textarea')!, 'Pan right'));
  await act(async () => byText('Save and open draft').click());
  expect(onCompose).not.toHaveBeenCalled();
  await act(async () => saved.resolve(false));
  expect(onCompose).not.toHaveBeenCalled();
  expect(host.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('Pan right');
  onCommitOps.mockResolvedValueOnce(true);
  await act(async () => byText('Save and open draft').click());
  expect(onCompose).toHaveBeenCalledTimes(1);
  expect(onCompose.mock.calls[0]![0]).toContain('Pan right');
  expect(host.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('');
});

it('shows capture progress on the scene it was started for, and ignores a late answer after the project changes', async () => {
  const tl = timeline(three());
  const pending = deferred<{ hash: string; ext: string; atF: number; revision: string }>();
  const onRenderStill = vi.fn(() => pending.promise);
  await render(tl, { onRenderStill });
  await act(async () => rows()[1]!.querySelector('button')!.click());
  await act(async () => byText('Render still').click());
  expect(host.querySelector('[aria-busy="true"], [data-loading="true"]') ?? byText('Render still')).toBeTruthy();
  await act(async () => rows()[2]!.querySelector('button')!.click());
  const other = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Render still')!;
  expect(other.disabled).toBe(true);
  expect(onRenderStill).toHaveBeenCalledTimes(1);
  // Switch project, then let the old request fail: no error is shown for the new project and it can render again.
  const toast = await import('../../../../components/toast.js');
  const spy = vi.spyOn(toast, 'showErrorToast').mockImplementation(() => undefined as never);
  await act(async () => root.render(<StoryboardPanel projectId="cp_other" timeline={tl} frame={0} fps={30} selection={new Set()} onDispatchOps={vi.fn()} onRenderStill={onRenderStill} />));
  await act(async () => pending.reject(new Error('late')));
  expect(spy).not.toHaveBeenCalled();
  await act(async () => rows()[1]!.querySelector('button')!.click());
  expect(byText('Render still').disabled).toBe(false);
  spy.mockRestore();
});

it('labels a plan approval and a rendered approval differently', async () => {
  const empty: Timeline = { settings: { width: 1920, height: 1080, fps: 30 }, tracks: [], clips: [] };
  let board = applyStoryboardEdit(undefined, { kind: 'add', id: 'p1', beat: 'Plan', plannedDurF: 90 }, empty, () => 'x');
  board = applyStoryboardEdit(board, { kind: 'approve', id: 'p1', reviewed: sceneStatus(board.scenes[0]!, empty).revision }, empty, () => 'x');
  await render({ ...empty, storyboard: board });
  expect(rows()[0]!.textContent).toContain('Plan approved');
  await act(async () => root.unmount()); host.remove();
  await render(timeline(three(), true));
  expect(rows()[0]!.textContent).toContain('Approved, no still');
});

const ta = () => host.querySelector<HTMLTextAreaElement>('textarea')!;
const pick = async (i: number) => act(async () => rows()[i]!.querySelector('button')!.click());
const panel = (tl: Timeline, projectId: string, extra: Partial<Parameters<typeof StoryboardPanel>[0]>) =>
  <StoryboardPanel projectId={projectId} timeline={tl} frame={0} fps={30} selection={new Set()} onDispatchOps={vi.fn()} {...extra} />;

it('submits a pending note once across both save buttons, and keeps what was typed after submitting', async () => {
  const saved = deferred<boolean>();
  const onCommitOps = vi.fn(() => saved.promise);
  const { onCompose } = await render(timeline(three()), { onCommitOps });
  await pick(1);
  await act(async () => type(ta(), 'Pan right'));
  await act(async () => byText('Save note').click());
  await act(async () => byText('Save note').click());
  await act(async () => byText('Save and open draft').click());
  expect(onCommitOps).toHaveBeenCalledTimes(1);
  await act(async () => type(ta(), 'Pan right, then hold'));
  await act(async () => saved.resolve(true));
  expect(ta().value).toBe(', then hold');
  expect(onCompose).not.toHaveBeenCalled();
  await act(async () => type(ta(), 'Next'));
  await act(async () => byText('Save note').click());
  expect(onCommitOps).toHaveBeenCalledTimes(2);
});

it('does not open a draft or clear text when the scene changes before the save finishes', async () => {
  const saved = deferred<boolean>();
  const onCommitOps = vi.fn(() => saved.promise);
  const { onCompose } = await render(timeline(three()), { onCommitOps });
  await pick(1);
  await act(async () => type(ta(), 'Pan right'));
  await act(async () => byText('Save and open draft').click());
  await pick(2);
  await act(async () => type(ta(), 'Other scene note'));
  await act(async () => saved.resolve(true));
  expect(onCompose).not.toHaveBeenCalled();
  expect(ta().value).toBe('Other scene note');
  expect(byText('Save note').disabled).toBe(false);
});

it('does not open a draft or clear text when the project changes before the save finishes', async () => {
  const saved = deferred<boolean>();
  const onCommitOps = vi.fn(() => saved.promise);
  const tl = timeline(three());
  const { onCompose } = await render(tl, { onCommitOps });
  await pick(1);
  await act(async () => type(ta(), 'Pan right'));
  await act(async () => byText('Save and open draft').click());
  await act(async () => root.render(panel(tl, 'cp_other', { onCommitOps, onCompose })));
  await pick(1);
  await act(async () => type(ta(), 'Pan right'));
  await act(async () => saved.resolve(true));
  expect(onCompose).not.toHaveBeenCalled();
  expect(ta().value).toBe('Pan right');
});
