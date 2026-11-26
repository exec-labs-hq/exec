import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { Timeline } from 'exec-video/model';
import { EditToolbar } from '../components/EditToolbar.js';
import { EmptyTimelineActions } from '../components/EmptyTimelineActions.js';
import { LayersList } from '../components/LayersList.js';
import { PreviewActions } from '../components/PreviewActions.js';
import { ToolRail } from '../components/ToolRail.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root; let host: HTMLDivElement;
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); });
async function render(node: React.ReactNode) {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(node));
}
const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;

it('EditToolbar calls each tool once and disables selection-only tools without a selection', async () => {
  const tools = { snap: true, ripple: false, hasSelection: false, onSplit: vi.fn(), onDuplicate: vi.fn(), onDelete: vi.fn(), onToggleSnap: vi.fn(), onToggleRipple: vi.fn() };
  await render(<EditToolbar {...tools} />);
  await act(async () => { for (const l of ['Split at playhead', 'Duplicate', 'Delete', 'Snap', 'Ripple']) button(l).click(); });
  expect(tools.onSplit).toHaveBeenCalledOnce();
  expect(tools.onToggleSnap).toHaveBeenCalledOnce();
  expect(tools.onToggleRipple).toHaveBeenCalledOnce();
  expect(tools.onDuplicate).not.toHaveBeenCalled();
  expect(tools.onDelete).not.toHaveBeenCalled();
});

it('ToolRail offers generation only where it can be handled', async () => {
  const actions = { onShowMedia: vi.fn(), onShowMotion: vi.fn() };
  await render(<ToolRail motionOpen={false} assetsOpen={false} {...actions} />);
  expect(host.querySelector('button[aria-label="Generate music"]')).toBeNull();
  await act(async () => button('Motion').click());
  expect(actions.onShowMotion).toHaveBeenCalledOnce();
});

it('ToolRail sends music and voice to the generator by kind', async () => {
  const onGenerateAudio = vi.fn();
  await render(<ToolRail motionOpen assetsOpen={false} onShowMedia={() => {}} onShowMotion={() => {}} onGenerateAudio={onGenerateAudio} />);
  await act(async () => { button('Generate music').click(); button('Generate voice').click(); });
  expect(onGenerateAudio.mock.calls).toEqual([['music'], ['voice']]);
});

it('an empty timeline starts with media import or audio generation', async () => {
  const onAddMedia = vi.fn();
  const onGenerateAudio = vi.fn();
  await render(<EmptyTimelineActions onAddMedia={onAddMedia} onGenerateAudio={onGenerateAudio} />);

  expect(host.textContent).not.toMatch(/template/i);
  await act(async () => {
    button('Add media').click();
    button('Generate music').click();
    button('Generate voice').click();
  });
  expect(onAddMedia).toHaveBeenCalledOnce();
  expect(onGenerateAudio.mock.calls).toEqual([['music'], ['voice']]);
});

it('PreviewActions asks about the frame and copies its timecode, then resets the mark', async () => {
  vi.useFakeTimers();
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  const onCompose = vi.fn();
  await render(<PreviewActions frame={75} fps={30} onCompose={onCompose} />);
  await act(async () => host.querySelector<HTMLButtonElement>('button[title="Ask the agent about this frame"]')!.click());
  expect(onCompose).toHaveBeenCalledExactlyOnceWith('At 00:02:15 in the video: ');
  await act(async () => button('Copy timecode').click());
  expect(writeText).toHaveBeenCalledExactlyOnceWith('00:02:15');
  await act(async () => { vi.advanceTimersByTime(1500); });
  vi.useRealTimers();
});

it('PreviewActions omits Ask agent when there is no composer', async () => {
  await render(<PreviewActions frame={0} fps={30} />);
  expect(host.querySelector('button[title="Ask the agent about this frame"]')).toBeNull();
  expect(button('Copy timecode')).not.toBeNull();
});

const clip = (id: string, track: string, start: number, name?: string) =>
  ({ id, track, start, dur: 30, type: 'motion', ...(name ? { name } : {}) }) as unknown as Timeline['clips'][number];
const timeline = {
  settings: { width: 1920, height: 1080, fps: 30 },
  tracks: [{ id: 't1', name: 'Motion' }, { id: 't2', name: 'Empty' }, { id: 't3', name: 'Music' }],
  clips: [clip('b', 't1', 60, 'Second'), clip('a', 't1', 0, 'First'), clip('m', 't3', 0)],
} as unknown as Timeline;

it('LayersList groups clips by track in time order, skips empty tracks and selects on click', async () => {
  const onSelectClip = vi.fn();
  await render(<LayersList timeline={timeline} selection={new Set(['a'])} onSelectClip={onSelectClip} />);
  const rows = [...host.querySelectorAll('ul[aria-label="Layers"] button')];
  expect(rows.map((r) => r.firstElementChild!.textContent)).toEqual(['First', 'Second', 'motion']);
  expect(host.textContent).not.toContain('Empty');
  expect(rows[0]!.getAttribute('aria-pressed')).toBe('true');
  await act(async () => (rows[1] as HTMLElement).click());
  expect(onSelectClip).toHaveBeenCalledExactlyOnceWith('b');
});

it('LayersList says so when the timeline is empty', async () => {
  await render(<LayersList timeline={{ ...timeline, clips: [] }} selection={new Set()} onSelectClip={() => {}} />);
  expect(host.textContent).toContain('Nothing on the timeline yet.');
});
